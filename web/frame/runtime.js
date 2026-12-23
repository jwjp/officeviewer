// Shared by the document frames. `open(bytes, root, hooks)` returns
// { view, outline }.
import { shortcutOf } from "../shortcuts.js";

const decode = (text) => { try { return decodeURIComponent(text); } catch { return text; } };

export function runFrame(open) {
  const send = (event, value) => parent.postMessage({ event, value }, "*");
  const root = document.getElementById("stage");
  let view = null;

  const hooks = {
    onPage: (value) => send("page", value),
    onZoom: (value) => send("zoom", value),
    onFind: (value) => send("find", value),
    onLink: (value) => send("link", value),
    onLeave: () => send("leave"),
  };

  const commands = {
    async open(buffer) {
      if (view) return;
      try {
        const result = await open(new Uint8Array(buffer), root, hooks);
        view = result.view;
        send("opened", { outline: result.outline ?? [] });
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
  for (const name of ["setZoom", "zoomBy", "goTo", "find", "findStep", "setSide", "present", "focus"]) {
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
    const action = shortcutOf(event);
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

  send("boot");
}
