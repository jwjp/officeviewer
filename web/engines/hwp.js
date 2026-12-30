import { dateOf } from "../about.js";
import { linkOver } from "./link.js";

class HwpWorker {
  constructor() {
    this.worker = new Worker(new URL("./hwp-worker.js", import.meta.url), { type: "module" });
    // One call at a time, so that pages that were scrolled past can still be left out.
    this.line = [];
    this.running = null;
    this.worker.addEventListener("message", ({ data }) => {
      const call = this.running;
      this.running = null;
      this.next();
      if (data.error !== undefined) call?.reject(new Error(data.error));
      else call?.resolve(data.result);
    });
    this.worker.addEventListener("error", (event) => {
      this.fail(new Error(event.message || "The HWP engine stopped"));
    });
  }

  /** Resolves to undefined when `isWanted` says no once its turn comes. */
  call(name, args, isWanted = () => true) {
    if (this.failure) return Promise.reject(this.failure);
    return new Promise((resolve, reject) => {
      this.line.push({ name, args, isWanted, resolve, reject });
      this.next();
    });
  }

  next() {
    while (!this.running && this.line.length) {
      const call = this.line.shift();
      if (!call.isWanted()) {
        call.resolve(undefined);
        continue;
      }
      this.running = call;
      this.worker.postMessage({ name: call.name, args: call.args });
    }
  }

  fail(error) {
    this.failure = error;
    this.running?.reject(error);
    this.line.forEach((call) => call.reject(error));
    this.running = null;
    this.line = [];
    this.worker.terminate();
  }
}

const needsPassword = (error) => /비밀번호가 필요한|PASSWORD_REQUIRED/i.test(error.message);
const wrongPassword = (error) => /비밀번호가 일치하지 않/.test(error.message);

export async function openHwp(bytes, { askPassword, onLink }) {
  const worker = new HwpWorker();
  try {
    let password;
    for (;;) {
      try {
        const { sizes, outline } = await worker.call("open", { bytes, password });
        if (!sizes.length) throw new Error("The document has no pages");
        return new HwpDocument(worker, sizes, outline, onLink);
      } catch (error) {
        if (!needsPassword(error) && !wrongPassword(error)) throw error;
        password = await askPassword(wrongPassword(error));
        if (password === null) throw Object.assign(new Error("cancelled"), { code: "cancelled" });
      }
    }
  } catch (error) {
    worker.fail(error);
    throw error;
  }
}

class HwpDocument {
  fit = "fill";

  constructor(worker, sizes, outline, onLink) {
    this.worker = worker;
    this.sizes = sizes;
    this.pageCount = sizes.length;
    this.entries = outline;
    this.onLink = onLink;
    this.texts = new Map();
  }

  sizeOf(index) { return this.sizes[index]; }

  // The SVG is shown through <img>, where scripts and network access are off.
  renderPage(index) {
    const image = new Image();
    image.alt = "";
    image.draggable = false;
    let url = null;
    let disposed = false;
    const ready = this.worker.call("svg", { page: index }, () => !disposed).then((svg) => {
      if (disposed) return undefined;
      url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
      image.src = url;
      return image.decode();
    });
    return {
      element: image,
      ready,
      dispose() {
        disposed = true;
        if (url) URL.revokeObjectURL(url);
      },
    };
  }

  pageText(index) {
    if (!this.texts.has(index)) this.texts.set(index, this.worker.call("text", { page: index }));
    return this.texts.get(index);
  }

  async textLayer(index) {
    const [runs, links] = await Promise.all([this.pageText(index), this.worker.call("links", { page: index })]);
    const { width, height } = this.sizes[index];
    const element = document.createElement("div");
    element.className = "overlay hwp-text";
    element.style.width = `${width}px`;
    element.style.height = `${height}px`;
    const context = document.createElement("canvas").getContext("2d");
    const spans = runs.map((run) => {
      const span = document.createElement("span");
      span.textContent = run.str;
      context.font = `${run.size}px sans-serif`;
      const natural = context.measureText(run.str).width;
      const stretch = natural > 0 && run.w > 0 ? run.w / natural : 1;
      span.style.cssText = `left:${run.x}px;top:${run.y}px;font-size:${run.size}px;` +
        `line-height:${run.h}px;transform:scaleX(${stretch})`;
      element.append(span);
      return span;
    });
    for (const { url, x, y, w, h } of links) {
      const link = linkOver(url, () => this.onLink({ url }));
      link.style.cssText = `left:${x}px;top:${y}px;width:${w}px;height:${h}px`;
      element.append(link);
    }
    return { element, spans };
  }

  async outline() {
    // The engine reports pages from 1.
    return this.entries.map((entry) => ({
      title: [entry.number, entry.title].filter(Boolean).join(" "),
      level: Math.max(0, (entry.level ?? 1) - 1),
      page: Math.max(0, (entry.page ?? 1) - 1),
    }));
  }

  async notes() {
    return (await this.worker.call("notes")).map(({ text, author, date, page }) => ({ text, author, date, page }));
  }

  async about() {
    const { title, author, lastSavedAt, createdAt } = await this.worker.call("about");
    return { title, author, modified: dateOf(lastSavedAt ?? createdAt) };
  }

  destroy() { this.worker.fail(new Error("closed")); }
}
