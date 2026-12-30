// Turns the slides of an OpenDocument presentation into HTML.
import { problem } from "./flow-view.js";
import { Converter, SHAPES, bendWords, commentOf, kid, kids, make, openPackage, plainText, px } from "./opendocument.js";
import { runFrame } from "./runtime.js";
import { SlideView } from "./slide-view.js";
import { setTabs } from "./tabs.js";

const MIN_FIT = 0.25;

class Slides extends Converter {
  constructor(...parts) {
    super(...parts);
    this.shapeText = { chain: [] };
    this.slides = kids(this.body, "draw:page");
    this.declared = new Map(kids(this.body).filter((node) => node.nodeName.endsWith("-decl"))
      .map((node) => [`${node.localName} ${node.getAttribute("presentation:name")}`, node]));
  }

  /** The slide as an element, and a promise for its pictures. */
  slide(index) {
    const page = this.slides[index];
    const element = make("div", this.summed ? "odp summed" : "odp");
    const { width, height } = this.sizeOf(index);
    element.style.width = `${width}px`;
    element.style.height = `${height}px`;
    this.pictures = [];
    this.lists.clear();
    this.lastList.clear();

    const master = this.styles.masters.get(page.getAttribute("draw:master-page-name"));
    const look = this.pageLook("content", page.getAttribute("draw:style-name"));
    this.background(element, look, master, { width, height });
    this.page = { index, page, look };
    if (master && look["presentation:background-objects-visible"] !== "false") {
      this.styles.scope = "styles";
      for (const node of kids(master)) if (SHAPES.has(node.nodeName) && this.showsOnSlide(node, look)) this.addShape(node, element);
      this.styles.scope = "content";
    }
    for (const node of kids(page)) if (SHAPES.has(node.nodeName) && !this.isEmptyPlaceholder(node)) this.addShape(node, element);
    return { element, pictures: Promise.all(this.pictures) };
  }

  /** What the speaker wrote for each slide, and the comments on it. */
  notesOf() {
    return this.slides.flatMap((slide, page) => {
      const own = kids(kid(slide, "presentation:notes"), "draw:frame").filter((frame) => frame.getAttribute("presentation:class") === "notes" && !this.isEmptyPlaceholder(frame));
      const text = own.map(plainText).join("\n").trim();
      return [...(text ? [{ kind: "speaker", text, page }] : []), ...kids(slide, "office:annotation").map(commentOf).filter((note) => note.text).map((note) => ({ ...note, page }))];
    });
  }

  sizeOf(index) {
    const { props } = this.layoutOf(this.slides[index].getAttribute("draw:master-page-name"));
    return { width: px(props["fo:page-width"]) ?? 1058, height: px(props["fo:page-height"]) ?? 595 };
  }

  pageLook(scope, name) {
    this.styles.scope = scope;
    const props = this.styles.props(this.styles.chain("drawing-page", name), "drawing-page");
    this.styles.scope = "content";
    return props;
  }

  background(element, look, master, { width, height }) {
    const layer = make("span", "background");
    let props = look;
    this.styles.scope = "content";
    if (!props["draw:fill"] || (props["draw:fill"] === "none" && look["presentation:background-visible"] !== "false")) {
      if (!master || look["presentation:background-visible"] === "false") return;
      props = this.pageLook("styles", master.getAttribute("draw:style-name"));
      if (!props["draw:fill"] || props["draw:fill"] === "none") {
        props = this.styles.props(this.styles.chain("presentation", `${master.getAttribute("style:name")}-background`), "graphic");
      }
    }
    this.fill(layer, props, width, height);
    element.append(layer);
  }

  /** Masters hold the frames for titles too, and fields each slide can turn off. */
  showsOnSlide(node, look) {
    const kind = node.getAttribute("presentation:class");
    if (!kind) return true;
    const field = { footer: "footer", "page-number": "page-number", "date-time": "date-time" }[kind];
    return Boolean(field) && look[`presentation:display-${field}`] === "true";
  }

  isEmptyPlaceholder(node) { return node.getAttribute("presentation:placeholder") === "true"; }

  addShape(node, element) {
    const shape = this.shape(node, true);
    if (shape) element.append(shape);
  }

  shape(node, onPage) {
    const shape = super.shape(node, onPage);
    const action = shape && kids(kid(node, "office:event-listeners"), "presentation:event-listener")[0];
    if (!action) return shape;
    const target = {
      show: action.getAttribute("xlink:href"), "next-page": "#+1", "previous-page": "#-1", "first-page": "#first", "last-page": "#last",
    }[action.getAttribute("presentation:action")];
    return target ? this.linked(shape, target) : shape;
  }

  shapeChain(node) {
    const presentation = node.getAttribute("presentation:style-name");
    const chain = presentation ? this.styles.chain("presentation", presentation) : super.shapeChain(node);
    const text = node.getAttribute("draw:text-style-name");
    return text ? [...this.styles.chain("paragraph", text, false), ...chain] : chain;
  }

  inlineElement(node, target) {
    const { index, page } = this.page;
    const say = (text) => target.append(text);
    const declared = (kind) => this.declared.get(`${kind}-decl ${page.getAttribute(`presentation:use-${kind}-name`)}`);
    switch (node.nodeName) {
      case "text:page-number": return say(String(index + 1));
      case "text:page-count": return say(String(this.slides.length));
      case "text:page-name": return say(page.getAttribute("draw:name") ?? "");
      case "presentation:footer": return say(declared("footer")?.textContent ?? "");
      case "presentation:header": return say(declared("header")?.textContent ?? "");
      case "presentation:date-time": {
        const source = declared("date-time");
        return say(source?.getAttribute("presentation:source") === "current-date" ? new Date().toLocaleDateString() : source?.textContent ?? "");
      }
      default: return super.inlineElement(node, target);
    }
  }
}

/** Makes text that is too tall for its shape smaller, as the original app does. */
function shrinkText(root) {
  for (const box of root.querySelectorAll(".shape-text.shrink")) {
    const words = box.firstElementChild;
    const { paddingTop, paddingBottom, height } = getComputedStyle(box);
    const room = Number.parseFloat(height) - Number.parseFloat(paddingTop) - Number.parseFloat(paddingBottom) + 1;
    const fits = (zoom) => {
      words.style.zoom = zoom;
      if (words.className === "columns") {
        words.style.height = `${room / zoom}px`;
        return words.scrollWidth <= words.clientWidth + 1;
      }
      return words.offsetHeight * zoom <= room;
    };
    if (!(room > 1) || fits(1)) continue;
    let [low, high] = [MIN_FIT, 1];
    for (let step = 0; step < 7; step += 1) {
      const middle = (low + high) / 2;
      if (fits(middle)) low = middle;
      else high = middle;
    }
    fits(low);
  }
}

/** Text nodes in reading order, the same for every copy of a slide. */
function textNodes(element) {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  return nodes;
}

class SlideDocument {
  fit = "transform";
  maxFitScale = 5;

  constructor(slides) {
    this.slides = slides;
    this.pageCount = slides.slides.length;
  }

  sizeOf(index = 0) { return this.slides.sizeOf(index); }

  renderPage(index) {
    const { element, pictures } = this.slides.slide(index);
    element.classList.add("measuring");
    document.body.append(element);
    const ready = Promise.all([pictures, document.fonts.ready]).then(async () => {
      setTabs(element, 94);
      shrinkText(element);
      await bendWords(element);
      element.classList.remove("measuring");
    });
    return { element, ready, dispose: () => element.remove() };
  }

  async pageText(index) {
    const nodes = textNodes(this.slides.slide(index).element);
    const block = (node) => node?.parentElement.closest("p");
    return nodes.map((node, at) => ({ str: node.data, breakAfter: block(node) !== block(nodes[at + 1]) }));
  }

  /** The slide is real text, so matches are marked in the slide itself. */
  async textLayer(index) {
    const slide = document.querySelector(`.page[data-page="${index}"] > .odp`);
    const element = make("span");
    element.hidden = true;
    return { element, spans: textNodes(slide).map((node) => ({ firstChild: node })) };
  }

  pageNamed(name) {
    const { page } = this.view;
    const known = { "+1": page + 1, "-1": page - 1, first: 0, last: this.pageCount - 1 };
    if (Object.hasOwn(known, name)) return known[name];
    const index = this.slides.slides.findIndex((slide) => slide.getAttribute("draw:name") === name);
    // Unnamed slides are "page1", "page2" and so on.
    return index >= 0 ? index : Number(/^page(\d+)$/.exec(name)?.[1] ?? 0) - 1;
  }
}

class NamedSlideView extends SlideView {
  goTo(target) {
    const index = typeof target === "object" ? this.doc.pageNamed(target.anchor) : target;
    if (index < 0) return;
    if (this.before) this.showOnly(Math.min(index, this.pages.length - 1));
    else super.goTo(index);
  }
}

runFrame(async (bytes, root, hooks) => {
  const parts = await openPackage(bytes);
  const slides = new Slides(...parts, "office:presentation");
  slides.summed = /"IsSummationOfParagraphs"[^>]*>true</.test(await parts[0].file("settings.xml")?.async("string") ?? "");
  if (!slides.slides.length) throw problem("damaged");
  const doc = new SlideDocument(slides);
  const view = new NamedSlideView(root, doc, hooks);
  doc.view = view;
  return { view, notes: slides.notesOf() };
});
