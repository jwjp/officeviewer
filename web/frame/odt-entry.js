// Turns an OpenDocument text file into sheets of HTML.
import { FlowView, problem, settle } from "./flow-view.js";
import { formatNumber } from "./numbering.js";
import { Converter, bendWords, kid, make, openPackage, px, setBox } from "./opendocument.js";
import { splitLongPages } from "./paginate.js";
import { runFrame } from "./runtime.js";
import { setTabs } from "./tabs.js";

/** Text in columns, on a page with `room` for it. LibreOffice writes the gap as space at the sides of each column. */
function setColumns(article, props, room) {
  const columns = props["style:columns"];
  const count = Math.min(20, Number(columns?.getAttribute("fo:column-count")));
  if (!(count > 1)) return false;
  const parts = [...columns.children].filter((child) => child.nodeName === "style:column").map((child) => ({
    share: Number.parseFloat(child.getAttribute("style:rel-width")) || 0,
    start: px(child.getAttribute("fo:start-indent")) ?? 0,
    end: px(child.getAttribute("fo:end-indent")) ?? 0,
  }));
  const gap = px(columns.getAttribute("fo:column-gap")) ?? parts.reduce((sum, { start, end }) => sum + start + end, 0) / (count - 1);
  article.style.columnCount = count;
  article.style.columnGap = `${gap}px`;
  // The shares include the space at the sides.
  const total = parts.reduce((sum, { share }) => sum + share, 0);
  if (parts.length === count && room > 0 && parts.every(({ share }) => share > 0)) {
    const own = parts.map(({ share, start, end }, index) => [(room * share) / total - start - end, index < count - 1 ? end + parts[index + 1].start : 0]);
    if (own.every(([width]) => width > 10) && own.some(([width]) => Math.abs(width - own[0][0]) > 3)) article.dataset.widths = JSON.stringify(own);
  }
  const line = [...columns.children].find((child) => child.nodeName === "style:column-sep");
  if (line) article.style.columnRule = `${Math.max(1, px(line.getAttribute("style:width")) ?? 1)}px solid ${line.getAttribute("style:color") ?? "#000"}`;
  return true;
}

const SIDES = ["top", "right", "bottom", "left"];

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
    for (const side of SIDES) style.setProperty(`padding-${side}`, `${this.edgeOf(props, side).all}px`);
    if (props["fo:background-color"]?.startsWith("#")) style.backgroundColor = props["fo:background-color"];
    const article = make("article");
    setColumns(article, props, this.roomOf(props));
    section.append(article);
    this.margins(section, master, 1);
    return section;
  }

  /** The space at a side of the page: the margin, and a border with its distance from the text. */
  edgeOf(props, side) {
    const get = (name) => props[`fo:${name}-${side}`] ?? props[`fo:${name}`];
    const margin = px(get("margin") ?? "2cm") ?? 0;
    const line = get("border");
    const wide = line && line !== "none" ? px(line.split(" ")[0]) ?? 0 : 0;
    return { margin, wide, all: margin + wide + (px(get("padding")) ?? 0) };
  }

  /** The width of the text on a page. */
  roomOf(props) {
    return (px(props["fo:page-width"]) ?? 794) - this.edgeOf(props, "left").all - this.edgeOf(props, "right").all;
  }

  /** What lies behind the text: a gradient or picture, and the border around it. */
  paper(section, master) {
    for (const old of section.querySelectorAll(":scope > .backdrop, :scope > .page-line")) old.remove();
    const { props } = this.layoutOf(master);
    this.styles.scope = "styles";
    const own = this.styles.props(this.styles.chain("drawing-page", this.styles.masters.get(master)?.getAttribute("draw:style-name"), false), "drawing-page");
    this.styles.scope = "content";
    const look = own["draw:fill"] && own["draw:fill"] !== "none" ? own : props;
    if (/^(gradient|bitmap|hatch)$/.test(look["draw:fill"]) || (!look["draw:fill"] && look["style:background-image"]?.hasAttribute("xlink:href"))) {
      section.style.isolation = "isolate";
      const layer = this.backdrop(look);
      if (own["draw:background-size"] === "border") layer.style.inset = SIDES.map((side) => `${this.edgeOf(props, side).margin}px`).join(" ");
      section.prepend(layer);
    }
    if (SIDES.some((side) => this.edgeOf(props, side).wide)) {
      const line = make("span", "page-line");
      setBox(line.style, Object.fromEntries(Object.entries(props).filter(([name]) => name.startsWith("fo:border"))));
      line.style.inset = SIDES.map((side) => `${this.edgeOf(props, side).margin}px`).join(" ");
      section.prepend(line);
    }
  }

  /** Shapes bound to a page may name a place on it instead of a distance. */
  settle(shape, section, master) {
    const place = (shape.querySelector(":scope > *")?.place && shape.tagName === "A" ? shape.firstElementChild : shape).place;
    if (!place) return;
    const { props } = this.layoutOf(master);
    const edge = (side, from) => (/content/.test(from ?? "") ? this.edgeOf(props, side).all : 0);
    const { style } = shape;
    const { across, acrossFrom, down, downFrom } = place;
    const [left, right, top, bottom] = [edge("left", acrossFrom), edge("right", acrossFrom), edge("top", downFrom), edge("bottom", downFrom)];
    const [wide, high] = [section.offsetWidth, section.offsetHeight];
    const [w, h] = [shape.offsetWidth, shape.offsetHeight];
    if (/^(left|center|right)$/.test(across)) {
      style.translate = "";
      style.left = `${{ left, center: (left + wide - right - w) / 2, right: wide - right - w }[across]}px`;
    } else if (left) style.left = `${Number.parseFloat(style.left) + left}px`;
    if (/^(top|middle|bottom)$/.test(down)) style.top = `${{ top, middle: (top + high - bottom - h) / 2, bottom: high - bottom - h }[down]}px`;
    else if (top) style.top = `${Number.parseFloat(style.top) + top}px`;
    // Nothing lies wholly outside of its page.
    if (shape.offsetLeft >= wide || shape.offsetTop >= high) {
      style.left = `${Math.max(0, Math.min(shape.offsetLeft, wide - w))}px`;
      style.top = `${Math.max(0, Math.min(shape.offsetTop, high - h))}px`;
    }
  }

  /** Puts the header and footer for this page number around the text. */
  /** `isFirst` is the first page of its page style, which can have a header and footer of its own. */
  margins(section, master, number, isFirst = false) {
    for (const old of section.querySelectorAll(":scope > header, :scope > footer")) old.remove();
    const page = this.styles.masters.get(master);
    const { layout } = this.layoutOf(master);
    this.styles.scope = "styles";
    for (const place of ["header", "footer"]) {
      const usual = kid(page, `style:${place}`);
      if (!usual || usual.getAttribute("style:display") === "false") continue;
      const left = kid(page, `style:${place}-left`);
      const first = kid(page, `style:${place}-first`) ?? kid(page, `loext:${place}-first`);
      const isShown = (edge) => edge && edge.getAttribute("style:display") !== "false";
      const source = isFirst && isShown(first) ? first : number % 2 === 0 && isShown(left) ? left : usual;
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
    let columnNext = false;
    const start = () => {
      const section = this.sheet(master);
      root.append(section);
      article = section.querySelector("article");
      if (columned.length) band();
    };
    // Text in other columns than the page gets an article of its own.
    const columned = [];
    const band = () => {
      const plain = make("article");
      const props = columned.at(-1);
      if (props) {
        const page = this.layoutOf(article.parentElement.dataset.master).props;
        setColumns(plain, props, this.roomOf(page) - (px(props["fo:margin-left"]) ?? 0) - (px(props["fo:margin-right"]) ?? 0));
        if (props["fo:background-color"]) plain.style.backgroundColor = props["fo:background-color"];
        if (props["text:dont-balance-text-columns"] !== "true") plain.dataset.balanced = "";
      } else {
        const page = this.layoutOf(article.parentElement.dataset.master).props;
        setColumns(plain, page, this.roomOf(page));
      }
      if (article.childElementCount) article.after(plain);
      else article.replaceWith(plain);
      article = plain;
    };
    const isColumned = (props) => Number(props["style:columns"]?.getAttribute("fo:column-count")) > 1 || /^#/.test(props["fo:background-color"] ?? "");
    const out = {
      get lastBlock() { return article?.lastElementChild; },
      add: (block, { props = {}, master: next } = {}) => {
        const isBreak = breakNext || next || props["fo:break-before"] === "page";
        if (next && this.styles.masters.has(next)) master = next;
        else if (isBreak && article) master = this.following(master);
        if (!article || (isBreak && article.childElementCount)) start();
        if (props["fo:break-before"] === "column" || columnNext) block.dataset.column = "";
        columnNext = props["fo:break-after"] === "column";
        article.append(block);
        breakNext = props["fo:break-after"] === "page";
      },
      enter: (props) => {
        if (!isColumned(props)) return;
        columned.push(props);
        if (article) band();
      },
      leave: (props) => {
        if (!isColumned(props)) return;
        columned.pop();
        if (article) band();
      },
      float: (shape, page) => this.floating.push({ shape, page }),
    };
    this.blocks(this.body, out);
    if (!article) start();
    if (this.notes.some((note) => note.end) && article.style.columnCount) {
      const last = make("article");
      article.after(last);
      article = last;
    }
    this.appendNotes(article);
    for (const empty of root.querySelectorAll("article:empty")) if (empty.parentElement.querySelectorAll(":scope > article").length > 1) empty.remove();
    // Pictures in the notes and headers are found while the sheets are made.
    await Promise.all(this.pictures);
  }

  following(master) { return this.styles.masters.get(master)?.getAttribute("style:next-style-name") || master; }

  /** Footnotes go to the bottom of the sheet of their mark, others after the text. */
  appendNotes(article) {
    let rule = false;
    // Notes may hold notes, which join the end of the list.
    for (let index = 0; index < this.notes.length; index += 1) {
      const { id, mark, body, end } = this.notes[index];
      const holder = make("div");
      this.blocks(body, this.into(holder));
      const back = make("a");
      back.href = `#${id}-back`;
      back.textContent = `${mark} `;
      const first = holder.firstElementChild;
      if (!first) continue;
      first.id = id;
      first.prepend(back);
      const place = end ? null : document.getElementById(`${id}-back`);
      // A note in a note stays with it.
      const around = place?.closest("[data-note-for]");
      if (around) {
        around.append(...holder.children);
        continue;
      }
      const section = place?.closest("section.sheet > article")?.parentElement;
      if (section) {
        let notes = section.querySelector(":scope > [data-notes]");
        if (!notes) {
          notes = make("aside");
          notes.dataset.notes = "";
          [...section.children].findLast((child) => child.tagName === "ARTICLE").after(notes);
        }
        holder.dataset.noteFor = id;
        notes.append(holder);
        continue;
      }
      if (!rule) {
        rule = make("div", "notes");
        rule.dataset.keep = "";
        article.append(rule);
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
      const before = master;
      master = section.dataset.run === run ? this.following(master) : section.dataset.master;
      run = section.dataset.run;
      this.margins(section, master, index + 1, master !== before);
      this.paper(section, master);
      section.dataset.master = master;
    });
    for (const { shape, page } of this.floating) {
      const section = sections[Math.min(sections.length, page) - 1];
      section?.append(shape);
      if (section) this.settle(shape, section, section.dataset.master);
    }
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
  await bendWords(view.body);
  view.start();
  const levelOf = (node) => (node.dataset.level === undefined ? undefined : Number(node.dataset.level));
  return { view, outline: view.outline(levelOf), notes: converter.comments };
});
