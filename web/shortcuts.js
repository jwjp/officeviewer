/**
 * Keys that would load the page again and lose the document. In the desktop
 * app they do nothing, but F5 starts a presentation.
 */
export function reloadOf(event) {
  if (event.key === "F5") return "present";
  return (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "r" ? "stay" : null;
}

/** The app action for a key press, or null when the page should handle it. */
export function shortcutOf(event) {
  if (event.altKey) return event.key === "ArrowLeft" && !event.ctrlKey && !event.shiftKey ? "back" : null;
  const key = event.key.toLowerCase();
  if (event.ctrlKey || event.metaKey) {
    if (event.shiftKey && key !== "+") return null;
    return { f: "find", o: "open", p: "print", 0: "fit", "=": "zoomIn", "+": "zoomIn", "-": "zoomOut" }[key] ?? null;
  }
  if (key === "f3") return event.shiftKey ? "findPrevious" : "findNext";
  return null;
}
