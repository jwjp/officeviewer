// Tab stops of Word documents. The renderer draws every tab as one wide space.
// docx-prepare.js marks paragraphs with tabs, setTabs() in tabs.js does the rest.
const elements = (node, name) => [...node.getElementsByTagNameNS("*", name)];
const child = (node, name) => [...(node?.children ?? [])].find((entry) => entry.localName === name);
const attribute = (node, name) => [...(node?.attributes ?? [])].find((entry) => entry.localName === name)?.value;
const TYPES = { center: "center", right: "right", end: "right", decimal: "right" };
const LEADERS = { dot: ".", middleDot: ".", hyphen: "-", underscore: "_", heavy: "_" };
const WORD = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const WIDE = "\u2003";

export const hasTabs = (text) => /<(?:\w+:)?(?:tab\s*\/|ptab\b)/.test(text);

/** Says which stops a paragraph has: its own and those of its styles. */
export class TabStops {
  constructor(styles, settings) {
    this.styles = new Map(styles ? elements(styles, "style").map((style) => [attribute(style, "styleId"), style]) : []);
    this.usual = [...this.styles.values()].find((style) => attribute(style, "type") === "paragraph" && /^(1|true|on)$/.test(attribute(style, "default") ?? ""));
    this.distance = (Number(attribute(settings && elements(settings, "defaultTabStop")[0], "val")) || 720) / 15;
  }

  /** Marks paragraphs with tabs. `mark(stops)` makes the mark. */
  markIn(part, mark) {
    for (const paragraph of elements(part, "p")) {
      const own = (name) => elements(paragraph, name).filter((tab) => tab.parentNode.localName === "r" && tab.closest("p") === paragraph);
      const edges = own("ptab").map((tab) => ({ edge: attribute(tab, "alignment") ?? "left", leader: LEADERS[attribute(tab, "leader")] }));
      if (!edges.length && !own("tab").length) continue;
      for (const tab of own("ptab")) tab.replaceWith(part.createElementNS(WORD, "w:tab"));
      const settings = child(paragraph, "pPr");
      const place = mark(edges.length ? edges : this.of(settings));
      if (settings) settings.after(place);
      else paragraph.prepend(place);
    }
  }

  of(settings) {
    const chain = [settings];
    const known = new Set();
    let style = this.styles.get(attribute(child(settings, "pStyle"), "val")) ?? this.usual;
    while (style && !known.has(style)) {
      known.add(style);
      chain.unshift(child(style, "pPr"));
      style = this.styles.get(attribute(child(style, "basedOn"), "val"));
    }
    const stops = new Map();
    for (const tab of chain.flatMap((level) => [...child(level, "tabs")?.children ?? []])) {
      const at = Number(attribute(tab, "pos"));
      const type = attribute(tab, "val");
      if (type === "clear") stops.delete(at);
      else if (type !== "bar" && Number.isFinite(at)) stops.set(at, { at: at / 15, type: TYPES[type] ?? "left", leader: LEADERS[attribute(tab, "leader")] });
    }
    return [...stops.values()].sort((one, two) => one.at - two.at);
  }
}

/** Hands the stops to the paragraphs. They are measured from the margin, and setTabs() counts from the text. */
export function readyTabs(root, known) {
  const found = [...root.querySelectorAll('span[id^="officeview-tabs-"]')].map((place) => {
    const paragraph = place.closest("p");
    if (!paragraph) return { place };
    const { marginLeft, marginRight, textIndent, width } = getComputedStyle(paragraph);
    const [left, right, hanging] = [marginLeft, marginRight, textIndent].map((size) => Number.parseFloat(size) || 0);
    const room = left + Number.parseFloat(width) + right;
    const stops = (known.get(place.id) ?? []).map(({ edge, at = { center: room / 2, right: room }[edge] ?? 0, type = TYPES[edge] ?? "left", leader }) => ({ at: at - left, type, leader }));
    // Text after a number that hangs out starts where the other lines do.
    if (hanging < 0) stops.push({ at: 0, type: "left" });
    return { place, paragraph, left, stops: stops.sort((one, two) => one.at - two.at) };
  });
  for (const { place, paragraph, left, stops } of found) {
    place.remove();
    if (!paragraph) continue;
    paragraph.dataset.stops = JSON.stringify(stops);
    paragraph.dataset.indent = left;
    for (const span of paragraph.querySelectorAll("span:not([class]):not([id])")) {
      if (span.textContent !== WIDE || span.childElementCount) continue;
      span.className = "tab";
      span.textContent = "";
    }
  }
}
