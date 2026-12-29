import { PagedView } from "../paged-view.js";

/** Pages with a full-screen presentation. Used for PPTX and ODP. */
export class SlideView extends PagedView {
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
      this.moveTo(page);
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
