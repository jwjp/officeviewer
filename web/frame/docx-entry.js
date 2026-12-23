import { renderAsync } from "docx-preview";
import { buildIndex, findMatches, normalizeQuery, paintRanges } from "../find.js";
import JSZip from "jszip";
import { splitLongPages } from "./paginate.js";
import { runFrame } from "./runtime.js";

const GAP = 16;
const MAX_MATCHES = 5000;

class FlowView {
  constructor(root, hooks) {
    this.hooks = hooks;
    this.mode = "width";
    this.scale = 1;
    this.page = 0;
    this.matches = [];
    this.matchIndex = -1;
    this.scroller = root;
    root.className = "scroller flow";
    root.tabIndex = 0;
    this.body = document.createElement("div");
    this.body.className = "flow-body";
    this.styles = document.createElement("div");
    root.append(this.styles, this.body);
  }

  start() {
    this.sections = [...this.body.querySelectorAll("section.docx")];
    this.width = Math.max(...this.sections.map((section) => section.offsetWidth), 1);
    this.scroller.addEventListener("scroll", () => this.trackPage(), { passive: true });
    this.scroller.addEventListener("wheel", (event) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      this.zoomBy(event.deltaY < 0 ? 1.1 : 1 / 1.1);
    }, { passive: false });
    new ResizeObserver(() => { if (this.mode !== "custom") this.setZoom(this.mode); }).observe(this.scroller);
    this.setZoom("width");
    this.report();
  }

  setZoom(value) {
    let scale = value;
    if (typeof value === "string") {
      this.mode = value;
      scale = Math.min(1.5, (this.scroller.clientWidth - GAP * 2) / this.width);
      const height = this.sections[this.page]?.offsetHeight;
      if (value === "page" && height) scale = Math.min(scale, (this.scroller.clientHeight - GAP * 2) / height);
    } else {
      this.mode = "custom";
    }
    if (!(scale > 0)) return;
    const ratio = this.scroller.scrollTop / Math.max(1, this.scroller.scrollHeight);
    this.scale = Math.min(5, Math.max(0.1, scale));
    this.body.style.zoom = this.scale;
    this.scroller.scrollTop = ratio * this.scroller.scrollHeight;
    this.hooks.onZoom({ percent: Math.round(this.scale * 100), mode: this.mode });
  }

  zoomBy(factor) { this.setZoom(this.scale * factor); }

  topOf(element) {
    return element.getBoundingClientRect().top - this.scroller.getBoundingClientRect().top + this.scroller.scrollTop;
  }

  trackPage() {
    const line = this.scroller.getBoundingClientRect().top + this.scroller.clientHeight / 3;
    let page = 0;
    this.sections.forEach((section, index) => {
      if (section.getBoundingClientRect().top <= line) page = index;
    });
    if (page === this.page) return;
    this.page = page;
    this.report();
  }

  report() { this.hooks.onPage({ page: this.page, count: this.sections.length }); }

  /** A number is a page; { heading } is an outline entry. */
  goTo(target) {
    const heading = typeof target === "object" ? this.headings?.[target.heading] : null;
    const element = heading ?? this.sections[Math.min(this.sections.length - 1, Math.max(0, target))];
    if (element) this.scroller.scrollTop = this.topOf(element) - GAP;
    if (element && !heading) {
      this.page = this.sections.indexOf(element);
      this.report();
    }
  }

  outline(levels) {
    this.headings = [];
    const entries = [];
    for (const paragraph of this.body.querySelectorAll("p")) {
      const name = [...paragraph.classList].find((item) => levels.has(item));
      const title = paragraph.textContent.trim();
      if (!name || !title) continue;
      entries.push({ title: title.slice(0, 200), level: levels.get(name), page: { heading: this.headings.length } });
      this.headings.push(paragraph);
    }
    return entries;
  }

  textIndex() {
    if (!this.index) {
      const walker = document.createTreeWalker(this.body, NodeFilter.SHOW_TEXT);
      this.nodes = [];
      while (walker.nextNode()) this.nodes.push(walker.currentNode);
      const block = (node) => node?.parentElement.closest("p, td, li, section");
      this.index = buildIndex(this.nodes.map((node, at) => ({
        str: node.data,
        breakAfter: block(node) !== block(this.nodes[at + 1]),
      })));
    }
    return this.index;
  }

  find(query) {
    this.matches = [];
    this.matchIndex = -1;
    if (normalizeQuery(query)) {
      this.matches = findMatches(this.textIndex(), query, MAX_MATCHES).map(({ from, to }) => {
        const range = new Range();
        range.setStart(this.nodes[from.item], from.offset);
        range.setEnd(this.nodes[to.item], to.offset);
        return range;
      });
      const top = this.scroller.getBoundingClientRect().top;
      this.matchIndex = this.matches.findIndex((range) => range.getBoundingClientRect().bottom >= top);
      if (this.matchIndex < 0 && this.matches.length) this.matchIndex = 0;
    }
    this.showMatch();
  }

  findStep(direction) {
    if (!this.matches.length) return;
    this.matchIndex = (this.matchIndex + direction + this.matches.length) % this.matches.length;
    this.showMatch();
  }

  showMatch() {
    const current = this.matches[this.matchIndex];
    paintRanges(this.matches, current);
    if (current) {
      const box = current.getBoundingClientRect();
      const view = this.scroller.getBoundingClientRect();
      if (box.top < view.top + 40 || box.bottom > view.bottom - 40) {
        this.scroller.scrollTop += box.top - view.top - view.height / 3;
      }
    }
    this.hooks.onFind({ index: this.matchIndex, total: this.matches.length, busy: false });
  }

  async print() {
    const first = getComputedStyle(this.sections[0]);
    const rule = document.createElement("style");
    rule.textContent = `@page { size: ${first.width} ${first.minHeight}; margin: 0; }`;
    document.head.append(rule);
    this.body.style.zoom = 1;
    window.addEventListener("afterprint", () => {
      rule.remove();
      this.body.style.zoom = this.scale;
    }, { once: true });
    window.print();
  }

  focus() { this.scroller.focus({ preventScroll: true }); }
}

/** Style class to outline level, from the built-in heading styles. */
function headingLevels(model) {
  const levels = new Map();
  for (const style of model?.stylesPart?.styles ?? []) {
    const level = /^heading (\d)$/i.exec(style.name ?? "")?.[1];
    if (level && style.cssName) levels.set(style.cssName, Number(level) - 1);
  }
  return levels;
}

async function hasSavedPages(bytes) {
  const archive = await JSZip.loadAsync(bytes);
  const main = archive.file(/^word\/document\d*\.xml$/i)[0];
  return (await main?.async("string"))?.includes("lastRenderedPageBreak") ?? false;
}

runFrame(async (bytes, root, hooks) => {
  const view = new FlowView(root, hooks);
  const model = await renderAsync(bytes, view.body, view.styles, {
    className: "docx",
    inWrapper: false,
    ignoreLastRenderedPageBreak: false,
    // Embedded HTML parts are arbitrary web content; leave them out.
    renderAltChunks: false,
    renderComments: false,
  });
  const levels = headingLevels(model);
  await Promise.allSettled([document.fonts.ready, ...[...view.body.querySelectorAll("img")].map((image) => image.decode())]);
  splitLongPages(view.body, {
    isHeading: (node) => [...node.classList].some((name) => levels.has(name)),
    // Word's own breaks win; only pages that clearly overflow are split again.
    tolerance: (await hasSavedPages(bytes)) ? 0.15 : 0,
  });
  view.start();
  return { view, outline: view.outline(levels) };
});
