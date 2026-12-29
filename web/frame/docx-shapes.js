// Shapes, text boxes, groups and drawing canvases of Word documents, which the
// renderer leaves out. Their outlines are drawn here. Their text and pictures
// are put into a table before the paragraph, so that the renderer draws them
// with their styles, and are moved into the shape afterwards.
import { VmlReader } from "./docx-vml.js";
import { at, Colors, flag, kid, kids, num, val } from "./drawing-ml.js";
import { bendText, bentWords, formPaths } from "./word-art.js";

const WORD = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const PLACE = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing";
const DRAWING = "http://schemas.openxmlformats.org/drawingml/2006/main";
const PICTURE = "http://schemas.openxmlformats.org/drawingml/2006/picture";
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const SVG = "http://www.w3.org/2000/svg";
const EMU = 9525;
const LINES = [0, 6350, 12700, 19050];
const elements = (node, name) => [...node.getElementsByTagNameNS("*", name)];
const px = (node, name) => (Number(node?.getAttribute(name)) || 0) / EMU;
const round = (value) => Math.round(value * 100) / 100;

export const hasShapes = (text) => /<(?:\w+:)?(?:wsp|wgp|wpc|lockedCanvas|pict|object)[\s>]/.test(text);

// Outlines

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

/** The outline of a shape with points of its own, or null when it depends on formulas. */
function customPath(shape, w, h) {
  let d = "";
  for (const path of kids(at(shape, "custGeom", "pathLst"), "path")) {
    const [across, down] = [Number(path.getAttribute("w")) || w * EMU, Number(path.getAttribute("h")) || h * EMU];
    const place = (node) => [(Number(node.getAttribute("x")) * w) / across, (Number(node.getAttribute("y")) * h) / down];
    let last = [0, 0];
    for (const step of path.children) {
      const points = kids(step, "pt").map(place);
      const letter = { moveTo: "M", lnTo: "L", cubicBezTo: "C", quadBezTo: "Q" }[step.localName];
      if (letter) d += letter + points.map((point) => point.map(round).join(" ")).join(" ");
      else if (step.localName === "close") d += "Z";
      else if (step.localName === "arcTo") {
        const [rx, ry] = [(Number(step.getAttribute("wR")) * w) / across, (Number(step.getAttribute("hR")) * h) / down];
        const [from, sweep] = ["stAng", "swAng"].map((name) => (Number(step.getAttribute(name)) / 60000) * (Math.PI / 180));
        // Two halves, since one arc cannot be a full circle.
        for (const part of [0.5, 1]) {
          const to = [last[0] + rx * (Math.cos(from + sweep * part) - Math.cos(from)), last[1] + ry * (Math.sin(from + sweep * part) - Math.sin(from))];
          d += `A${round(rx)} ${round(ry)} 0 0 ${sweep > 0 ? 1 : 0} ${to.map(round).join(" ")}`;
          if (part === 1) points.push(to);
        }
      }
      last = points.at(-1) ?? last;
    }
  }
  return !d || /NaN/.test(d) ? null : d;
}

/** Numbers that change a form of its own kind. */
const settingsOf = (form) => new Map(kids(kid(form, "avLst"), "gd").map((guide) => [guide.getAttribute("name"), Number(/^val (-?\d+)/.exec(guide.getAttribute("fmla") ?? "")?.[1])]));

function outlineOf(shape, w, h) {
  const preset = at(shape, "prstGeom")?.getAttribute("prst");
  const custom = customPath(shape, w, h);
  if (custom) return { d: custom };
  const settings = settingsOf(at(shape, "prstGeom"));
  const adjust = (name, usual) => (Number.isFinite(settings.get(name)) ? settings.get(name) / 100000 : usual);
  return { d: PRESETS[preset]?.(w, h, adjust) ?? polygon([[0, 0], [w, 0], [w, h], [0, h]]), open: OPEN.has(preset), text: TEXT[preset] };
}

// Reading

class ShapeReader extends Colors {
  /** `keep(nodes)` puts nodes of the file where the renderer sees them, and gives the name of their place. */
  constructor(theme, keep) {
    super(theme);
    this.keep = keep;
  }

  read(node, w, h) {
    if (["wsp", "sp", "cxnSp"].includes(node.localName)) return this.shape(node, w, h);
    if (node.localName === "pic") return { w, h, picture: this.picture(node, w, h), crop: ["t", "r", "b", "l"].map((name) => (Number(at(node, "blipFill", "srcRect")?.getAttribute(name)) || 0) / 100000) };
    const frame = at(node, "grpSpPr", "xfrm");
    const [start, size] = [kid(frame, "chOff"), kid(frame, "chExt")];
    const [across, down] = [px(size, "cx") || w, px(size, "cy") || h];
    const parts = [...node.children].filter((child) => ["wsp", "sp", "cxnSp", "pic", "wgp", "grpSp"].includes(child.localName)).map((child) => {
      const own = at(child, "spPr", "xfrm") ?? at(child, "grpSpPr", "xfrm");
      const [offset, extent] = [kid(own, "off"), kid(own, "ext")];
      const [cw, ch] = [(px(extent, "cx") * w) / across, (px(extent, "cy") * h) / down];
      return {
        ...this.read(child, cw, ch), ...turnOf(own),
        left: (px(offset, "x") - px(start, "x")) / across, top: (px(offset, "y") - px(start, "y")) / down, width: px(extent, "cx") / across, height: px(extent, "cy") / down,
      };
    });
    return { w, h, parts };
  }

  picture(node, w, h) {
    const file = node.ownerDocument;
    const make = (space, name, ...children) => {
      const made = file.createElementNS(space, name);
      made.append(...children);
      return made;
    };
    const extent = make(PLACE, "wp:extent");
    extent.setAttribute("cx", Math.round(w * EMU));
    extent.setAttribute("cy", Math.round(h * EMU));
    const data = make(DRAWING, "a:graphicData", node.cloneNode(true));
    return this.keep([make(WORD, "w:p", make(WORD, "w:r", make(WORD, "w:drawing", make(PLACE, "wp:inline", extent, make(DRAWING, "a:graphic", data)))))]);
  }

  shape(node, w, h) {
    const look = kid(node, "spPr");
    const style = kid(node, "style");
    const usual = (name) => {
      const index = Number(kid(style, name)?.getAttribute("idx"));
      return index ? [index, this.color(kid(style, name))] : [0, null];
    };
    const [lineAt, lineColor] = usual("lnRef");
    const [, fillColor] = usual("fillRef");
    const own = this.line(look);
    const line = own === null || (!own && !lineAt) ? null : { color: lineColor ?? "#000000", width: LINES[Math.min(3, lineAt || 1)] / EMU, ...Object.fromEntries(Object.entries(own ?? {}).filter(([, value]) => value !== undefined)) };
    const ends = ["headEnd", "tailEnd"].map((name) => !["none", undefined, null].includes(at(look, "ln", name)?.getAttribute("type")));
    const outline = outlineOf(look, w, h);
    const fill = this.fill(look);
    const body = at(node, "txSp", "txBody") ?? kid(node, "txBody");
    const content = body ? { children: this.paragraphs(body) } : at(node, "txbx", "txbxContent");
    const box = kid(body ?? node, "bodyPr");
    const form = kid(box, "prstTxWarp");
    const inset = (name, value) => (box?.hasAttribute(name) ? px(box, name) : value);
    return {
      w, h, line, ends, d: outline.d, fill: outline.open ? null : fill === undefined ? fillColor : fill, gradient: outline.open ? null : this.gradient(look),
      text: content?.children.length ? {
        box: this.keep([...content.children]), color: kid(style, "fontRef") && this.color(kid(style, "fontRef")),
        area: outline.text, inset: [inset("tIns", 4.8), inset("rIns", 9.6), inset("bIns", 4.8), inset("lIns", 9.6)],
        anchor: { ctr: "center", b: "flex-end" }[box?.getAttribute("anchor")] ?? "flex-start", vertical: box?.getAttribute("vert") ?? "horz",
        grows: Boolean(kid(box, "spAutoFit")), wide: box?.getAttribute("wrap") === "none", bend: form && formPaths(form.getAttribute("prst"), w, h, settingsOf(form)),
      } : null,
    };
  }

  /** Text of drawings that came from PowerPoint, written as Word does. */
  paragraphs(body) {
    const file = body.ownerDocument;
    const make = (name, settings, ...children) => {
      const made = file.createElementNS(WORD, `w:${name}`);
      for (const [key, value] of Object.entries(settings)) made.setAttributeNS(WORD, `w:${key}`, value);
      made.append(...children);
      return made;
    };
    if (!body.textContent.trim()) return [];
    return kids(body, "p").map((paragraph) => {
      const own = kid(paragraph, "pPr");
      const usual = at(body, "lstStyle", `lvl${(Number(own?.getAttribute("lvl")) || 0) + 1}pPr`);
      const align = own?.getAttribute("algn") ?? usual?.getAttribute("algn");
      const runs = [...paragraph.children].filter((child) => ["r", "fld", "br"].includes(child.localName)).map((run) => {
        if (run.localName === "br") return make("r", {}, make("br", {}));
        const looks = [kid(run, "rPr"), kid(own, "defRPr"), kid(usual, "defRPr")].filter(Boolean);
        const setting = (name) => looks.find((look) => look.hasAttribute(name))?.getAttribute(name);
        const color = looks.map((look) => this.fill(look)).find(Boolean);
        const font = looks.map((look) => kid(look, "latin")?.getAttribute("typeface")).find((name) => name && !name.startsWith("+"));
        const look = make("rPr", {});
        if (font) look.append(make("rFonts", { ascii: font, hAnsi: font, eastAsia: font, cs: font }));
        if (/^(1|true)$/.test(setting("b") ?? "")) look.append(make("b", {}));
        if (/^(1|true)$/.test(setting("i") ?? "")) look.append(make("i", {}));
        if (/^#[\da-f]{6}$/i.test(color ?? "")) look.append(make("color", { val: color.slice(1) }));
        look.append(make("sz", { val: Math.round((Number(setting("sz")) || 1800) / 50) }));
        const text = make("t", {}, kid(run, "t")?.textContent ?? "");
        text.setAttributeNS("http://www.w3.org/XML/1998/namespace", "xml:space", "preserve");
        return make("r", {}, look, text);
      });
      const format = make("pPr", {}, make("spacing", { before: 0, after: 0 }), make("jc", { val: { ctr: "center", r: "right", just: "both" }[align] ?? "left" }));
      return make("p", {}, format, ...runs);
    });
  }

  gradient(look) {
    const node = kid(look, "gradFill");
    const stops = kids(kid(node, "gsLst"), "gs").map((stop) => [Number(stop.getAttribute("pos")) / 1000, this.color(stop)]).sort((a, b) => a[0] - b[0]);
    return stops.length > 1 ? { stops, angle: Number(kid(node, "lin")?.getAttribute("ang")) / 60000 || 0 } : null;
  }
}

function turnOf(frame) {
  return { turn: Number(frame?.getAttribute("rot")) / 60000 || 0, flipX: /^(1|true)$/.test(frame?.getAttribute("flipH") ?? ""), flipY: /^(1|true)$/.test(frame?.getAttribute("flipV") ?? "") };
}

/** A paragraph with a picture, given by the name of its file in the part. */
function pictureOf(part, id, w, h) {
  const make = (space, name, ...children) => {
    const node = part.createElementNS(space, name);
    node.append(...children);
    return node;
  };
  const size = (node) => {
    node.setAttribute("cx", Math.round(w * EMU));
    node.setAttribute("cy", Math.round(h * EMU));
    return node;
  };
  const blip = make(DRAWING, "a:blip");
  blip.setAttributeNS(REL, "r:embed", id);
  const picture = make(PICTURE, "pic:pic", make(PICTURE, "pic:blipFill", blip), make(PICTURE, "pic:spPr", make(DRAWING, "a:xfrm", make(DRAWING, "a:off"), size(make(DRAWING, "a:ext")))));
  return make(WORD, "w:p", make(WORD, "w:r", make(WORD, "w:drawing", make(PLACE, "wp:inline", size(make(PLACE, "wp:extent")), make(DRAWING, "a:graphic", make(DRAWING, "a:graphicData", picture))))));
}

/** Where the document wants a drawing. */
function placeOf(holder) {
  const axis = (name) => {
    const node = kid(holder, name);
    const share = elements(node ?? holder, name === "positionH" ? "pctPosHOffset" : "pctPosVOffset")[0];
    return {
      from: node?.getAttribute("relativeFrom") ?? "column", align: kid(node, "align")?.textContent.trim(),
      offset: (Number(kid(node, "posOffset")?.textContent) || 0) / EMU, share: share && Number(share.textContent) / 100000,
    };
  };
  const size = (name, part) => {
    const node = kid(holder, name);
    const share = Number(kid(node, part)?.textContent) / 100000;
    return share > 0 ? { from: node.getAttribute("relativeFrom"), share } : undefined;
  };
  const wrap = [...holder.children].map((child) => /^wrap(.+)$/.exec(child.localName)?.[1]).find(Boolean) ?? "None";
  return {
    inline: holder.localName === "inline", x: axis("positionH"), y: axis("positionV"), wide: size("sizeRelH", "pctWidth"), high: size("sizeRelV", "pctHeight"),
    wrap, behind: /^(1|true)$/.test(holder.getAttribute("behindDoc") ?? ""), order: Number(holder.getAttribute("relativeHeight")) || 0, gaps: ["distT", "distR", "distB", "distL"].map((name) => px(holder, name)),
  };
}

/** Takes the shapes out of a part. `mark(kind, value)` makes a mark that the renderer keeps. */
export function takeShapes(part, theme, mark) {
  for (const choice of elements(part, "AlternateContent")) {
    const usual = kid(choice, "Choice");
    if (usual && ["wsp", "wgp", "wpc", "positionH", "positionV"].some((name) => elements(usual, name).length)) choice.replaceWith(...usual.childNodes);
  }
  const make = (name, ...children) => {
    const node = part.createElementNS(WORD, name);
    node.append(...children);
    return node;
  };
  /** Puts a shape in the place of a drawing. `read(keep)` reads it. */
  const take = (run, paragraph, read) => {
    const cells = [];
    const model = read((nodes) => {
      const own = mark("box", true);
      cells.push(make("w:tc", make("w:p", own), ...nodes));
      return own.getAttributeNS(WORD, "name");
    });
    if (!model) return;
    run.before(mark("shape", model));
    if (cells.length) paragraph.before(make("w:tbl", make("w:tr", ...cells)));
  };
  for (const drawing of elements(part, "drawing")) {
    const holder = kid(drawing, "anchor") ?? kid(drawing, "inline");
    const data = at(holder, "graphic", "graphicData");
    const root = [...data?.children ?? []].find((child) => ["wsp", "wgp", "wpc", "lockedCanvas"].includes(child.localName));
    const run = drawing.closest("r");
    const paragraph = drawing.closest("p");
    if (!root || !run || !paragraph) continue;
    const extent = kid(holder, "extent");
    const hidden = flag(holder, "docPr") && /^(1|true)$/.test(kid(holder, "docPr").getAttribute("hidden") ?? "");
    const words = kid(holder, "docPr")?.getAttribute("descr")?.trim() ?? "";
    if (!hidden) {
      take(run, paragraph, (keep) => ({
        ...new ShapeReader(theme, keep).read(root, px(extent, "cx"), px(extent, "cy")),
        ...turnOf(at(root, "spPr", "xfrm") ?? at(root, "grpSpPr", "xfrm")), place: placeOf(holder), words,
      }));
    }
    drawing.remove();
  }
  const old = new VmlReader(part);
  for (const holder of [...elements(part, "pict"), ...elements(part, "object")]) {
    const [run, paragraph] = [holder.closest("r"), holder.closest("p")];
    // Newer drawings bring one of these along for older versions of Word.
    if (!run || !paragraph || holder.closest("Fallback")) continue;
    for (const root of old.roots(holder)) take(run, paragraph, (keep) => old.with(keep, (id, w, h) => keep([pictureOf(part, id, w, h)])).root(root));
    holder.remove();
  }
}

// Drawing

let count = 0;

function make(name, attributes, ...children) {
  const node = document.createElementNS(SVG, name);
  for (const [key, value] of Object.entries(attributes)) if (value !== undefined && value !== null) node.setAttribute(key, value);
  node.append(...children);
  return node;
}

function drawOutline(model) {
  const { w, h, line, gradient } = model;
  // Lines are a box without a height or width, which would not be drawn.
  const svg = make("svg", { viewBox: `0 0 ${round(Math.max(w, 1))} ${round(Math.max(h, 1))}`, preserveAspectRatio: "none", "aria-hidden": "true" });
  count += 1;
  if (gradient) {
    const [x, y] = [Math.cos((gradient.angle * Math.PI) / 180) / 2, Math.sin((gradient.angle * Math.PI) / 180) / 2];
    svg.append(make("linearGradient", { id: `shape-fill-${count}`, x1: 0.5 - x, y1: 0.5 - y, x2: 0.5 + x, y2: 0.5 + y }, ...gradient.stops.map(([offset, color]) => make("stop", { offset: `${offset}%`, "stop-color": color }))));
  }
  if (line && model.ends.some(Boolean)) {
    svg.append(make("marker", { id: `shape-end-${count}`, viewBox: "0 0 6 6", refX: 5, refY: 3, markerWidth: 5, markerHeight: 5, orient: "auto-start-reverse" }, make("path", { d: "M0 0L6 3L0 6Z", fill: line.color })));
  }
  const end = `url(#shape-end-${count})`;
  svg.append(make(model.art ? "text" : "path", {
    ...(model.art ? wordsOf(model) : { d: model.d }), fill: gradient ? `url(#shape-fill-${count})` : model.fill ?? "none", stroke: line?.color ?? "none", "stroke-width": line && Math.max(0.5, line.width),
    "stroke-dasharray": line?.dash?.map((part) => part * line.width).join(" "), "vector-effect": "non-scaling-stroke",
    "marker-start": line && model.ends[0] ? end : null, "marker-end": line && model.ends[1] ? end : null,
  }));
  if (model.art) svg.lastChild.textContent = model.art.words;
  if (model.flipX || model.flipY) svg.style.transform = `scale(${model.flipX ? -1 : 1}, ${model.flipY ? -1 : 1})`;
  return svg;
}

/** Words stretched to the size of the shape, as watermarks are. */
function wordsOf({ w, h, art }) {
  // The height is that of the letters, not of the line.
  const deep = /[gjpqy,;]/.test(art.words) ? 0.93 : 0.72;
  return {
    x: 0, y: round((h * 0.72) / deep), textLength: round(w), lengthAdjust: "spacingAndGlyphs",
    "font-size": round(h / deep), "font-family": art.family, "font-weight": art.bold ? "bold" : null, "font-style": art.italic ? "italic" : null,
  };
}

/** `contentOf(name)` gives what the renderer made of the text or picture kept under a name. */
function drawShape(model, contentOf, isRoot = true) {
  const node = document.createElement("div");
  node.className = "shape";
  if (model.turn) node.style.transform = `rotate(${model.turn}deg)`;
  if (!isRoot) {
    const size = (share) => `${round(share * 100)}%`;
    Object.assign(node.style, { left: size(model.left), top: size(model.top), width: size(model.width), height: size(model.height) });
  }
  if (model.art?.paths) {
    const { w, h, art, line } = model;
    const text = document.createElement("div");
    text.className = "shape-text bent";
    text.textContent = art.words;
    node.append(bentWords({ ...art, lines: [art.words], w, h, fill: model.fill ? art.color : "none", stops: model.gradient && { list: model.gradient.stops, across: Math.abs(Math.cos((model.gradient.angle * Math.PI) / 180)) > 0.7 }, stroke: line?.color, strokeWidth: line?.width }), text);
  } else if (model.d || model.art) node.append(drawOutline(model));
  if (model.picture) {
    const image = contentOf(model.picture).map((child) => (child.matches?.("img") ? child : child.querySelector?.("img"))).find(Boolean);
    if (image) {
      image.removeAttribute("style");
      const [top, right, bottom, left] = model.crop.map((size) => Math.min(0.99, Math.max(0, size)));
      if (top || right || bottom || left) {
        const [across, down] = [Math.max(0.01, 1 - left - right), Math.max(0.01, 1 - top - bottom)];
        image.style.cssText = `width: ${round(100 / across)}%; height: ${round(100 / down)}%; left: ${round((-100 * left) / across)}%; top: ${round((-100 * top) / down)}%; inset-inline-end: auto; bottom: auto;`;
        node.style.overflow = "hidden";
      }
      if (model.flipX || model.flipY) image.style.transform = `scale(${model.flipX ? -1 : 1}, ${model.flipY ? -1 : 1})`;
      node.append(image);
    }
  }
  if (model.text) {
    const { area, inset, anchor, vertical, color, grows, wide } = model.text;
    const body = document.createElement("div");
    body.className = "shape-text";
    const inner = document.createElement("div");
    inner.append(...contentOf(model.text.box));
    body.append(inner);
    Object.assign(body.style, { padding: inset.map((size) => `${round(size)}px`).join(" "), justifyContent: anchor, color: color ?? "" });
    if (area) body.style.inset = [area[1], 1 - area[2], 1 - area[3], area[0]].map((share) => `${round(share * 100)}%`).join(" ");
    if (wide) inner.style.whiteSpace = "nowrap";
    if (/^(vert|eaVert|vert270)$/.test(vertical)) body.style.writingMode = "vertical-rl";
    if (vertical === "vert270") body.style.transform = "rotate(180deg)";
    if (model.text.bend) body.dataset.bend = JSON.stringify({ paths: model.text.bend, w: model.w, h: model.h });
    if (grows && isRoot) node.classList.add("grows");
    node.append(body);
  }
  for (const part of model.parts ?? []) node.append(drawShape(part, contentOf, false));
  return node;
}

/** The space a position is counted in: where it starts, and its size. */
function rangeOf(from, isAcross, paragraph) {
  const sheet = paragraph.closest("section.sheet") ?? paragraph.parentElement;
  const [box, own, style] = [sheet.getBoundingClientRect(), paragraph.getBoundingClientRect(), getComputedStyle(sheet)];
  const size = (name) => Number.parseFloat(style[name]) || 0;
  const [before, after] = isAcross ? [size("paddingLeft"), size("paddingRight")] : [size("paddingTop"), size("paddingBottom")];
  const all = isAcross ? box.width : Math.max(size("minHeight"), 1);
  if (from === "page") return [0, all];
  if (/^(left|top|inside)Margin$/.test(from)) return [0, before];
  if (/^(right|bottom|outside)Margin$/.test(from)) return [all - after, after];
  if (from === "margin") return [before, all - before - after];
  if (!isAcross) return [own.top - box.top, own.height];
  const area = (paragraph.closest("td, article, header, footer, .shape-text") ?? sheet).getBoundingClientRect();
  return [area.left - box.left, area.width];
}

function positionOf({ from, align, offset, share }, size, isAcross, paragraph) {
  const [start, room] = rangeOf(from, isAcross, paragraph);
  if (share !== undefined) return start + room * share;
  if (align === "center") return start + (room - size) / 2;
  if (/^(right|bottom|outside)$/.test(align ?? "")) return start + room - size;
  return start + (align ? 0 : offset);
}

/** Text does not have to make room for what is in the margin, or in a header or footer. */
function isAside(x, width, paragraph) {
  if (paragraph.closest("header, footer")) return true;
  const [start, room] = rangeOf("column", true, paragraph);
  const left = positionOf(x, width, true, paragraph) - start;
  return left + width <= 1 || left >= room - 1;
}

/** Puts the shapes in the place of their marks. Those that text flows around get their final place here. */
export function placeShapes(root, shapes) {
  const tables = new Set();
  // Shapes that lie over each other have an order in the file.
  const orders = [...new Set([...shapes.values()].map((model) => model.place?.order ?? 0))].sort((a, b) => a - b);
  const found = [...root.querySelectorAll('span[id^="officeview-shape-"]')].map((place) => {
    const paragraph = place.closest("p");
    const model = shapes.get(place.id);
    // Headers are drawn once for each page, each with the same names.
    const area = place.closest("header, footer, article, section, li") ?? root;
    const contentOf = (name) => {
      const own = area.querySelector(`span[id="${name}"]`);
      const cell = own?.closest("td");
      if (!cell) return [];
      tables.add(cell.closest("table"));
      own.closest("p").remove();
      return [...cell.childNodes];
    };
    return { place, paragraph, model, contentOf };
  });
  for (const { place, paragraph, model, contentOf } of found) {
    if (!paragraph || !model) {
      place.remove();
      continue;
    }
    const node = drawShape(model, contentOf);
    if (model.words) {
      node.setAttribute("role", "group");
      node.setAttribute("aria-label", model.words);
    }
    const { wide, high, wrap, inline, behind, gaps, x, y } = model.place;
    const width = wide ? rangeOf(wide.from, true, paragraph)[1] * wide.share : model.w;
    const height = high ? rangeOf(high.from, false, paragraph)[1] * high.share : model.h;
    node.style.width = `${round(width)}px`;
    node.style[node.classList.contains("grows") ? "minHeight" : "height"] = `${round(height)}px`;
    if (inline) node.classList.add("inline");
    else if (wrap === "None" || isAside(x, width, paragraph)) {
      node.classList.add(behind ? "behind" : "above");
      const level = orders.indexOf(model.place.order) + 1;
      node.style.zIndex = behind ? level - orders.length - 1 : level;
      node.dataset.place = JSON.stringify({ x, y, width, height });
    } else {
      const [start, room] = rangeOf("column", true, paragraph);
      const left = positionOf(x, width, true, paragraph) - start;
      const down = y.from === "paragraph" && !y.align ? Math.max(0, y.offset) : 0;
      const isLeft = left + width / 2 < room / 2 || width > room * 0.9;
      const block = wrap === "TopAndBottom";
      node.classList.add(block ? "block" : isLeft ? "left" : "right");
      const margins = [down, isLeft || block ? gaps[1] : Math.max(0, room - left - width), gaps[2], isLeft || block ? Math.max(0, left) : gaps[3]];
      node.style.margin = margins.map((size) => `${round(size)}px`).join(" ");
    }
    place.replaceWith(node);
  }
  for (const table of tables) table.remove();
}

/** Shapes in front of or behind the text have their place on the page, which is known only after it is split. */
export function settleShapes(root) {
  const places = [...root.querySelectorAll(".shape[data-place]")].map((node) => {
    const { x, y, width, height } = JSON.parse(node.dataset.place);
    const paragraph = node.closest("p") ?? node.parentElement;
    const sheet = (paragraph.closest("section.sheet") ?? root).getBoundingClientRect();
    const holder = node.offsetParent?.getBoundingClientRect() ?? sheet;
    return [node, positionOf(x, width, true, paragraph) + sheet.left - holder.left, positionOf(y, height, false, paragraph) + sheet.top - holder.top];
  });
  for (const [node, left, top] of places) {
    node.style.left = `${round(left)}px`;
    node.style.top = `${round(top)}px`;
    delete node.dataset.place;
  }
  for (const node of root.querySelectorAll("[data-bend]")) bendText(node, JSON.parse(node.dataset.bend));
}
