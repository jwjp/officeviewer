// Turns an OpenDocument text file into sheets of HTML.
import { FlowView, problem, settle } from "./flow-view.js";
import { formatNumber } from "./numbering.js";
import { Converter, kid, make, openPackage, px, setBox } from "./opendocument.js";
import { splitLongPages } from "./paginate.js";
import { runFrame } from "./runtime.js";
import { setTabs } from "./tabs.js";

class TextDocument extends Converter {
  floating = [];

  sheet(master) {
    const section = make("section", "sheet odt");
    section.dataset.master = master;
    section.dataset.run = this.ids++;
    const { props } = this.layoutOf(master);
    const { style } = section;
    style.width = `${px(props["fo:page-width"]) ?? 794}px`;
    style.minHeight = `${px(props["fo:page-height"]) ?? 1123}px`;
    for (const side of ["top", "right", "bottom", "left"]) {
      style.setProperty(`padding-${side}`, props[`fo:margin-${side}`] ?? props["fo:margin"] ?? "2cm");
    }
    if (props["fo:background-color"]?.startsWith("#")) style.backgroundColor = props["fo:background-color"];
    const article = make("article");
    const columns = props["style:columns"];
    if (Number(columns?.getAttribute("fo:column-count")) > 1) {
      article.style.columnCount = columns.getAttribute("fo:column-count");
      article.style.columnGap = columns.getAttribute("fo:column-gap") ?? "";
    }
    section.append(article);
    this.margins(section, master, 1);
    return section;
  }

  /** Puts the header and footer for this page number around the text. */
  margins(section, master, number) {
    for (const old of section.querySelectorAll(":scope > header, :scope > footer")) old.remove();
    const page = this.styles.masters.get(master);
    const { layout } = this.layoutOf(master);
    this.styles.scope = "styles";
    for (const place of ["header", "footer"]) {
      const usual = kid(page, `style:${place}`);
      if (!usual || usual.getAttribute("style:display") === "false") continue;
      const left = kid(page, `style:${place}-left`);
      const source = number % 2 === 0 && left && left.getAttribute("style:display") !== "false" ? left : usual;
      const props = this.styles.props([kid(layout, `style:${place}-style`)].filter(Boolean), "header-footer");
      const element = make(place);
      const height = props["svg:height"] ?? props["fo:min-height"];
      if (height) element.style.minHeight = height;
      const gap = place === "header" ? "margin-bottom" : "margin-top";
      if (props[`fo:${gap}`]) element.style.setProperty(gap, props[`fo:${gap}`]);
      element.style.boxSizing = "border-box";
      setBox(element.style, props);
      this.blocks(source, this.into(element));
      if (place === "header") section.prepend(element);
      else section.append(element);
    }
    this.styles.scope = "content";
  }

  /** Fills `root` with one sheet per stretch between fixed page breaks. */
  async build(root) {
    let master = this.styles.masters.has("Standard") ? "Standard" : this.styles.masters.keys().next().value;
    let article = null;
    let breakNext = false;
    const start = () => {
      const section = this.sheet(master);
      root.append(section);
      article = section.querySelector("article");
    };
    const out = {
      get lastBlock() { return article?.lastElementChild; },
      add: (block, { props = {}, master: next } = {}) => {
        const isBreak = breakNext || next || props["fo:break-before"] === "page";
        if (next && this.styles.masters.has(next)) master = next;
        else if (isBreak && article) master = this.following(master);
        if (!article || (isBreak && article.childElementCount)) start();
        article.append(block);
        breakNext = props["fo:break-after"] === "page";
      },
      float: (shape, page) => this.floating.push({ shape, page }),
    };
    this.blocks(this.body, out);
    if (!article) start();
    this.appendNotes(article);
    // Pictures in the notes and headers are found while the sheets are made.
    await Promise.all(this.pictures);
  }

  following(master) { return this.styles.masters.get(master)?.getAttribute("style:next-style-name") || master; }

  appendNotes(article) {
    if (!this.notes.length) return;
    const rule = make("div", "notes");
    rule.dataset.keep = "";
    article.append(rule);
    // Notes may hold notes, which join the end of the list.
    for (let index = 0; index < this.notes.length; index += 1) {
      const { id, mark, body } = this.notes[index];
      const holder = make("div");
      this.blocks(body, this.into(holder));
      const back = make("a");
      back.href = `#${id}-back`;
      back.textContent = `${mark} `;
      const first = holder.firstElementChild;
      if (first) {
        first.id = id;
        first.prepend(back);
      }
      article.append(...holder.children);
    }
  }

  /** Page numbers, headers and page-bound shapes, once the pages are known. */
  async finish(root) {
    const sections = [...root.querySelectorAll("section.sheet")];
    this.pictures = [];
    let run = null;
    let master = null;
    sections.forEach((section, index) => {
      master = section.dataset.run === run ? this.following(master) : section.dataset.master;
      run = section.dataset.run;
      this.margins(section, master, index + 1);
    });
    for (const { shape, page } of this.floating) sections[Math.min(sections.length, page) - 1]?.append(shape);
    await Promise.all(this.pictures);
    sections.forEach((section, index) => {
      for (const field of section.querySelectorAll(".page-number")) {
        field.textContent = formatNumber(index + 1 + Number(field.dataset.adjust), field.dataset.format);
      }
      for (const field of section.querySelectorAll(".page-count")) field.textContent = String(sections.length);
    });
  }

  tabDistance() {
    return px(this.styles.props(this.styles.chain("paragraph", ""), "paragraph")["style:tab-stop-distance"]) || 47;
  }
}

runFrame(async (bytes, root, hooks) => {
  const converter = new TextDocument(...await openPackage(bytes), "office:text");
  if (!converter.body) throw problem("damaged");
  const view = new FlowView(root, hooks);
  await converter.build(view.body);
  await settle(view.body);
  setTabs(view.body, converter.tabDistance());
  splitLongPages(view.body, { isHeading: (node) => "keep" in node.dataset, tolerance: 0 });
  await converter.finish(view.body);
  await settle(view.body);
  for (const edge of view.body.querySelectorAll("header, footer")) setTabs(edge, converter.tabDistance());
  view.start();
  const levelOf = (node) => (node.dataset.level === undefined ? undefined : Number(node.dataset.level));
  return { view, outline: view.outline(levelOf) };
});
