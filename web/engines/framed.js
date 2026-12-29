// DOCX, ODT, RTF, EPUB, PPTX and ODP become HTML, so they live in a sandboxed
// frame with an opaque origin: no access to this page, its storage, the desktop commands or the
// network. The two sides only exchange messages.

import { isSite } from "../site.js";

// How long each attempt waits for the frame to answer. On a busy computer a new frame sometimes
// stays silent for good, and only a fresh one helps.
const ATTEMPTS = [5000, 10000, 20000];

export function openFramed(bytes, format, root, hooks) {
  const address = new URL(`../frame/${format}.html`, import.meta.url).href;
  let frame = null;
  // Keeps the place of this document. When it is gone, another document has been opened.
  let place = document.createElement("div");
  root.replaceChildren(place);

  // The service worker does not serve frames with an opaque origin, so offline the page has to
  // read the file. In the web version it is complete in itself (site/build.mjs).
  async function show() {
    const next = document.createElement("iframe");
    next.className = "document-frame";
    next.title = "Document";
    next.setAttribute("sandbox", "allow-scripts allow-modals");
    if (isSite) {
      const response = await fetch(address);
      if (!response.ok) throw new Error(`The document frame could not be loaded (${response.status})`);
      next.srcdoc = await response.text();
    } else {
      next.src = address;
    }
    if (!place.isConnected) throw new Error("Another document was opened");
    place.replaceWith(next);
    place = frame = next;
  }

  const send = (command, value) => frame?.contentWindow?.postMessage({ command, value }, "*");
  let printing = null;

  const view = {
    setZoom: (value) => send("setZoom", value),
    zoomBy: (value) => send("zoomBy", value),
    goTo: (value) => send("goTo", value),
    find: (value) => send("find", value),
    findStep: (value) => send("findStep", value),
    setSide: (value) => send("setSide", value),
    back: () => send("back"),
    setPlace: (value) => send("setPlace", value),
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
      place.remove();
    },
  };

  let receive;
  const opened = new Promise((resolve, reject) => {
    let timer = 0;
    let started = false;
    const attempt = (number) => {
      if (started) return;
      if (number === ATTEMPTS.length) {
        reject(new Error("The document frame did not start"));
        return;
      }
      if (number) console.warn("The document frame did not answer and is started again");
      timer = setTimeout(attempt, ATTEMPTS[number], number + 1);
      show().catch((error) => { clearTimeout(timer); reject(error); });
    };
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
      trail: (value) => hooks.onTrail?.(value),
      place: (value) => hooks.onPlace?.(value),
      key: (value) => hooks.onKey?.(value),
      drop: (value) => { if (value instanceof File) hooks.onDrop?.(value); },
      printProgress: ({ page, count }) => printing?.progress?.(page, count),
      printed: () => printing?.resolve(),
      printFailed: ({ message }) => printing?.reject(new Error(message)),
      leave: () => { if (document.fullscreenElement) document.exitFullscreen(); },
    };
    receive = (event) => {
      if (!frame || event.source !== frame.contentWindow) return;
      const name = event.data?.event;
      if (Object.hasOwn(events, name)) events[name](event.data.value);
    };
    window.addEventListener("message", receive);
    attempt(0);
  });

  return opened.catch((error) => {
    view.destroy();
    throw error;
  });
}
