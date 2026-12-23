// Runs the HWP engine away from the page: a slow or broken document can be
// stopped by ending this worker, and it never touches the DOM.
import init, { HwpDocument } from "../vendor/rhwp/rhwp.js";

const context = new OffscreenCanvas(1, 1).getContext("2d");
let lastFont = "";
globalThis.measureTextWidth = (font, text) => {
  if (font !== lastFont) {
    context.font = font;
    lastFont = font;
  }
  return context.measureText(text).width;
};

let engine = null;
let doc = null;

const operations = {
  async open({ bytes, password }) {
    engine ??= init({ module_or_path: new URL("../vendor/rhwp/rhwp_bg.wasm", import.meta.url) });
    await engine;
    doc = password === undefined ? new HwpDocument(bytes) : HwpDocument.openWithPassword(bytes, password);
    doc.setRenderCacheLimit(8);
    const sizes = Array.from({ length: doc.pageCount() }, (_, index) => {
      const { width, height } = JSON.parse(doc.getPageInfo(index));
      return { width, height };
    });
    return { sizes, outline: JSON.parse(doc.getOutlineNavigation()).outline ?? [] };
  },
  svg({ page }) {
    const svg = doc.renderPageSvg(page);
    // Equations use private characters of Hancom's own equation fonts, which
    // show as empty boxes elsewhere. The print profile draws them with normal
    // characters. Fixed upstream after 0.9.3 (rhwp issue 10243).
    return /font-family="(HyhwpEQ|HancomEQN)"/i.test(svg) ? doc.renderPageSvgWithProfile(page, "print") : svg;
  },
  text: ({ page }) =>
    JSON.parse(doc.getPageTextLayout(page)).runs.map(({ text, x, y, w, h, fontSize }) =>
      ({ str: text, x, y, w, h, size: fontSize })),
};

let queue = Promise.resolve();
self.addEventListener("message", ({ data: { id, name, args } }) => {
  queue = queue.then(async () => {
    try {
      self.postMessage({ id, result: await operations[name](args) });
    } catch (error) {
      self.postMessage({ id, error: String(error?.message ?? error) });
    }
  });
});
