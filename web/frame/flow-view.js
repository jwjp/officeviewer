import { buildIndex, findMatches, normalizeQuery, paintRanges } from "../find.js";
import { paperFor } from "../paper.js";
import { Trail } from "../trail.js";
import { addZoomGestures, keepSpot } from "../zoom.js";

const GAP = 16;
const MAX_MATCHES = 5000;
const BLOCKS = "p, td, th, li, dt, dd, h1, h2, h3, h4, h5, h6, pre, blockquote, figcaption, div, section";

/**
 * Scrolls through `section.sheet` elements. `flowing` documents have no paper
 * size of their own, so the printer's paper is used.
 */
export class FlowView {
  constructor(root, hooks, { flowing = false } = {}) {
    this.hooks = hooks;
    this.flowing = flowing;
    this.mode = "width";
    this.scale = 1;
    this.page = 0;
    this.matches = [];
    this.matchIndex = -1;
    this.scroller = root;
    this.trail = new Trail(this, hooks.onTrail);
    root.className = "scroller flow";
    root.tabIndex = 0;
    this.body = document.createElement("div");
    this.body.className = "flow-body";
    this.styles = document.createElement("div");
    root.append(this.styles, this.body);
  }

  start() {
    this.sections = [...this.body.querySelectorAll("section.sheet")];
    this.width = Math.max(...this.sections.map((section) => section.offsetWidth), 1);
    this.scroller.addEventListener("scroll", () => {
      this.trackPage();
      this.hooks.onScroll?.();
    }, { passive: true });
    new ResizeObserver(() => { if (this.mode !== "custom") this.setZoom(this.mode); }).observe(this.scroller);
    addZoomGestures(this.scroller, this);
    // A picture without a description is not worth a mention to a screen reader.
    for (const image of this.body.querySelectorAll("img:not([alt])")) image.alt = "";
    this.skipHidden();
    this.setZoom("width");
    this.report();
  }

  /**
   * Lets the browser lay out the pages of a long document only when they come
   * into view. It also cuts off what is outside of such a page, so pages with
   * wide tables or pictures over their edge are left as they are.
   */
  skipHidden() {
    if (this.flowing || this.sections.length < 30) return;
    const heights = this.sections.map((section) => {
      const box = section.getBoundingClientRect();
      const isOver = section.scrollWidth > section.clientWidth || section.scrollHeight > section.clientHeight
        || [...section.querySelectorAll("*")].some((element) => {
          const { left, top, width, height } = element.getBoundingClientRect();
          return width && height && (left < box.left - 1 || top < box.top - 1);
        });
      if (isOver) return null;
      const { paddingTop, paddingBottom } = getComputedStyle(section);
      return section.offsetHeight - Number.parseFloat(paddingTop) - Number.parseFloat(paddingBottom);
    });
    this.sections.forEach((section, index) => {
      if (heights[index] === null) return;
      section.style.contentVisibility = "auto";
      section.style.containIntrinsicBlockSize = `${heights[index]}px`;
    });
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

  zoomAt(scale, x, y) {
    const section = this.sections[this.pageAt(this.scroller.getBoundingClientRect().top + y)];
    keepSpot(this.scroller, section, x, y, () => this.setZoom(scale));
  }

  topOf(element) {
    return element.getBoundingClientRect().top - this.scroller.getBoundingClientRect().top + this.scroller.scrollTop;
  }

  /** The page at a height of the window. */
  pageAt(line) {
    let low = 0;
    let high = this.sections.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (this.sections[middle].getBoundingClientRect().top <= line) low = middle;
      else high = middle - 1;
    }
    return low;
  }

  trackPage() {
    const page = this.pageAt(this.scroller.getBoundingClientRect().top + this.scroller.clientHeight / 3);
    if (page === this.page) return;
    this.page = page;
    this.report();
  }

  report() { this.hooks.onPage({ page: this.page, count: this.sections.length }); }

  /** Where the reader is: how far the top of the view is down a page. */
  place() {
    const section = this.sections[this.page];
    const { height } = section.getBoundingClientRect();
    return { page: this.page, ratio: height ? (this.scroller.scrollTop - this.topOf(section)) / height : 0 };
  }

  setPlace({ page, ratio }) {
    const section = this.sections[page];
    if (!section) return;
    this.scroller.scrollTop = this.topOf(section) + ratio * section.getBoundingClientRect().height;
    this.page = page;
    this.report();
  }

  back() { this.trail.back(); }

  /** A number is a page; { heading } and { anchor } are places in the text. */
  goTo(target) {
    const place = typeof target === "object" ? this.headings?.[target.heading] ?? this.anchor(target.anchor) : null;
    if (typeof target === "object" && !place) return;
    this.trail.mark();
    const element = place ?? this.sections[Math.min(this.sections.length - 1, Math.max(0, target))];
    if (element) this.scroller.scrollTop = this.topOf(element) - GAP;
    if (element && !place) {
      this.page = this.sections.indexOf(element);
      this.report();
    }
  }

  /** The element an internal link points to. */
  anchor(id) { return id ? document.getElementById(id) : null; }

  /** `levelOf` gives the depth of a heading, or undefined for other text. */
  outline(levelOf) {
    this.headings = [];
    const entries = [];
    for (const paragraph of this.body.querySelectorAll("p")) {
      const level = levelOf(paragraph);
      const title = paragraph.textContent.trim();
      if (level === undefined || !title) continue;
      paragraph.setAttribute("role", "heading");
      paragraph.setAttribute("aria-level", level + 1);
      entries.push({ title: title.slice(0, 200), level, page: { heading: this.headings.length } });
      this.headings.push(paragraph);
    }
    return entries;
  }

  textIndex() {
    if (!this.index) {
      const walker = document.createTreeWalker(this.body, NodeFilter.SHOW_TEXT);
      this.nodes = [];
      // Heading rows shown again on later pages are found once.
      while (walker.nextNode()) if (!walker.currentNode.parentElement.closest(".repeated")) this.nodes.push(walker.currentNode);
      const block = (node) => node?.parentElement.closest(BLOCKS);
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
    const rule = document.createElement("style");
    this.body.style.zoom = 1;
    const { css, names } = paperFor(this.sections.map((section) => {
      const { width, minHeight } = getComputedStyle(section);
      return { width: Number.parseFloat(width), height: Number.parseFloat(minHeight) || section.offsetHeight };
    }));
    rule.textContent = this.flowing ? "@page { margin: 15mm; }" : css;
    if (!this.flowing) this.sections.forEach((section, index) => { section.style.page = names[index]; });
    document.head.append(rule);
    window.addEventListener("afterprint", () => {
      rule.remove();
      this.body.style.zoom = this.scale;
    }, { once: true });
    window.print();
  }

  focus() { this.scroller.focus({ preventScroll: true }); }
}

/** Waits until pictures have their size, but not forever. */
export function settle(root) {
  const pictures = [...root.querySelectorAll("img")].filter((image) => !image.complete).map((image) =>
    new Promise((resolve) => { image.onload = resolve; image.onerror = resolve; }));
  return Promise.race([
    Promise.allSettled([document.fonts.ready, ...pictures]),
    new Promise((resolve) => { setTimeout(resolve, 10000); }),
  ]);
}

/** An error the app has its own explanation for. */
export function problem(key) {
  return Object.assign(new Error(key), { problem: key });
}
