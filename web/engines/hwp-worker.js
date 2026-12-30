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

const runsOf = (page) => JSON.parse(doc.getPageTextLayout(page)).runs;

/** The links of a paragraph. Text outside the body, such as in headers, has none the engine can tell. */
function linksOf(target) {
  try {
    return JSON.parse(doc.getHyperlinkContext(target)).links.filter(({ uri }) => /^(https?|mailto):/i.test(uri ?? ""));
  } catch {
    return [];
  }
}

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
  text: ({ page }) => runsOf(page).map(({ text, x, y, w, h, fontSize }) => ({ str: text, x, y, w, h, size: fontSize })),
  /** Web and email links: { url, x, y, w, h } for each piece of text that belongs to one. */
  links({ page }) {
    const known = new Map();
    const pieces = [];
    for (const run of runsOf(page)) {
      const cellPath = (run.cellPath ?? []).map(({ controlIndex, cellIndex, cellParaIndex }) => [controlIndex, cellIndex, cellParaIndex]);
      const target = JSON.stringify({ section: run.secIdx, para: cellPath.length ? run.parentParaIdx : run.paraIdx, cellPath });
      if (!known.has(target)) known.set(target, linksOf(target));
      for (const { start, end, uri } of known.get(target)) {
        const from = Math.max(0, start - run.charStart);
        const to = Math.min(run.charX.length - 1, end - run.charStart);
        if (to > from) pieces.push({ url: uri, x: run.x + run.charX[from], y: run.y, w: run.charX[to] - run.charX[from], h: run.h });
      }
    }
    return pieces;
  },
  notes: () => JSON.parse(doc.getMemoList()),
  about: () => JSON.parse(doc.getDocumentSummary()),
};

let queue = Promise.resolve();
self.addEventListener("message", ({ data: { name, args } }) => {
  queue = queue.then(async () => {
    try {
      self.postMessage({ result: await operations[name](args) });
    } catch (error) {
      self.postMessage({ error: String(error?.message ?? error) });
    }
  });
});
