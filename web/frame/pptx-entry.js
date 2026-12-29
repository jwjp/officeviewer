import { PptxViewer, RECOMMENDED_ZIP_LIMITS, buildPresentation, parseZipLazyMedia } from "@aiden0z/pptx-renderer";
import { preparePptx } from "./pptx-prepare.js";
import { runFrame } from "./runtime.js";
import { SlideView } from "./slide-view.js";

class SlideDocument {
  fit = "transform";
  separateText = true;
  maxFitScale = 5;

  constructor(viewer) {
    this.viewer = viewer;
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
    const handle = this.viewer.renderSlideToContainer(index, element);
    const ready = Promise.resolve(handle?.ready).then(() => element.classList.remove("measuring"));
    return {
      element,
      ready,
      dispose() {
        handle?.dispose();
        element.remove();
      },
    };
  }

  texts() {
    if (!this.byPage) {
      this.byPage = Array.from({ length: this.pageCount }, () => []);
      // An empty-pattern search is not allowed; matching everything lists each text once.
      for (const entry of this.viewer.searchText(/[\s\S]+/)) {
        this.byPage[entry.slideIndex]?.push({ str: entry.text, box: entry.bounds });
      }
    }
    return this.byPage;
  }

  async pageText(index) { return this.texts()[index]; }

  boxOf(page, item) { return this.texts()[page][item].box; }
}

runFrame(async (bytes, root, hooks) => {
  const files = await parseZipLazyMedia(bytes.buffer, RECOMMENDED_ZIP_LIMITS);
  await preparePptx(files, bytes);
  const presentation = buildPresentation(files, { lazySlides: true });
  const viewer = new PptxViewer(document.createElement("div"), { externalMedia: "block", pdfjs: false });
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
  view = new SlideView(root, new SlideDocument(viewer), hooks);
  return { view };
});
