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

import { addPinch } from "./pinch.js";
import { buildIndex, findMatches, normalizeQuery, paintRanges } from "./find.js";

const GAP = 16;
const MIN_SCALE = 0.1;
const MAX_SCALE = 5;
const THUMB_WIDTH = 120;
const MAX_MATCHES = 5000;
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

    root.classList.add("paged");
    this.side = document.createElement("div");
    this.side.className = "thumbs";
    this.side.hidden = true;
    this.scroller = document.createElement("div");
    this.scroller.className = "scroller";
    this.scroller.tabIndex = 0;
    this.scroller.setAttribute("role", "region");
    addPinch(this.scroller, this);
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
        if (entry.isIntersecting) this.mount(index);
        else if (index !== this.pinned) this.unmount(index);
      }
    }, { root: this.scroller, rootMargin: "100% 0px" });

    this.scroller.addEventListener("scroll", () => this.trackPage(), { passive: true });
    this.scroller.addEventListener("wheel", (event) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      this.zoomBy(event.deltaY < 0 ? 1.1 : 1 / 1.1);
    }, { passive: false });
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

  trackPage() {
    const line = this.scroller.scrollTop + this.scroller.clientHeight / 3;
    let low = 0;
    let high = this.pages.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (this.pages[middle].offsetTop <= line) low = middle;
      else high = middle - 1;
    }
    if (low !== this.page) {
      this.page = low;
      this.report();
    }
  }

  report() {
    this.hooks.onPage?.({ page: this.page, count: this.pages.length });
    const chosen = this.side.querySelector("[aria-current]");
    chosen?.removeAttribute("aria-current");
    const thumb = this.side.children[this.page];
    thumb?.setAttribute("aria-current", "page");
    if (thumb && !this.side.hidden) thumb.scrollIntoView({ block: "nearest" });
  }

  goTo(index) {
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
      if (state.pending !== drawing) return;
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
    this.pinned = match.page;
    if (match.page !== this.page) this.goTo(match.page);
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
    const first = this.doc.sizeOf(0);
    const rule = document.createElement("style");
    rule.textContent = `@page { size: ${first.width}px ${first.height}px; margin: 0; }`;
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
        const fit = Math.min(first.width / width, first.height / height);
        const drawing = this.doc.renderPage(index, this.doc.fit === "raster" ? 2 : 1, true);
        drawings.push(drawing);
        await drawing.ready;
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
    document.head.append(rule);
    document.body.append(sheet);
    window.addEventListener("afterprint", cleanup, { once: true });
    window.print();
  }

  focus() { this.scroller.focus({ preventScroll: true }); }

  destroy() {
    this.findToken += 1;
    clearTimeout(this.redrawTimer);
    this.observer.disconnect();
    this.thumbObserver?.disconnect();
    this.resizer.disconnect();
    [...this.mounted.keys()].forEach((index) => this.unmount(index));
    this.thumbs.forEach((drawing) => drawing.dispose());
    if (!this.doc.boxOf) paintRanges([], null);
    this.root.replaceChildren();
    this.root.classList.remove("paged");
    this.doc.destroy?.();
  }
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
