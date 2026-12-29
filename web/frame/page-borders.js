// Borders around the pages of Word documents, which the renderer leaves out.
const LINES = { double: "double", dotted: "dotted", dashed: "dashed", dashSmallGap: "dashed", dotDash: "dashed", dotDotDash: "dashed", threeDEmboss: "ridge", threeDEngrave: "groove", inset: "inset", outset: "outset" };
const PLAIN = /^(single|thick|double|dotted|dashed|dot|triple|thin|wave|doubleWave|dashSmallGap|dashDotStroked|threeD|inset|outset)/;
// Word keeps the small pictures of its other borders to itself, so a sign of the same kind stands in for them.
const SIGNS = [
  [/star|snow|firework|sun|light/i, "M50 4L62 38L98 38L69 59L80 94L50 73L20 94L31 59L2 38L38 38Z"],
  [/heart/i, "M50 92C10 62 4 40 8 26C14 6 40 6 50 28C60 6 86 6 92 26C96 40 90 62 50 92Z"],
  [/flower|rose|poinsettia|daisies|pansy|petal|tulip|sunflower|holly/i, "M50 50C20 20 40 2 50 2C60 2 80 20 50 50C80 20 98 40 98 50C98 60 80 80 50 50C80 80 60 98 50 98C40 98 20 80 50 50C20 80 2 60 2 50C2 40 20 20 50 50Z"],
  [/tree|palm|pine|leaf|leaves|vine/i, "M50 4L84 46H66L92 80H57V97H43V80H8L34 46H16Z"],
  [/triangle|pyramid|cone|zigzag|sharksTeeth/i, "M50 8L95 92H5Z"],
  [/square|checked|block|box|quilt|brick/i, "M12 12H88V88H12Z"],
  [/apple|cake|muffin|balloon|circle|oval|ring|globe|clock|dot|moon|candy|earth|button/i, "M50 8A42 42 0 1 1 49.9 8Z"],
];
const DIAMOND = "M50 4L96 50L50 96L4 50Z";
const signs = new Map();
const EDGES = ["top", "right", "bottom", "left"];
const POINT = 4 / 3;
const attribute = (node, name) => [...(node?.attributes ?? [])].find((entry) => entry.localName === name)?.value;

/** The borders of a section, or null when it has none. */
export function readBorders(section) {
  const node = [...section.children].find((child) => child.localName === "pgBorders");
  const edges = {};
  for (const edge of node?.children ?? []) {
    const kind = attribute(edge, "val");
    if (!EDGES.includes(edge.localName) || !kind || /^(none|nil)$/.test(kind)) continue;
    const size = Number(attribute(edge, "sz")) || 4;
    const color = attribute(edge, "color");
    if (!PLAIN.test(kind)) {
      // Their size is in points.
      const width = Math.min(31, Math.max(4, size)) * POINT;
      edges[edge.localName] = { sign: SIGNS.find(([names]) => names.test(kind))?.[1] ?? DIAMOND, width, color: /^[\da-f]{6}$/i.test(color ?? "") ? `#${color}` : "#000", space: (Number(attribute(edge, "space")) || 0) * POINT };
      continue;
    }
    edges[edge.localName] = { line: LINES[kind] ?? "solid", width: Math.min(6, Math.max(1, (size / 8) * POINT)), color: /^[\da-f]{6}$/i.test(color ?? "") ? `#${color}` : "#000", space: (Number(attribute(edge, "space")) || 0) * POINT };
  }
  return Object.keys(edges).length ? { edges, isFromPage: attribute(node, "offsetFrom") === "page", pages: attribute(node, "display") ?? "allPages" } : null;
}

/** A row of signs along one side. */
function rowOf(name, { sign, width, color }) {
  const key = `${sign} ${color}`;
  if (!signs.has(key)) signs.set(key, URL.createObjectURL(new Blob([`<svg xmlns="http://www.w3.org/2000/svg" viewBox="-6 -6 112 112" width="112" height="112"><path d="${sign}" fill="${color}"/></svg>`], { type: "image/svg+xml" })));
  const row = document.createElement("div");
  const isAcross = name === "top" || name === "bottom";
  row.style.cssText = `position: absolute; ${isAcross ? "left: 0; right: 0" : "top: 0; bottom: 0"}; ${name}: 0; ${isAcross ? "height" : "width"}: ${width}px; background: url("${signs.get(key)}") 0 0 / ${width}px ${width}px ${isAcross ? "round no-repeat" : "no-repeat round"}`;
  return row;
}

export function drawBorders(sheet, { edges, isFromPage, pages }, isFirst) {
  if ((pages === "firstPage" && !isFirst) || (pages === "notFirstPage" && isFirst)) return;
  const frame = document.createElement("div");
  frame.className = "page-border";
  const margins = getComputedStyle(sheet);
  for (const name of EDGES) {
    const { line = "none", sign, width, color, space } = edges[name] ?? { width: 0, color: "#000", space: 0 };
    const margin = Number.parseFloat(margins.getPropertyValue(`padding-${name}`)) || 0;
    frame.style.setProperty(name, `${Math.max(0, isFromPage ? space : margin - space - width)}px`);
    if (sign) frame.append(rowOf(name, edges[name]));
    else frame.style.setProperty(`border-${name}`, `${width}px ${line} ${color}`);
  }
  sheet.append(frame);
}
