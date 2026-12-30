// The usual shapes of Office by the names of DrawingML, for documents of Word.

const round = (value) => Math.round(value * 100) / 100;
const polygon = (points) => `M${points.map((point) => point.map(round).join(" ")).join("L")}Z`;
const star = (count, inner) => (w, h) => polygon(Array.from({ length: count * 2 }, (_, index) => {
  const reach = index % 2 ? inner : 1;
  const angle = (Math.PI * index) / count - Math.PI / 2;
  return [(w / 2) * (1 + reach * Math.cos(angle)), (h / 2) * (1 + reach * Math.sin(angle))];
}));
/** An arrow to the right with the width of its shaft and the length of its head. */
const arrow = (w, h, adjust) => {
  const shaft = (h * (1 - adjust("adj1", 0.5))) / 2;
  const neck = Math.max(0, w - Math.min(w, h) * adjust("adj2", 0.5));
  return [[0, shaft], [neck, shaft], [neck, 0], [w, h / 2], [neck, h], [neck, h - shaft], [0, h - shaft]];
};
const side = (w, h, adjust, usual) => Math.min(w, Math.min(w, h) * adjust("adj", usual));
const ellipse = (w, h) => `M0 ${round(h / 2)}A${round(w / 2)} ${round(h / 2)} 0 1 1 ${round(w)} ${round(h / 2)}A${round(w / 2)} ${round(h / 2)} 0 1 1 0 ${round(h / 2)}Z`;

const PRESETS = {
  ellipse,
  flowChartConnector: ellipse,
  line: (w, h) => `M0 0L${round(w)} ${round(h)}`,
  straightConnector1: (w, h) => `M0 0L${round(w)} ${round(h)}`,
  bentConnector3: (w, h, adjust) => `M0 0H${round(w * adjust("adj1", 0.5))}V${round(h)}H${round(w)}`,
  roundRect(w, h, adjust) {
    const r = round(Math.min(w, h) * Math.min(0.5, adjust("adj", 0.16667)));
    return `M${r} 0H${round(w - r)}A${r} ${r} 0 0 1 ${round(w)} ${r}V${round(h - r)}A${r} ${r} 0 0 1 ${round(w - r)} ${round(h)}H${r}A${r} ${r} 0 0 1 0 ${round(h - r)}V${r}A${r} ${r} 0 0 1 ${r} 0Z`;
  },
  triangle: (w, h, adjust) => polygon([[w * adjust("adj", 0.5), 0], [w, h], [0, h]]),
  rtTriangle: (w, h) => polygon([[0, 0], [w, h], [0, h]]),
  diamond: (w, h) => polygon([[w / 2, 0], [w, h / 2], [w / 2, h], [0, h / 2]]),
  flowChartDecision: (w, h) => polygon([[w / 2, 0], [w, h / 2], [w / 2, h], [0, h / 2]]),
  parallelogram: (w, h, adjust) => { const x = side(w, h, adjust, 0.25); return polygon([[x, 0], [w, 0], [w - x, h], [0, h]]); },
  trapezoid: (w, h, adjust) => { const x = side(w, h, adjust, 0.25); return polygon([[x, 0], [w - x, 0], [w, h], [0, h]]); },
  hexagon: (w, h, adjust) => { const x = side(w, h, adjust, 0.25); return polygon([[x, 0], [w - x, 0], [w, h / 2], [w - x, h], [x, h], [0, h / 2]]); },
  pentagon: (w, h) => polygon([[w / 2, 0], [w, h * 0.382], [w * 0.809, h], [w * 0.191, h], [0, h * 0.382]]),
  homePlate: (w, h, adjust) => { const x = side(w, h, adjust, 0.5); return polygon([[0, 0], [w - x, 0], [w, h / 2], [w - x, h], [0, h]]); },
  chevron: (w, h, adjust) => { const x = side(w, h, adjust, 0.5); return polygon([[0, 0], [w - x, 0], [w, h / 2], [w - x, h], [0, h], [x, h / 2]]); },
  plus: (w, h, adjust) => { const x = side(w, h, adjust, 0.25); return polygon([[x, 0], [w - x, 0], [w - x, x], [w, x], [w, h - x], [w - x, h - x], [w - x, h], [x, h], [x, h - x], [0, h - x], [0, x], [x, x]]); },
  rightArrow: (w, h, adjust) => polygon(arrow(w, h, adjust)),
  leftArrow: (w, h, adjust) => polygon(arrow(w, h, adjust).map(([x, y]) => [w - x, y])),
  downArrow: (w, h, adjust) => polygon(arrow(h, w, adjust).map(([x, y]) => [y, x])),
  upArrow: (w, h, adjust) => polygon(arrow(h, w, adjust).map(([x, y]) => [y, h - x])),
  star4: star(4, 0.38),
  star5: star(5, 0.382),
  star6: star(6, 0.577),
  star8: star(8, 0.75),
};
/** The part of a shape that holds text, where that is not all of it: left, top, right and bottom as shares. */
const TEXT = {
  ellipse: [0.146, 0.146, 0.854, 0.854], flowChartConnector: [0.146, 0.146, 0.854, 0.854], diamond: [0.25, 0.25, 0.75, 0.75], flowChartDecision: [0.25, 0.25, 0.75, 0.75],
  triangle: [0.25, 0.5, 0.75, 1], rtTriangle: [0.083, 0.583, 0.583, 0.917], hexagon: [0.12, 0.12, 0.88, 0.88], parallelogram: [0.15, 0.1, 0.85, 0.9], trapezoid: [0.15, 0.2, 0.85, 1],
  rightArrow: [0, 0.25, 0.9, 0.75], leftArrow: [0.1, 0.25, 1, 0.75], upArrow: [0.25, 0.1, 0.75, 1], downArrow: [0.25, 0, 0.75, 0.9], star4: [0.36, 0.36, 0.64, 0.64], star5: [0.31, 0.38, 0.69, 0.76], star6: [0.25, 0.25, 0.75, 0.75], star8: [0.2, 0.2, 0.8, 0.8],
};
const OPEN = new Set(["line", "straightConnector1", "bentConnector3"]);

/** The outline of a shape in pixels. Unknown ones are rectangles. `adjust(name, usual)` gives a setting as a share. */
export function presetOutline(name, w, h, adjust = (_, usual) => usual) {
  return { d: PRESETS[name]?.(w, h, adjust) ?? polygon([[0, 0], [w, 0], [w, h], [0, h]]), open: OPEN.has(name), text: TEXT[name] };
}
