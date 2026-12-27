// DOCX, ODT, RTF, EPUB, PPTX and ODP become HTML, so they live in a sandboxed
// frame with an opaque origin: no access to this page, its storage, the desktop commands or the
// network. The two sides only exchange messages.

import { isSite } from "../site.js";

const BOOT_TIMEOUT = 20000;

export function openFramed(bytes, format, root, hooks) {
  const frame = document.createElement("iframe");
  frame.className = "document-frame";
  frame.title = "Document";
  frame.setAttribute("sandbox", "allow-scripts allow-modals");
  const address = new URL(`../frame/${format}.html`, import.meta.url).href;
  // The service worker does not serve frames with an opaque origin, so offline the page has to
  // read the file. In the web version it is complete in itself (site/build.mjs).
  const load = async () => {
    if (!isSite) return void (frame.src = address);
    const response = await fetch(address);
    if (!response.ok) throw new Error(`The document frame could not be loaded (${response.status})`);
    frame.srcdoc = await response.text();
  };

  const send = (command, value) => frame.contentWindow?.postMessage({ command, value }, "*");
  let printing = null;

  const view = {
    setZoom: (value) => send("setZoom", value),
    zoomBy: (value) => send("zoomBy", value),
    goTo: (value) => send("goTo", value),
    find: (value) => send("find", value),
    findStep: (value) => send("findStep", value),
    setSide: (value) => send("setSide", value),
    focus: () => { frame.focus(); send("focus"); },
    print: (progress) => new Promise((resolve, reject) => {
      printing = { progress, resolve, reject };
      send("print");
    }),
    async present() {
      await frame.requestFullscreen();
      frame.focus();
      send("present", true);
      const leave = () => {
        if (document.fullscreenElement) return;
        document.removeEventListener("fullscreenchange", leave);
        send("present", false);
      };
      document.addEventListener("fullscreenchange", leave);
    },
    destroy() {
      window.removeEventListener("message", receive);
      frame.remove();
    },
  };

  let receive;
  const opened = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("The document frame did not start")), BOOT_TIMEOUT);
    let started = false;
    const events = {
      boot() {
        if (started) return;
        started = true;
        clearTimeout(timer);
        frame.contentWindow.postMessage({ command: "open", value: bytes.buffer }, "*", [bytes.buffer]);
      },
      opened: (value) => resolve({ view, ...value }),
      failed: (value) => reject(Object.assign(new Error(value.message), { key: value.problem })),
      page: (value) => hooks.onPage?.(value),
      zoom: (value) => hooks.onZoom?.(value),
      find: (value) => hooks.onFind?.(value),
      link: (value) => hooks.onLink?.(value),
      key: (value) => hooks.onKey?.(value),
      drop: (value) => { if (value instanceof File) hooks.onDrop?.(value); },
      printProgress: ({ page, count }) => printing?.progress?.(page, count),
      printed: () => printing?.resolve(),
      printFailed: ({ message }) => printing?.reject(new Error(message)),
      leave: () => { if (document.fullscreenElement) document.exitFullscreen(); },
    };
    receive = (event) => {
      if (event.source !== frame.contentWindow) return;
      const name = event.data?.event;
      if (Object.hasOwn(events, name)) events[name](event.data.value);
    };
    window.addEventListener("message", receive);
    load().catch((error) => { clearTimeout(timer); reject(error); });
  });

  root.replaceChildren(frame);
  return opened.catch((error) => {
    view.destroy();
    throw error;
  });
}
