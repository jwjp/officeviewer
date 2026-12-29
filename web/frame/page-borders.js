// Borders around the pages of Word documents, which the renderer leaves out.
const LINES = { double: "double", dotted: "dotted", dashed: "dashed", dashSmallGap: "dashed", dotDash: "dashed", dotDotDash: "dashed", threeDEmboss: "ridge", threeDEngrave: "groove", inset: "inset", outset: "outset" };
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
    // Rows of small pictures have no size in eighths of a point, and are drawn as a plain line.
    edges[edge.localName] = { line: LINES[kind] ?? "solid", width: Math.min(6, Math.max(1, (size / 8) * POINT)), color: /^[\da-f]{6}$/i.test(color ?? "") ? `#${color}` : "#000", space: (Number(attribute(edge, "space")) || 0) * POINT };
  }
  return Object.keys(edges).length ? { edges, isFromPage: attribute(node, "offsetFrom") === "page", pages: attribute(node, "display") ?? "allPages" } : null;
}

export function drawBorders(sheet, { edges, isFromPage, pages }, isFirst) {
  if ((pages === "firstPage" && !isFirst) || (pages === "notFirstPage" && isFirst)) return;
  const frame = document.createElement("div");
  frame.className = "page-border";
  const margins = getComputedStyle(sheet);
  for (const name of EDGES) {
    const { line, width, color, space } = edges[name] ?? { line: "none", width: 0, color: "#000", space: 0 };
    const margin = Number.parseFloat(margins.getPropertyValue(`padding-${name}`)) || 0;
    frame.style.setProperty(name, `${Math.max(0, isFromPage ? space : margin - space - width)}px`);
    frame.style.setProperty(`border-${name}`, `${width}px ${line} ${color}`);
  }
  sheet.append(frame);
}
