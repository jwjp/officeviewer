/** The app action for a key press, or null when the page should handle it. */
export function shortcutOf(event) {
  if (event.altKey) return null;
  const key = event.key.toLowerCase();
  if (event.ctrlKey || event.metaKey) {
    if (event.shiftKey && key !== "+") return null;
    return { f: "find", o: "open", p: "print", 0: "fit", "=": "zoomIn", "+": "zoomIn", "-": "zoomOut" }[key] ?? null;
  }
  if (key === "f3") return event.shiftKey ? "findPrevious" : "findNext";
  return null;
}
