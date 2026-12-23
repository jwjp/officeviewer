import { PptxViewer, RECOMMENDED_ZIP_LIMITS, buildPresentation, parseZipLazyMedia } from "@aiden0z/pptx-renderer";
import { PagedView } from "../paged-view.js";
import { runFrame } from "./runtime.js";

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

class SlideView extends PagedView {
  present(on) {
    if (on === Boolean(this.before)) return;
    if (on) {
      this.before = { mode: this.mode, scale: this.scale, side: !this.side.hidden };
      this.setSide(false);
    }
    document.body.classList.toggle("presenting", on);
    if (on) {
      this.keys = (event) => this.onPresentKey(event);
      this.clicks = (event) => { if (!event.target.closest("a")) this.step(1); };
      document.addEventListener("keydown", this.keys);
      this.scroller.addEventListener("click", this.clicks);
      this.showOnly(this.page);
    } else {
      document.removeEventListener("keydown", this.keys);
      this.scroller.removeEventListener("click", this.clicks);
      const { mode, scale, side } = this.before;
      this.before = null;
      const page = this.page;
      this.pages.forEach((element) => element.classList.remove("shown"));
      this.setZoom(mode === "custom" ? scale : mode);
      this.setSide(side);
      this.goTo(page);
    }
  }

  fitScale() {
    if (!this.before) return super.fitScale();
    const { width, height } = this.doc.sizeOf();
    return Math.min(this.scroller.clientWidth / width, this.scroller.clientHeight / height);
  }

  trackPage() { if (!this.before) super.trackPage(); }

  showOnly(index) {
    this.page = index;
    this.pages.forEach((element, at) => element.classList.toggle("shown", at === index));
    this.mount(index);
    this.setZoom("page");
    this.report();
  }

  step(by) {
    const next = this.page + by;
    if (next >= 0 && next < this.pages.length) this.showOnly(next);
  }

  onPresentKey(event) {
    if (["ArrowRight", "ArrowDown", "PageDown", " ", "Enter"].includes(event.key)) this.step(1);
    else if (["ArrowLeft", "ArrowUp", "PageUp", "Backspace"].includes(event.key)) this.step(-1);
    else if (event.key === "Home") this.showOnly(0);
    else if (event.key === "End") this.showOnly(this.pages.length - 1);
    else if (event.key === "Escape") this.hooks.onLeave();
    else return;
    event.preventDefault();
  }
}

runFrame(async (bytes, root, hooks) => {
  const files = await parseZipLazyMedia(bytes.buffer, RECOMMENDED_ZIP_LIMITS);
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
