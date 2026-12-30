import * as pdfjs from "../vendor/pdfjs/pdf.min.mjs";
import { dateOf } from "../about.js";
import { linkOver } from "./link.js";

const at = (path) => new URL(`../vendor/pdfjs/${path}`, import.meta.url).href;
pdfjs.GlobalWorkerOptions.workerSrc = at("pdf.worker.min.mjs");

const PX_PER_POINT = 96 / 72;
// Kinds of notes that are drawn on the page or hold no words of a reader.
const SILENT = new Set(["Link", "Widget", "Popup", "FreeText"]);
const MAX_NOTE_PAGES = 2000;
const MAX_CANVAS_PIXELS = 16_000_000;

/** `askPassword(wasWrong)` resolves to a password, or null to cancel. */
export async function openPdf(bytes, { askPassword, onLink }) {
  const task = pdfjs.getDocument({
    data: bytes,
    cMapUrl: at("cmaps/"),
    cMapPacked: true,
    standardFontDataUrl: at("standard_fonts/"),
    wasmUrl: at("wasm/"),
    iccUrl: at("iccs/"),
    isEvalSupported: false,
    enableXfa: false,
  });
  let cancelled = false;
  task.onPassword = async (submit, reason) => {
    const password = await askPassword(reason === pdfjs.PasswordResponses.INCORRECT_PASSWORD);
    if (password === null) {
      cancelled = true;
      task.destroy();
    } else {
      submit(password);
    }
  };
  let pdf;
  try {
    pdf = await task.promise;
  } catch (error) {
    if (cancelled) throw Object.assign(new Error("cancelled"), { code: "cancelled" });
    throw error;
  }
  return new PdfDocument(pdf, task, await pdf.getPage(1), onLink);
}

class PdfDocument {
  fit = "raster";

  constructor(pdf, task, firstPage, onLink) {
    this.pdf = pdf;
    this.task = task;
    this.onLink = onLink;
    this.pageCount = pdf.numPages;
    this.sizes = [];
    this.turn = 0;
    this.guess = this.measure(firstPage);
    this.texts = new Map();
  }

  /** The size before the reader turns the page. */
  measure(page) {
    const { width, height } = page.getViewport({ scale: PX_PER_POINT });
    return { width, height };
  }

  sizeOf(index) {
    const { width, height } = this.sizes[index] ?? this.guess;
    return this.turn % 180 ? { width: height, height: width } : { width, height };
  }

  rotate() { this.turn = (this.turn + 90) % 360; }

  viewport(page, scale) { return page.getViewport({ scale, rotation: (page.rotate + this.turn) % 360 }); }

  async loadSize(index) {
    this.sizes[index] ??= this.measure(await this.pdf.getPage(index + 1));
    return this.sizeOf(index);
  }

  async topOf(index, { left, top }) {
    await this.loadSize(index);
    const [, y] = this.viewport(await this.pdf.getPage(index + 1), PX_PER_POINT).convertToViewportPoint(left, top);
    return y;
  }

  renderPage(index, scale, forPrint = false) {
    const canvas = document.createElement("canvas");
    let render = null;
    let disposed = false;
    const ready = (async () => {
      const page = await this.pdf.getPage(index + 1);
      if (disposed) return;
      const base = this.viewport(page, PX_PER_POINT);
      const wanted = scale * (forPrint ? 1 : window.devicePixelRatio || 1);
      const limit = Math.sqrt(MAX_CANVAS_PIXELS / (base.width * base.height));
      const viewport = this.viewport(page, PX_PER_POINT * Math.min(wanted, limit));
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      render = page.render({ canvas, viewport, intent: forPrint ? "print" : "display" });
      await render.promise;
    })();
    return {
      element: canvas,
      ready,
      dispose() {
        disposed = true;
        render?.cancel();
        // Give the bitmap back at once instead of waiting for collection.
        canvas.width = 0;
        canvas.height = 0;
      },
    };
  }

  async content(index) {
    if (!this.texts.has(index)) {
      const page = await this.pdf.getPage(index + 1);
      this.texts.set(index, await page.getTextContent());
    }
    return this.texts.get(index);
  }

  async pageText(index) {
    const { items } = await this.content(index);
    return items.filter((item) => item.str !== undefined).map((item) => ({ str: item.str }));
  }

  async textLayer(index) {
    const page = await this.pdf.getPage(index + 1);
    const element = document.createElement("div");
    element.className = "overlay";
    const text = document.createElement("div");
    text.className = "textLayer";
    element.append(text);
    const layer = new pdfjs.TextLayer({
      textContentSource: await this.content(index),
      container: text,
      viewport: this.viewport(page, 1),
    });
    await layer.render();
    await this.addLinks(page, element);
    return { element, spans: layer.textDivs, dispose: () => layer.cancel() };
  }

  async addLinks(page, element) {
    const viewport = this.viewport(page, 1);
    for (const note of await page.getAnnotations()) {
      if (note.subtype !== "Link" || !(note.url || note.dest)) continue;
      const [x1, y1] = viewport.convertToViewportPoint(note.rect[0], note.rect[1]);
      const [x2, y2] = viewport.convertToViewportPoint(note.rect[2], note.rect[3]);
      const link = linkOver(note.url ?? "", async () => {
        const target = note.url ? { url: note.url } : await this.targetOf(note.dest);
        if (target) this.onLink(target);
      });
      link.style.left = `${(Math.min(x1, x2) / viewport.width) * 100}%`;
      link.style.top = `${(Math.min(y1, y2) / viewport.height) * 100}%`;
      link.style.width = `${(Math.abs(x2 - x1) / viewport.width) * 100}%`;
      link.style.height = `${(Math.abs(y2 - y1) / viewport.height) * 100}%`;
      element.append(link);
    }
  }

  /** { page, spot } of a destination, or null. The spot is in the units of the file. */
  async targetOf(dest) {
    try {
      const target = typeof dest === "string" ? await this.pdf.getDestination(dest) : dest;
      const [ref, kind, ...values] = target ?? [];
      const page = Number.isInteger(ref) ? ref : ref ? await this.pdf.getPageIndex(ref) : null;
      if (page === null) return null;
      const [left, top] = { XYZ: values, FitH: [0, values[0]], FitBH: [0, values[0]], FitR: [values[0], values[3]] }[kind?.name] ?? [];
      return { page, spot: Number.isFinite(top) ? { left: left ?? 0, top } : undefined };
    } catch {
      return null;
    }
  }

  async outline() {
    const entries = [];
    const walk = async (items, level) => {
      for (const item of items ?? []) {
        if (entries.length >= 2000) return;
        entries.push({ title: item.title, level, page: await this.targetOf(item.dest) });
        await walk(item.items, level + 1);
      }
    };
    await walk(await this.pdf.getOutline(), 0);
    return entries.filter((entry) => entry.page !== null);
  }

  /** What others wrote on the pages. Text that is on the page itself is not listed. */
  async notes() {
    const notes = [];
    for (let page = 0; page < Math.min(this.pageCount, MAX_NOTE_PAGES) && !this.task.destroyed; page += 1) {
      for (const note of await (await this.pdf.getPage(page + 1)).getAnnotations()) {
        const text = note.contentsObj?.str?.trim();
        if (!text || SILENT.has(note.subtype)) continue;
        notes.push({ text, author: note.titleObj?.str ?? "", date: note.modificationDate ?? "", page: { page, spot: { left: note.rect[0], top: note.rect[3] } } });
      }
    }
    return notes;
  }

  async about() {
    const { info } = await this.pdf.getMetadata();
    return { title: info?.Title, author: info?.Author, modified: dateOf(info?.ModDate ?? info?.CreationDate) };
  }

  destroy() { this.task.destroy(); }
}
