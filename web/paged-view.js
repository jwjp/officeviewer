// Scrolls, zooms, searches and prints a document made of fixed-size pages.
// Only pages near the viewport are drawn.
//
// A document provides:
//   pageCount, sizeOf(i) -> { width, height } in CSS pixels at 100%
//   fit: "raster" (redraw on zoom), "fill" (stretch) or "transform" (scale)
//   renderPage(i, scale) -> { element, ready, dispose() }
//   textLayer?(i) -> { element, spans, dispose() }
//   pageText(i) -> [{ str, box?, breakAfter? }]
//   loadSize?(i) -> size, when sizes are not known up front
//   topOf?(i, spot) -> how far down the page a link points, in the same pixels
//   rotate?() turns every page to the right

import { addZoomGestures, keepSpot } from "./zoom.js";
import { buildIndex, findMatches, normalizeQuery, paintRanges } from "./find.js";
import { paperFor } from "./paper.js";
import { Trail } from "./trail.js";

const GAP = 16;
const MIN_SCALE = 0.1;
const MAX_SCALE = 5;
const THUMB_WIDTH = 120;
const MAX_MATCHES = 5000;
const NAMED_PAGES = CSS.supports("page", "sheet-0");
const pause = () => new Promise((resolve) => setTimeout(resolve));

export class PagedView {
  constructor(root, doc, hooks = {}) {
    this.root = root;
    this.doc = doc;
    this.hooks = hooks;
    this.scale = 1;
    this.mode = "width";
    this.page = 0;
    this.matches = [];
    this.matchIndex = -1;
    this.findToken = 0;
    this.mounted = new Map();
    this.thumbs = new Map();
    this.indexes = new Map();
    // Pages at or close to the visible part.
    this.near = new Set();
    this.trail = new Trail(this, hooks.onTrail);

    root.classList.add("paged");
    this.side = document.createElement("div");
    this.side.className = "thumbs";
    this.side.hidden = true;
    this.scroller = document.createElement("div");
    this.scroller.className = "scroller";
    this.scroller.tabIndex = 0;
    this.scroller.setAttribute("role", "region");
    addZoomGestures(this.scroller, this);
    root.replaceChildren(this.side, this.scroller);

    this.pages = Array.from({ length: doc.pageCount }, (_, index) => {
      const element = document.createElement("div");
      element.className = "page";
      element.dataset.page = String(index);
      this.scroller.append(element);
      return element;
    });

    this.observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const index = Number(entry.target.dataset.page);
        if (entry.isIntersecting) {
          this.near.add(index);
          this.mount(index);
        } else {
          this.near.delete(index);
          if (index !== this.pinned) this.unmount(index);
        }
      }
    }, { root: this.scroller, rootMargin: "100% 0px" });

    this.scroller.addEventListener("scroll", () => {
      this.trackPage();
      this.hooks.onScroll?.();
    }, { passive: true });
    this.resizer = new ResizeObserver(() => { if (this.mode !== "custom") this.applyFit(); });

    this.applyFit();
    this.pages.forEach((page) => this.observer.observe(page));
    this.resizer.observe(this.scroller);
    this.report();
  }

  // Layout and zoom

  fitScale() {
    const { width, height } = this.doc.sizeOf(this.page);
    const wide = (this.scroller.clientWidth - GAP * 2) / width;
    if (this.mode === "page") {
      return Math.min(wide, (this.scroller.clientHeight - GAP * 2) / height);
    }
    // Text gets uncomfortably large when a portrait page fills a wide window.
    return Math.min(wide, this.doc.maxFitScale ?? 1.5);
  }

  applyFit() {
    if (this.scroller.clientWidth > 0) this.setScale(this.fitScale());
  }

  setZoom(value) {
    if (value === "width" || value === "page") {
      this.mode = value;
      this.applyFit();
    } else {
      this.mode = "custom";
      this.setScale(value);
    }
  }

  zoomBy(factor) { this.setZoom(this.scale * factor); }

  zoomAt(scale, x, y) {
    keepSpot(this.scroller, this.pages[this.pageAt(this.scroller.scrollTop + y)], x, y, () => this.setZoom(scale));
  }

  /** Turns the pages to the right. Text and matches stay as they are. */
  rotate() {
    if (!this.doc.rotate) return;
    const { page } = this;
    this.doc.rotate();
    this.observer.disconnect();
    [...this.mounted.keys()].forEach((index) => this.unmount(index));
    const visible = !this.side.hidden;
    this.dropThumbs();
    this.pages.forEach((_, index) => this.layout(index));
    if (this.mode !== "custom") this.applyFit();
    this.moveTo(page);
    this.pages.forEach((element) => this.observer.observe(element));
    this.setSide(visible);
  }

  setScale(value) {
    const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, value));
    const anchor = this.anchor();
    this.scale = scale;
    this.scroller.style.setProperty("--scale", scale);
    this.pages.forEach((_, index) => this.layout(index));
    this.restore(anchor);
    if (this.doc.fit === "raster") {
      clearTimeout(this.redrawTimer);
      this.redrawTimer = setTimeout(() => {
        for (const [index, state] of this.mounted) {
          if (state.scale !== this.scale) this.draw(index, state);
        }
      }, 120);
    }
    this.hooks.onZoom?.({ percent: Math.round(scale * 100), mode: this.mode });
  }

  layout(index) {
    const { width, height } = this.doc.sizeOf(index);
    this.pages[index].style.width = `${width * this.scale}px`;
    this.pages[index].style.height = `${height * this.scale}px`;
  }

  anchor() {
    const page = this.pages[this.page];
    if (!page || !page.offsetHeight) return null;
    return { page, ratio: (this.scroller.scrollTop - page.offsetTop) / page.offsetHeight };
  }

  restore(anchor) {
    if (anchor) this.scroller.scrollTop = anchor.page.offsetTop + anchor.ratio * anchor.page.offsetHeight;
  }

  // Navigation

  /** The page at a height of the whole document. */
  pageAt(line) {
    let low = 0;
    let high = this.pages.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (this.pages[middle].offsetTop <= line) low = middle;
      else high = middle - 1;
    }
    return low;
  }

  trackPage() {
    const page = this.pageAt(this.scroller.scrollTop + this.scroller.clientHeight / 3);
    if (page !== this.page) {
      this.page = page;
      this.report();
    }
  }

  /** Where the reader is: how far the top of the view is down a page. */
  place() { return { page: this.page, ratio: this.anchor()?.ratio ?? 0 }; }

  setPlace({ page, ratio }) {
    if (!this.pages[page]) return;
    this.page = page;
    this.restore({ page: this.pages[page], ratio });
    this.report();
  }

  back() { this.trail.back(); }

  report() {
    this.hooks.onPage?.({ page: this.page, count: this.pages.length });
    const chosen = this.side.querySelector("[aria-current]");
    chosen?.removeAttribute("aria-current");
    const thumb = this.side.children[this.page];
    thumb?.setAttribute("aria-current", "page");
    if (thumb && !this.side.hidden) thumb.scrollIntoView({ block: "nearest" });
  }

  /** Follows a link or a choice of the reader: a page number, or { page, spot } from the document. */
  goTo(target) {
    const { page, spot } = typeof target === "object" ? target : { page: target };
    if (!Number.isInteger(page)) return;
    this.trail.mark();
    this.moveTo(page);
    if (spot && this.doc.topOf) this.moveToSpot(this.page, spot);
  }

  async moveToSpot(index, spot) {
    const top = await this.doc.topOf(index, spot).catch(() => null);
    if (top === null || this.page !== index) return;
    this.layout(index);
    this.scroller.scrollTop = this.pages[index].offsetTop + Math.max(0, top * this.scale - GAP);
  }

  moveTo(index) {
    const page = this.pages[Math.min(this.pages.length - 1, Math.max(0, index))];
    if (page) this.scroller.scrollTop = page.offsetTop - GAP;
    // A short last page may never reach the tracking line.
    if (page) {
      this.page = Number(page.dataset.page);
      this.report();
    }
  }

  // Drawing

  mount(index) {
    const existing = this.mounted.get(index);
    if (existing) return existing.done;
    const state = { alive: true };
    this.mounted.set(index, state);
    state.done = this.fill(index, state).catch((error) => {
      if (!state.alive) return;
      this.pages[index].classList.add("failed");
      this.hooks.onPageError?.({ page: index, message: String(error?.message ?? error) });
    });
    return state.done;
  }

  async fill(index, state) {
    if (this.doc.loadSize) {
      const before = this.doc.sizeOf(index);
      const size = await this.doc.loadSize(index);
      if (!state.alive) return;
      if (size.width !== before.width || size.height !== before.height) {
        const anchor = this.anchor();
        this.layout(index);
        this.restore(anchor);
      }
    }
    await this.draw(index, state);
    if (!state.alive || !this.doc.textLayer) return;
    const layer = await this.doc.textLayer(index);
    if (!state.alive) return layer.dispose?.();
    state.layer = layer;
    this.pages[index].append(layer.element);
    this.paintMatches();
  }

  async draw(index, state) {
    const scale = this.scale;
    state.scale = scale;
    const drawing = this.doc.renderPage(index, scale);
    state.pending?.dispose();
    state.pending = drawing;
    try {
      await drawing.ready;
    } catch (error) {
      // Stopped, because the page went away or is drawn anew.
      if (!state.alive || state.pending !== drawing) return;
      throw error;
    }
    if (!state.alive || state.pending !== drawing) return drawing.dispose();
    state.pending = null;
    drawing.element.classList.add("content", this.doc.fit);
    if (state.drawing) {
      state.drawing.element.replaceWith(drawing.element);
      state.drawing.dispose();
    } else {
      this.pages[index].prepend(drawing.element);
    }
    state.drawing = drawing;
  }

  unmount(index) {
    const state = this.mounted.get(index);
    if (!state) return;
    state.alive = false;
    state.pending?.dispose();
    state.drawing?.dispose();
    state.layer?.dispose?.();
    this.mounted.delete(index);
    this.pages[index].replaceChildren();
    this.pages[index].classList.remove("failed");
  }

  // Thumbnails

  dropThumbs() {
    this.thumbObserver?.disconnect();
    this.thumbObserver = null;
    this.thumbs.forEach((drawing) => drawing.dispose());
    this.thumbs.clear();
    this.side.replaceChildren();
  }

  setSide(visible) {
    this.side.hidden = !visible;
    if (!visible || this.thumbObserver) return this.report();
    this.thumbObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const index = Number(entry.target.dataset.page);
        const box = entry.target.firstElementChild;
        if (entry.isIntersecting && !this.thumbs.has(index)) {
          const drawing = this.doc.renderPage(index, THUMB_WIDTH / this.doc.sizeOf(index).width);
          this.thumbs.set(index, drawing);
          drawing.ready.then(() => {
            if (this.thumbs.get(index) !== drawing) return;
            drawing.element.classList.add("content", this.doc.fit);
            box.replaceChildren(drawing.element);
          }, () => {});
        } else if (!entry.isIntersecting && this.thumbs.has(index)) {
          this.thumbs.get(index).dispose();
          this.thumbs.delete(index);
          box.replaceChildren();
        }
      }
    }, { root: this.side, rootMargin: "50% 0px" });
    this.pages.forEach((_, index) => {
      const { width, height } = this.doc.sizeOf(index);
      const button = document.createElement("button");
      button.type = "button";
      button.className = "thumb";
      button.dataset.page = String(index);
      const box = document.createElement("span");
      box.className = "thumb-page";
      box.style.cssText = `width:${THUMB_WIDTH}px;height:${(THUMB_WIDTH * height) / width}px;--scale:${THUMB_WIDTH / width}`;
      const label = document.createElement("span");
      label.textContent = String(index + 1);
      button.append(box, label);
      button.addEventListener("click", () => this.goTo(index));
      this.side.append(button);
      this.thumbObserver.observe(button);
    });
    this.report();
  }

  // Search

  async indexOf(page) {
    let index = this.indexes.get(page);
    if (!index) {
      index = buildIndex(await this.doc.pageText(page), this.doc.separateText);
      this.indexes.set(page, index);
    }
    return index;
  }

  async find(query) {
    const token = ++this.findToken;
    this.matches = [];
    this.matchIndex = -1;
    if (!normalizeQuery(query)) {
      this.paintMatches();
      this.hooks.onFind?.({ index: -1, total: 0, busy: false });
      return;
    }
    const start = this.page;
    for (let page = 0; page < this.pages.length; page += 1) {
      const index = await this.indexOf(page).catch(() => null);
      if (page % 8 === 7) await pause();
      if (token !== this.findToken) return;
      if (!index) continue;
      for (const match of findMatches(index, query, MAX_MATCHES - this.matches.length)) {
        this.matches.push({ page, ...match });
      }
      if (this.matchIndex < 0 && page >= start && this.matches.at(-1)?.page === page) {
        this.matchIndex = this.matches.findIndex((match) => match.page === page);
        this.showMatch();
      }
      if (page % 16 === 15) this.reportFind(true);
      if (this.matches.length >= MAX_MATCHES) break;
    }
    if (this.matchIndex < 0 && this.matches.length) {
      this.matchIndex = 0;
      this.showMatch();
    }
    this.paintMatches();
    this.reportFind(false);
  }

  findStep(direction) {
    if (!this.matches.length) return;
    this.matchIndex = (this.matchIndex + direction + this.matches.length) % this.matches.length;
    this.showMatch();
    this.reportFind(false);
  }

  reportFind(busy) {
    this.hooks.onFind?.({ index: this.matchIndex, total: this.matches.length, busy });
  }

  async showMatch() {
    const match = this.matches[this.matchIndex];
    // The page of the match is drawn even when it is not visible yet.
    const { pinned } = this;
    this.pinned = match.page;
    if (pinned !== match.page && this.mounted.has(pinned) && !this.near.has(pinned)) this.unmount(pinned);
    if (match.page !== this.page) this.moveTo(match.page);
    await this.mount(match.page);
    if (this.matches[this.matchIndex] !== match) return;
    const target = this.paintMatches();
    if (!target) return;
    const box = target.getBoundingClientRect();
    const view = this.scroller.getBoundingClientRect();
    if (box.top < view.top + 40 || box.bottom > view.bottom - 40) {
      this.scroller.scrollTop += box.top - view.top - view.height / 3;
    }
    if (box.left < view.left || box.right > view.right) {
      this.scroller.scrollLeft += box.left - view.left - view.width / 3;
    }
  }

  /** Highlights matches on the drawn pages; returns the current one. */
  paintMatches() {
    const ranges = [];
    let current = null;
    this.scroller.querySelectorAll(".match-box").forEach((box) => box.remove());
    this.matches.forEach((match, index) => {
      const state = this.mounted.get(match.page);
      if (!state?.drawing) return;
      let target = null;
      if (state.layer) {
        target = rangeIn(state.layer.spans, match);
        if (target) ranges.push(target);
      } else if (this.doc.boxOf) {
        const box = this.doc.boxOf(match.page, match.from.item);
        target = document.createElement("div");
        target.className = index === this.matchIndex ? "match-box current" : "match-box";
        const style = target.style;
        style.left = `calc(${box.x}px * var(--scale))`;
        style.top = `calc(${box.y}px * var(--scale))`;
        style.width = `calc(${box.w}px * var(--scale))`;
        style.height = `calc(${box.h}px * var(--scale))`;
        this.pages[match.page].append(target);
      }
      if (index === this.matchIndex) current = target;
    });
    if (!this.doc.boxOf) paintRanges(ranges, current);
    return current;
  }

  // Printing

  async print(progress) {
    const sheet = document.createElement("div");
    sheet.className = "print-root";
    const rule = document.createElement("style");
    const sizes = [];
    const drawings = [];
    const cleanup = () => {
      drawings.forEach((drawing) => drawing.dispose());
      sheet.remove();
      rule.remove();
    };
    try {
      for (let index = 0; index < this.pages.length; index += 1) {
        progress?.(index + 1, this.pages.length);
        if (this.doc.loadSize) await this.doc.loadSize(index);
        const { width, height } = this.doc.sizeOf(index);
        sizes.push({ width, height });
        const raster = this.doc.fit === "raster";
        let drawing = this.doc.renderPage(index, raster ? 2 : 1, true);
        drawings.push(drawing);
        await drawing.ready;
        if (raster) {
          const picture = await compress(drawing.element);
          drawing.dispose();
          drawing = picture;
          drawings[index] = drawing;
        }
        if (this.destroyed) throw new Error("The document was closed");
        const first = sizes[0];
        const fit = NAMED_PAGES ? 1 : Math.min(first.width / width, first.height / height);
        const page = document.createElement("div");
        page.className = "print-page";
        page.style.cssText = `width:${width * fit}px;height:${height * fit}px;--scale:${fit}`;
        drawing.element.classList.add("content", this.doc.fit);
        page.append(drawing.element);
        sheet.append(page);
      }
    } catch (error) {
      cleanup();
      throw error;
    }
    const { css, names } = paperFor(sizes);
    rule.textContent = css;
    [...sheet.children].forEach((page, index) => { page.style.page = names[index]; });
    document.head.append(rule);
    document.body.append(sheet);
    window.addEventListener("afterprint", cleanup, { once: true });
    window.print();
  }

  focus() { this.scroller.focus({ preventScroll: true }); }

  destroy() {
    this.destroyed = true;
    this.findToken += 1;
    clearTimeout(this.redrawTimer);
    this.observer.disconnect();
    this.dropThumbs();
    this.resizer.disconnect();
    [...this.mounted.keys()].forEach((index) => this.unmount(index));
    if (!this.doc.boxOf) paintRanges([], null);
    this.root.replaceChildren();
    this.root.classList.remove("paged");
    this.doc.destroy?.();
  }
}

/**
 * Replaces a drawn page by a picture file. A bitmap takes about 14 MB, so a
 * long document would not fit in memory. Scans are far smaller as JPEG.
 */
async function compress(canvas) {
  const save = (type, quality) => new Promise((resolve) => { canvas.toBlob(resolve, type, quality); });
  let file = await save("image/png");
  if (!file || file.size > 1.5 * 1024 * 1024) file = await save("image/jpeg", 0.92) ?? file;
  if (!file) throw new Error("The page could not be saved for printing");
  const element = new Image();
  element.alt = "";
  const url = URL.createObjectURL(file);
  await new Promise((resolve, reject) => {
    element.onload = resolve;
    element.onerror = () => reject(new Error("The page could not be read for printing"));
    element.src = url;
  });
  return { element, dispose: () => URL.revokeObjectURL(url) };
}

function rangeIn(spans, { from, to }) {
  const start = spans[from.item]?.firstChild;
  const end = spans[to.item]?.firstChild;
  if (!start || !end) return null;
  const range = new Range();
  range.setStart(start, Math.min(from.offset, start.length));
  range.setEnd(end, Math.min(to.offset, end.length));
  return range;
}
