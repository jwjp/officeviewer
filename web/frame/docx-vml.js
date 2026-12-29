// Drawings of Word 2007 and older (VML), read into the form that docx-shapes.js
// draws. They also hold watermarks and the pictures of embedded objects.
import { at, kid } from "./drawing-ml.js";
import { isStraight } from "./word-art.js";

const POINT = 4 / 3;
const UNITS = { pt: POINT, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, pc: 16, px: 1 };
const FD = 65536;
const DASHES = { shortdash: [3, 1], shortdot: [1, 1], shortdashdot: [3, 1, 1, 1], dash: [4, 3], longdash: [8, 3], dashdot: [4, 3, 1, 3], longdashdot: [8, 3, 1, 3], dot: [1, 3], "1 1": [1, 1] };
const SHAPES = ["shape", "rect", "roundrect", "oval", "line", "polyline", "group"];
const TRUE = /^(t|true|1)$/i;
const round = (value) => Math.round(value * 100) / 100;
const box = (w, h) => `M0 0H${round(w)}V${round(h)}H0Z`;

/** A length in pixels. Numbers without a unit are taken as they are, times `scale`. */
function length(text, scale = 1) {
  const [, amount, unit] = /^\s*(-?[\d.]+)\s*([a-z]*)/i.exec(text ?? "") ?? [];
  return amount === undefined ? undefined : Number(amount) * (unit ? UNITS[unit.toLowerCase()] ?? 1 : scale);
}
/** Shares are written as 0.5, 50% or 32768f. */
function share(text, usual) {
  const value = Number.parseFloat(text);
  return !Number.isFinite(value) ? usual : /f$/.test(text) ? value / FD : text.endsWith("%") ? value / 100 : value;
}
const pair = (text, usual) => {
  if (!text) return usual;
  const parts = text.split(",");
  return [0, 1].map((index) => Number.parseFloat(parts[index]) || 0);
};
const styleOf = (node) => new Map((node?.getAttribute("style") ?? "").split(";").map((entry) => entry.split(":").map((part) => part.trim())).filter((entry) => entry.length === 2));
/** Attributes of Office have a namespace of their own. */
const office = (node, name) => [...node.attributes].find((entry) => entry.localName === name && entry.prefix)?.value;

function color(text, base) {
  const [name, change] = [(text ?? "").replace(/\s*\[.*/, "").trim(), /^fill\s+(darken|lighten)\((\d+)\)/i.exec(text ?? "")];
  if (change && /^#[\da-f]{6}$/i.test(base ?? "")) {
    const amount = Number(change[2]) / 255;
    const parts = [1, 3, 5].map((from) => Number.parseInt(base.slice(from, from + 2), 16));
    return `#${parts.map((part) => Math.round(change[1].toLowerCase() === "darken" ? part * amount : 255 - (255 - part) * amount).toString(16).padStart(2, "0")).join("")}`;
  }
  if (/^(window|infobackground)$/i.test(name)) return "#ffffff";
  if (/^windowtext$/i.test(name)) return "#000000";
  return name && CSS.supports("color", name) ? name : undefined;
}
const seeThrough = (value, opacity) => (value && opacity < 1 ? `color-mix(in srgb, ${value} ${round(opacity * 100)}%, transparent)` : value);

// Outlines

/** The values of `@0`, `@1` … that a path refers to. */
function formulasOf(type, own, [across, down]) {
  const adjust = (own.getAttribute("adj") ?? "").split(",");
  const usual = (type?.getAttribute("adj") ?? "").split(",");
  const settings = Array.from({ length: Math.max(adjust.length, usual.length) }, (_, index) => Number.parseFloat(adjust[index]?.trim() || usual[index]) || 0);
  const values = [];
  const read = (part) => (part?.[0] === "@" ? values[Number(part.slice(1))] : part?.[0] === "#" ? settings[Number(part.slice(1))] : part === "width" ? across : part === "height" ? down : Number(part)) || 0;
  const angle = (value) => (value / FD) * (Math.PI / 180);
  const back = (value) => ((value * 180) / Math.PI) * FD;
  const work = {
    val: (a) => a, sum: (a, b, c) => a + b - c, prod: (a, b, c) => (a * b) / (c || 1), mid: (a, b) => (a + b) / 2, abs: Math.abs, min: Math.min, max: Math.max,
    if: (a, b, c) => (a > 0 ? b : c), sqrt: Math.sqrt, mod: Math.hypot, sin: (a, b) => a * Math.sin(angle(b)), cos: (a, b) => a * Math.cos(angle(b)), tan: (a, b) => a * Math.tan(angle(b)),
    atan2: (a, b) => back(Math.atan2(b, a)), sinatan2: (a, b, c) => a * Math.sin(Math.atan2(c, b)), cosatan2: (a, b, c) => a * Math.cos(Math.atan2(c, b)),
    sumangle: (a, b, c) => a + (b - c) * FD, ellipse: (a, b, c) => c * Math.sqrt(Math.max(0, 1 - (a / (b || 1)) ** 2)),
  };
  for (const node of (kid(own, "formulas") ?? kid(type, "formulas"))?.children ?? []) {
    const [name, ...parts] = (node.getAttribute("eqn") ?? "").trim().split(/\s+/);
    // `min` and `max` compare two values, the others have up to three.
    values.push(work[name]?.(...(name === "min" || name === "max" ? parts.slice(0, 2) : parts.concat("0", "0", "0").slice(0, 3)).map(read)) ?? 0);
  }
  return read;
}

/** Missing numbers between commas are zero: `m,l,21600` starts at 0 0. */
function numbers(text, read) {
  const found = [];
  let isOpen = true;
  for (const [part] of text.matchAll(/[@#]\d+|-?[\d.]+|,/g)) {
    if (part !== ",") found.push(read(part));
    else if (isOpen) found.push(0);
    isOpen = part === ",";
  }
  if (isOpen && found.length) found.push(0);
  return found;
}

function pathOf(text, read, [left, top], [across, down], w, h) {
  const [sx, sy] = [w / (across || 1), h / (down || 1)];
  const at = (x, y) => `${round((x - left) * sx)} ${round((y - top) * sy)}`;
  let d = "";
  let last = [0, 0];
  const arc = (l, t, r, b, from, sweep, joins) => {
    const [cx, cy, rx, ry] = [(l + r) / 2, (t + b) / 2, Math.abs(r - l) / 2, Math.abs(b - t) / 2];
    const point = (angle) => [cx + rx * Math.cos(angle), cy + ry * Math.sin(angle)];
    d += `${joins && d ? "L" : "M"}${at(...point(from))}`;
    // Two halves, since one arc cannot be a full circle.
    for (const part of [0.5, 1]) d += `A${round(rx * sx)} ${round(ry * sy)} 0 0 ${sweep > 0 ? 1 : 0} ${at(...point(from + sweep * part))}`;
    last = point(from + sweep);
  };
  for (const [, name, rest] of text.matchAll(/(nf|ns|ae|al|at|ar|wa|wr|qx|qy|qb|[a-z])([^a-z]*)/g)) {
    const values = numbers(rest, read);
    const isRelative = "trv".includes(name);
    if ("mlctrv".includes(name)) {
      const size = "cv".includes(name) ? 6 : 2;
      for (let index = 0; index + size <= values.length; index += size) {
        const points = [];
        for (let from = index; from < index + size; from += 2) points.push(isRelative ? [last[0] + values[from], last[1] + values[from + 1]] : [values[from], values[from + 1]]);
        const letter = size === 6 ? "C" : "mt".includes(name) && index === 0 ? "M" : "L";
        d += letter + points.map((point) => at(...point)).join(" ");
        last = points.at(-1);
      }
    } else if (name === "x") d += "Z";
    else if (name === "qx" || name === "qy") {
      for (let index = 0; index + 2 <= values.length; index += 2) {
        const [x, y] = [values[index], values[index + 1]];
        const turns = ((x - last[0]) * (y - last[1]) > 0) === ((name === "qx") === (index % 4 === 0));
        d += `A${round(Math.abs(x - last[0]) * sx)} ${round(Math.abs(y - last[1]) * sy)} 0 0 ${turns ? 1 : 0} ${at(x, y)}`;
        last = [x, y];
      }
    } else if (/^(at|ar|wa|wr)$/.test(name)) {
      for (let index = 0; index + 8 <= values.length; index += 8) {
        const [l, t, r, b, ...ends] = values.slice(index, index + 8);
        const angle = (x, y) => Math.atan2((y - (t + b) / 2) / (Math.abs(b - t) || 1), (x - (l + r) / 2) / (Math.abs(r - l) || 1));
        const [from, to] = [angle(ends[0], ends[1]), angle(ends[2], ends[3])];
        const isClockwise = name[0] === "w";
        let sweep = (isClockwise ? to - from : from - to) % (2 * Math.PI);
        if (sweep <= 0) sweep += 2 * Math.PI;
        arc(l, t, r, b, from, isClockwise ? sweep : -sweep, name[1] !== "r");
      }
    } else if (name === "al" || name === "ae") {
      for (let index = 0; index + 6 <= values.length; index += 6) {
        const [x, y, rx, ry, from, sweep] = values.slice(index, index + 6);
        const angle = (value) => (-value / FD) * (Math.PI / 180);
        arc(x - rx, y - ry, x + rx, y + ry, angle(from), angle(sweep), name === "ae");
      }
    }
  }
  return /NaN|Infinity/.test(d) ? "" : d;
}

function outlineOf(node, type, w, h) {
  const [rx, ry] = [w / 2, h / 2].map(round);
  switch (node.localName) {
    case "line": return `M0 0L${round(w)} ${round(h)}`;
    case "oval": return `M0 ${ry}A${rx} ${ry} 0 1 1 ${round(w)} ${ry}A${rx} ${ry} 0 1 1 0 ${ry}Z`;
    case "roundrect": {
      const r = round(Math.min(w, h) * Math.min(0.5, share(node.getAttribute("arcsize"), 0.2)));
      return `M${r} 0H${round(w - r)}A${r} ${r} 0 0 1 ${round(w)} ${r}V${round(h - r)}A${r} ${r} 0 0 1 ${round(w - r)} ${round(h)}H${r}A${r} ${r} 0 0 1 0 ${round(h - r)}V${r}A${r} ${r} 0 0 1 ${r} 0Z`;
    }
    case "shape": {
      const path = node.getAttribute("path") || type?.getAttribute("path");
      const size = pair(node.getAttribute("coordsize") ?? type?.getAttribute("coordsize"), [1000, 1000]);
      const start = pair(node.getAttribute("coordorigin") ?? type?.getAttribute("coordorigin"), [0, 0]);
      return path ? pathOf(path, formulasOf(type, node, size), start, size, w, h) : box(w, h);
    }
    default: return box(w, h);
  }
}

// Reading

/** Reads the drawings of one part. */
export class VmlReader {
  constructor(part) {
    this.types = new Map([...part.getElementsByTagNameNS("urn:schemas-microsoft-com:vml", "shapetype")].map((node) => [`#${node.getAttribute("id")}`, node]));
  }

  /** `keep` is that of the shapes, `picture(id, w, h)` keeps a picture by its relationship. */
  with(keep, picture) { return Object.assign(this, { keep, picture }); }

  roots(holder) { return [...holder.children].filter((node) => SHAPES.includes(node.localName)); }

  /** The place and size of a shape. Those in a group are counted in the units of the group. */
  frame(node, style, scale = 1) {
    const turn = style.get("rotation") ?? "";
    const flip = style.get("flip") ?? "";
    const look = { turn: (Number.parseFloat(turn) || 0) / (/fd?$/.test(turn) ? FD : 1), flipX: /x/.test(flip), flipY: /y/.test(flip) };
    if (node.localName === "line") {
      const [[x1, y1], [x2, y2]] = ["from", "to"].map((name) => (node.getAttribute(name) ?? "0,0").split(",").map((part) => length(part, scale) ?? 0));
      return { ...look, left: Math.min(x1, x2), top: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs((y2 ?? 0) - (y1 ?? 0)), flipX: look.flipX !== x2 < x1, flipY: look.flipY !== y2 < y1 };
    }
    const size = (name) => length(style.get(name), scale) ?? 0;
    return { ...look, left: size("margin-left") + size("left"), top: size("margin-top") + size("top"), w: size("width"), h: size("height") };
  }

  read(node, w, h) {
    if (node.localName === "group") {
      const [left, top] = pair(node.getAttribute("coordorigin"), [0, 0]);
      const [across, down] = pair(node.getAttribute("coordsize"), [1000, 1000]).map((size) => size || 1000);
      const parts = this.roots(node).map((child) => {
        const own = this.frame(child, styleOf(child));
        const [cw, ch] = [(own.w * w) / across, (own.h * h) / down];
        return { ...this.read(child, cw, ch), turn: own.turn, flipX: own.flipX, flipY: own.flipY, left: (own.left - left) / across, top: (own.top - top) / down, width: own.w / across, height: own.h / down };
      });
      return { w, h, parts };
    }
    const type = this.types.get(node.getAttribute("type"));
    const image = kid(node, "imagedata");
    const id = image && (office(image, "id") ?? office(image, "relid"));
    const setting = (name) => node.getAttribute(name) ?? type?.getAttribute(name);
    const isOn = (name, usual) => TRUE.test(setting(name) ?? usual);
    const model = { w, h, ends: [false, false], d: "", line: null, fill: null, text: null };
    const [fill, stroke] = [kid(node, "fill") ?? kid(type, "fill"), kid(node, "stroke") ?? kid(type, "stroke")];
    const base = color(fill?.getAttribute("color") ?? setting("fillcolor")) ?? "#ffffff";
    const opacity = Math.min(1, share(fill?.getAttribute("opacity") ?? setting("opacity"), 1));
    const isFilled = isOn("filled", "t") && TRUE.test(fill?.getAttribute("on") ?? "t") && node.localName !== "line";

    const words = kid(node, "textpath")?.getAttribute("string");
    if (words) {
      const font = styleOf(kid(node, "textpath"));
      const own = (name) => font.get(name)?.replace(/^["']|["']$/g, "");
      const [isBold, isItalic] = [own("font-weight") === "bold", own("font-style") === "italic"];
      // The outline of the type holds the lines between which the words are bent.
      const paths = type?.getAttribute("path") ? outlineOf(node, type, w, h).match(/M[^M]+/g) : null;
      model.art = {
        words, family: own("font-family")?.replace(/&quot;/g, ""), bold: isBold, italic: isItalic, weight: isBold ? "bold" : undefined, style: isItalic ? "italic" : undefined,
        paths: paths && !isStraight(paths, w, h) ? paths : null, color: base, opacity,
      };
    } else model.d = outlineOf(node, type, w, h);
    if (id) {
      model.picture = this.picture(id, w, h);
      model.crop = ["top", "right", "bottom", "left"].map((edge) => share(image.getAttribute(`crop${edge}`), 0));
    }
    if (isFilled && !id) {
      model.fill = seeThrough(base, opacity);
      model.gradient = this.gradient(fill, base);
    }
    if (isOn("stroked", id ? "f" : "t") && TRUE.test(stroke?.getAttribute("on") ?? "t")) {
      const weight = stroke?.getAttribute("weight") ?? setting("strokeweight");
      model.line = { color: color(stroke?.getAttribute("color") ?? setting("strokecolor")) ?? "#000000", width: length(weight, POINT) ?? 1, dash: DASHES[stroke?.getAttribute("dashstyle")?.toLowerCase()] };
      model.ends = ["startarrow", "endarrow"].map((name) => !["", "none"].includes(stroke?.getAttribute(name) ?? ""));
    }
    const holder = kid(node, "textbox");
    const content = at(holder, "txbxContent");
    if (content?.children.length) {
      const [style, own] = [styleOf(node), styleOf(holder)];
      const inset = (holder.getAttribute("inset") ?? "").split(",").map((size) => length(size, UNITS.pt));
      const [left, top, right, bottom] = [9.6, 4.8, 9.6, 4.8].map((usual, index) => inset[index] ?? usual);
      const anchor = style.get("v-text-anchor") ?? "";
      model.text = {
        box: this.keep([...content.children]), inset: [top, right, bottom, left], anchor: anchor.startsWith("middle") ? "center" : anchor.startsWith("bottom") ? "flex-end" : "flex-start",
        vertical: !/^vertical/.test(own.get("layout-flow") ?? "") ? "horz" : own.get("mso-layout-flow-alt") === "bottom-to-top" ? "vert270" : "vert",
        grows: TRUE.test(own.get("mso-fit-shape-to-text") ?? ""), wide: style.get("mso-wrap-style") === "none",
      };
    }
    return model;
  }

  gradient(fill, base) {
    if (!/^gradient/i.test(fill?.getAttribute("type") ?? "")) return null;
    const list = fill.getAttribute("colors")?.split(";").map((entry) => /^\s*(\S+)\s+(.+)$/.exec(entry)).filter(Boolean).map(([, at, name]) => [share(at, 0) * 100, color(name, base) ?? base]);
    let stops = list?.length > 1 ? list : [[0, base], [100, color(fill.getAttribute("color2"), base) ?? "#ffffff"]];
    const focus = share(fill.getAttribute("focus"), 0);
    // The focus is where the second colour is: at the end, at the start, or in between.
    const turned = (from) => from.map(([at, name]) => [100 - at, name]).reverse();
    if (Math.abs(focus) === 0.5) {
      const half = focus > 0 ? stops : turned(stops);
      stops = [...half.map(([at, name]) => [at / 2, name]), ...turned(half).map(([at, name]) => [50 + at / 2, name])];
    } else if (focus <= 0) stops = turned(stops);
    return { stops, angle: 90 + (Number.parseFloat(fill.getAttribute("angle")) || 0) };
  }

  /** A drawing with its place on the page, or null when it is hidden. */
  root(node) {
    const style = styleOf(node);
    if (style.get("visibility") === "hidden") return null;
    const { left, top, w, h, ...look } = this.frame(node, style);
    const wrap = kid(node, "wrap");
    const isRule = TRUE.test(office(node, "hr") ?? "");
    const axis = (name, offset, usual) => {
      const from = style.get(`mso-position-${name}-relative`) ?? wrap?.getAttribute(name === "horizontal" ? "anchorx" : "anchory") ?? "text";
      const align = style.get(`mso-position-${name}`);
      const percent = Number.parseFloat(style.get(name === "horizontal" ? "mso-left-percent" : "mso-top-percent"));
      return { from: { text: usual, char: usual, line: usual }[from] ?? from.replace(/-margin-area$/, "Margin"), align: align === "absolute" ? undefined : align, offset, share: percent > 0 ? percent / 1000 : undefined };
    };
    const size = (name) => {
      const percent = Number.parseFloat(style.get(`mso-${name}-percent`));
      return percent > 0 ? { from: (style.get(`mso-${name}-relative`) ?? "page").replace(/-margin-area$/, "Margin"), share: percent / 1000 } : undefined;
    };
    const kinds = { square: "Square", topandbottom: "TopAndBottom", tight: "Tight", through: "Through" };
    const gap = (name, usual) => length(style.get(`mso-wrap-distance-${name}`)) ?? usual;
    const model = this.read(node, w, h);
    if (isRule) Object.assign(model, { line: null });
    return {
      ...model, ...look, words: node.getAttribute("alt")?.trim() ?? "",
      place: {
        inline: isRule || (style.get("position") !== "absolute" && node.localName !== "line"), x: axis("horizontal", left, "column"), y: axis("vertical", top, "paragraph"),
        wide: isRule && !w ? { from: "column", share: 1 } : size("width"), high: size("height"),
        wrap: kinds[wrap?.getAttribute("type")?.toLowerCase()] ?? "None", behind: Number(style.get("z-index")) < 0, order: Number(style.get("z-index")) || 0, gaps: [gap("top", 0), gap("right", 12), gap("bottom", 0), gap("left", 12)],
      },
    };
  }
}
