/**
 * Widens each `.tab` so the text after it reaches its tab stop. A paragraph
 * keeps its stops in `data-stops`; `distance` is used when it has none left,
 * counted from the margin when the paragraph has its distance from it in
 * `data-indent`.
 */
export function setTabs(root, distance) {
  for (const paragraph of root.querySelectorAll("p:has(> .tab, > span .tab, > a .tab)")) {
    const stops = JSON.parse(paragraph.dataset.stops ?? "[]");
    const box = paragraph.getBoundingClientRect();
    const left = box.left + Number.parseFloat(getComputedStyle(paragraph).paddingLeft);
    const indent = Number(paragraph.dataset.indent ?? 0);
    const tabs = [...paragraph.querySelectorAll(".tab")].filter((tab) => tab.closest("p") === paragraph);
    tabs.forEach((tab, index) => {
      tab.style.width = "0";
      const at = tab.getBoundingClientRect().left - left;
      const stop = stops.find((item) => item.at > at + 1) ?? { at: (Math.floor((at + indent + 1) / distance) + 1) * distance - indent, type: "left" };
      let width = stop.at - at;
      if (stop.type !== "left") {
        const range = new Range();
        range.setStartAfter(tab);
        if (tabs[index + 1]) range.setEndBefore(tabs[index + 1]);
        else range.setEnd(paragraph, paragraph.childNodes.length);
        width -= range.getBoundingClientRect().width / (stop.type === "center" ? 2 : 1);
      }
      // Rounding must not push the last word to the next line.
      tab.style.width = `${Math.max(2, Math.min(width, box.right - left - at) - 0.5)}px`;
      if (stop.leader?.trim()) tab.style.borderBottom = "1px dotted currentColor";
    });
  }
}
