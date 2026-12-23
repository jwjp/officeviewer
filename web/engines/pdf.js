import * as pdfjs from "../vendor/pdfjs/pdf.min.mjs";

const at = (path) => new URL(`../vendor/pdfjs/${path}`, import.meta.url).href;
pdfjs.GlobalWorkerOptions.workerSrc = at("pdf.worker.min.mjs");

const PX_PER_POINT = 96 / 72;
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
    this.guess = this.measure(firstPage);
    this.texts = new Map();
  }

  measure(page) {
    const { width, height } = page.getViewport({ scale: PX_PER_POINT });
    return { width, height };
  }

  sizeOf(index) { return this.sizes[index] ?? this.guess; }

  async loadSize(index) {
    this.sizes[index] ??= this.measure(await this.pdf.getPage(index + 1));
    return this.sizes[index];
  }

  renderPage(index, scale, forPrint = false) {
    const canvas = document.createElement("canvas");
    let render = null;
    let disposed = false;
    const ready = (async () => {
      const page = await this.pdf.getPage(index + 1);
      if (disposed) return;
      const base = page.getViewport({ scale: PX_PER_POINT });
      const wanted = scale * (forPrint ? 1 : window.devicePixelRatio || 1);
      const limit = Math.sqrt(MAX_CANVAS_PIXELS / (base.width * base.height));
      const viewport = page.getViewport({ scale: PX_PER_POINT * Math.min(wanted, limit) });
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
      viewport: page.getViewport({ scale: 1 }),
    });
    await layer.render();
    await this.addLinks(page, element);
    return { element, spans: layer.textDivs, dispose: () => layer.cancel() };
  }

  async addLinks(page, element) {
    const viewport = page.getViewport({ scale: 1 });
    for (const note of await page.getAnnotations()) {
      if (note.subtype !== "Link" || !(note.url || note.dest)) continue;
      const [x1, y1] = viewport.convertToViewportPoint(note.rect[0], note.rect[1]);
      const [x2, y2] = viewport.convertToViewportPoint(note.rect[2], note.rect[3]);
      const link = document.createElement("a");
      link.className = "page-link";
      link.href = "#";
      link.title = note.url ?? "";
      link.style.left = `${(Math.min(x1, x2) / viewport.width) * 100}%`;
      link.style.top = `${(Math.min(y1, y2) / viewport.height) * 100}%`;
      link.style.width = `${(Math.abs(x2 - x1) / viewport.width) * 100}%`;
      link.style.height = `${(Math.abs(y2 - y1) / viewport.height) * 100}%`;
      link.addEventListener("click", async (event) => {
        event.preventDefault();
        if (note.url) this.onLink({ url: note.url });
        else {
          const target = await this.pageOf(note.dest);
          if (target !== null) this.onLink({ page: target });
        }
      });
      element.append(link);
    }
  }

  async pageOf(dest) {
    try {
      const target = typeof dest === "string" ? await this.pdf.getDestination(dest) : dest;
      const ref = target?.[0];
      if (Number.isInteger(ref)) return ref;
      return ref ? await this.pdf.getPageIndex(ref) : null;
    } catch {
      return null;
    }
  }

  async outline() {
    const entries = [];
    const walk = async (items, level) => {
      for (const item of items ?? []) {
        if (entries.length >= 2000) return;
        entries.push({ title: item.title, level, page: await this.pageOf(item.dest) });
        await walk(item.items, level + 1);
      }
    };
    await walk(await this.pdf.getOutline(), 0);
    return entries.filter((entry) => entry.page !== null);
  }

  destroy() { this.task.destroy(); }
}
