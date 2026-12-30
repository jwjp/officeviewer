// Shared by the document frames. `open(bytes, root, hooks)` returns
// { view, outline, notes }.
import { reloadOf, shortcutOf } from "../shortcuts.js";

const decode = (text) => { try { return decodeURIComponent(text); } catch { return text; } };

/** Scripts can start before the browser gives the frame its size. Everything measured then is wrong. */
async function sized() {
  for (let waited = 0; !(innerWidth && innerHeight) && waited < 5000; waited += 10) {
    await new Promise((resolve) => { setTimeout(resolve, 10); });
  }
}

export function runFrame(open) {
  const send = (event, value) => parent.postMessage({ event, value }, "*");
  const root = document.getElementById("stage");
  root.setAttribute("role", "main");
  let view = null;
  let booting = 0;
  let started = false;
  let resting = 0;

  const hooks = {
    onPage: (value) => send("page", value),
    onZoom: (value) => send("zoom", value),
    onFind: (value) => send("find", value),
    onLink: (value) => send("link", value),
    onLeave: () => send("leave"),
    onTrail: (value) => send("trail", value),
    onScroll: () => {
      clearTimeout(resting);
      resting = setTimeout(() => send("place", view?.place()), 300);
    },
  };

  const commands = {
    async open(buffer) {
      if (started) return;
      started = true;
      clearInterval(booting);
      try {
        await sized();
        const result = await open(new Uint8Array(buffer), root, hooks);
        view = result.view;
        send("opened", { outline: result.outline ?? [], notes: result.notes ?? [] });
      } catch (error) {
        send("failed", { message: String(error?.message ?? error), problem: error?.problem });
      }
    },
    async print() {
      try {
        await view.print((page, count) => send("printProgress", { page, count }));
        send("printed");
      } catch (error) {
        send("printFailed", { message: String(error?.message ?? error) });
      }
    },
  };
  for (const name of ["setZoom", "zoomBy", "goTo", "find", "findStep", "setSide", "present", "focus", "back", "setPlace"]) {
    commands[name] = (value) => view?.[name]?.(value);
  }

  window.addEventListener("message", (event) => {
    if (event.source !== parent) return;
    const { command, value } = event.data ?? {};
    if (Object.hasOwn(commands, command)) commands[command](value);
  });

  // A link must never navigate the frame itself.
  const onLinkClick = (event) => {
    const link = event.target.closest?.("a[href], area[href]");
    if (!link) return;
    event.preventDefault();
    const href = link.getAttribute("href") ?? link.getAttributeNS("http://www.w3.org/1999/xlink", "href") ?? "";
    if (event.type === "auxclick" && event.button !== 1) return;
    if (href.startsWith("#")) view?.goTo({ anchor: decode(href.slice(1)) });
    else hooks.onLink({ url: href });
  };
  document.addEventListener("click", onLinkClick, true);
  document.addEventListener("auxclick", onLinkClick, true);
  document.addEventListener("submit", (event) => event.preventDefault(), true);

  document.addEventListener("keydown", (event) => {
    // The frames of the web version are text without an address (engines/framed.js).
    const action = shortcutOf(event) ?? (location.protocol === "about:" ? null : reloadOf(event));
    if (!action) return;
    event.preventDefault();
    send("key", action);
  });
  document.addEventListener("dragover", (event) => event.preventDefault());
  document.addEventListener("drop", (event) => {
    event.preventDefault();
    const file = event.dataTransfer?.files?.[0];
    if (file) send("drop", file);
  });

  // On a busy computer the first message can get lost, or arrive without a source, while the browser
  // is still setting up the frame. It is repeated until the page answers.
  send("boot");
  booting = setInterval(() => send("boot"), 200);
}
