import { PptxViewer, RECOMMENDED_ZIP_LIMITS, buildPresentation, parseZipLazyMedia, renderSlide } from "@aiden0z/pptx-renderer";
import { bendWords, fillShapes, watchCharts, withoutMarks } from "./pptx-looks.js";
import { readNotes } from "./pptx-notes.js";
import { preparePptx } from "./pptx-prepare.js";
import { runFrame } from "./runtime.js";
import { SlideView } from "./slide-view.js";

const OPTIONS = { externalMedia: "block", pdfjs: false };

class SlideDocument {
  fit = "transform";
  separateText = true;
  maxFitScale = 5;

  constructor(viewer, { words, fills }, charts) {
    this.viewer = viewer;
    this.words = words;
    this.fills = fills;
    this.charts = charts;
    this.pageCount = viewer.slideCount;
    this.size = { width: viewer.slideWidth, height: viewer.slideHeight };
  }

  sizeOf() { return this.size; }

  renderPage(index) {
    const element = document.createElement("div");
    element.style.width = `${this.size.width}px`;
    element.style.height = `${this.size.height}px`;
    // Charts measure themselves, so the slide is laid out before it is shown.
    element.className = "measuring";
    document.body.append(element);
    const handle = renderSlide(this.viewer.presentationData, this.viewer.presentationData.slides[index], {
      ...OPTIONS, chartInstances: this.charts, onNavigate: (target) => this.viewer.handleNavigate(target),
    });
    element.append(handle.element);
    const ready = handle.ready.then(async () => {
      await bendWords(element, this.words).catch((error) => console.warn("Bent words could not be drawn", error));
      await fillShapes(element, this.fills).catch((error) => console.warn("Pictures in shapes could not be drawn", error));
      // Rows may need more room than the file says.
      for (const table of element.querySelectorAll("div > table")) table.parentElement.style.overflow = "visible";
      element.classList.remove("measuring");
    });
    return {
      element,
      ready,
      dispose() {
        handle.dispose();
        element.remove();
      },
    };
  }

  texts() {
    if (!this.byPage) {
      this.byPage = Array.from({ length: this.pageCount }, () => []);
      // An empty-pattern search is not allowed; matching everything lists each text once.
      for (const entry of this.viewer.searchText(/[\s\S]+/)) {
        this.byPage[entry.slideIndex]?.push({ str: withoutMarks(entry.text), box: entry.bounds });
      }
    }
    return this.byPage;
  }

  async pageText(index) { return this.texts()[index]; }

  boxOf(page, item) { return this.texts()[page][item].box; }
}

runFrame(async (bytes, root, hooks) => {
  const files = await parseZipLazyMedia(bytes.buffer, RECOMMENDED_ZIP_LIMITS);
  const left = await preparePptx(files, bytes);
  const presentation = buildPresentation(files, { lazySlides: true });
  const viewer = new PptxViewer(document.createElement("div"), OPTIONS);
  viewer.load(presentation);
  if (!viewer.slideCount) throw new Error("The presentation has no slides");
  let view = null;
  // The library would open a window; route links through the app instead.
  viewer.handleNavigate = ({ slideIndex, url }) => {
    if (Number.isInteger(slideIndex)) {
      if (view.before) view.showOnly(slideIndex);
      else view.goTo(slideIndex);
    } else if (url) hooks.onLink({ url });
  };
  view = new SlideView(root, new SlideDocument(viewer, left, watchCharts({ plots: left.plots, files })), hooks);
  const notes = await readNotes(files, presentation.slides.map(({ slidePath }) => slidePath), left.read).catch(() => []);
  return { view, notes };
});
