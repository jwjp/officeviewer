// Draws what rtf-reader.js found as sheets of HTML.
import { FlowView, settle } from "./flow-view.js";
import { mathToMarkup } from "./math.js";
import { bitmapFile, metafileUrl } from "./metafile.js";
import { formatNumber } from "./numbering.js";
import { splitLongPages } from "./paginate.js";
import { readRtf } from "./rtf-reader.js";
import { runFrame } from "./runtime.js";
import { presetOutline } from "./shape-presets.js";
import { setTabs } from "./tabs.js";
import { bentWords } from "./word-art.js";

// The part of a line's height that fonts add on their own, on average.
const LINE = 1.17;
const px = (twips) => twips / 15;
const make = (name, className) => {
  const element = document.createElement(name);
  if (className) element.className = className;
  return element;
};
// Symbol fonts put common bullets at private code points.
const BULLETS = { "\uf0b7": "•", "\uf0a7": "▪", "\uf0d8": "➢", "\uf0fc": "✓", "\uf0a8": "□", "\uf076": "❖", "\uf06e": "■", "\uf06c": "●", "\uf0e0": "→" };
const readable = (text) => text.replace(/[\uf000-\uf0ff]/g, (sign) => BULLETS[sign] ?? sign).replace(/[\0-\x08\x0b-\x1f]/g, "");
// Numbering kinds of Word, as the examples formatNumber() knows.
const NUMBERS = { 0: "1", 1: "I", 2: "i", 3: "A", 4: "a", 10: "一", 11: "一", 18: "①", 22: "01", 24: "가", 25: "ㄱ", 33: "一", 34: "一", 35: "一", 36: "一", 37: "一", 38: "一", 39: "一" };
const TYPES = { png: "image/png", jpeg: "image/jpeg" };

// Shapes by their numbers in old files. Rectangles and ellipses are drawn as boxes.
const NAMES = {
  4: "diamond", 5: "triangle", 6: "rtTriangle", 7: "parallelogram", 9: "hexagon", 11: "plus", 12: "star5", 13: "rightArrow", 15: "homePlate", 32: "straightConnector1", 34: "bentConnector3",
  55: "chevron", 56: "pentagon", 58: "star8", 66: "leftArrow", 67: "downArrow", 68: "upArrow", 109: "rect", 110: "flowChartDecision", 120: "flowChartConnector", 187: "star4",
};

/** An outline with points of its own. Segments say how many points to use, and how. */
function freeform(props, w, h) {
  const list = (text) => (text ?? "").split(";").slice(2);
  const points = list(props.pVerticies).map((point) => (/\((-?\d+),(-?\d+)\)/.exec(point) ?? []).slice(1).map(Number)).filter((point) => point.length === 2);
  const [left, top] = [Number(props.geoLeft ?? 0), Number(props.geoTop ?? 0)];
  const [across, down] = [Number(props.geoRight ?? 21600) - left || 1, Number(props.geoBottom ?? 21600) - top || 1];
  const at = ([x, y]) => `${(((x - left) * w) / across).toFixed(2)} ${(((y - top) * h) / down).toFixed(2)}`;
  if (points.length < 2) return null;
  const segments = list(props.pSegmentInfo).map(Number);
  if (!segments.length) return { d: `M${points.map(at).join("L")}`, open: true };
  let d = "";
  for (const segment of segments) {
    const [kind, count] = [segment >> 13, segment & 0x1fff];
    if (kind === 0) for (let left = count || 1; left > 0 && points.length; left -= 1) d += `L${at(points.shift())}`;
    else if (kind === 1) for (let left = count || 1; left > 0 && points.length > 2; left -= 1) d += `C${points.splice(0, 3).map(at).join(" ")}`;
    else if (kind === 2 && points.length) d += `M${at(points.shift())}`;
    else if (kind === 3) d += "Z";
    else if (kind === 4) break;
  }
  return /^M/.test(d) ? { d, open: !d.includes("Z") && props.fFilled !== "1" } : null;
}

function drawOutline(d, { width, height, fill = "none", opacity = 1, stroke = "none", wide }) {
  const make = (name, settings) => {
    const node = document.createElementNS("http://www.w3.org/2000/svg", name);
    for (const [key, value] of Object.entries(settings)) node.setAttribute(key, value);
    return node;
  };
  const svg = make("svg", { width: Math.max(1, width), height: Math.max(1, height), "aria-hidden": "true" });
  svg.style.cssText = "position: absolute; left: 0; top: 0; overflow: visible";
  svg.append(make("path", { d, fill, "fill-opacity": opacity, stroke, "stroke-width": Math.max(1, wide) }));
  return svg;
}

class Drawer {
  constructor(source) {
    this.source = source;
    this.styles = new Map();
    this.counters = new Map();
    this.notes = [];
    this.comments = [];
    this.ids = 0;
  }

  color(index) {
    const color = index ? this.source.colors[index] : null;
    return color ? `rgb(${color.red}, ${color.green}, ${color.blue})` : null;
  }

  /** Shading mixes two colours, in hundredths of a percent. */
  shade({ back, fore, shading }) {
    const base = this.color(back);
    if (!shading) return base;
    return `color-mix(in srgb, ${this.color(fore) ?? "#000"} ${Math.min(100, shading / 100)}%, ${base ?? "#fff"})`;
  }

  line(border) {
    if (!border?.style || border.style === "none") return "none";
    return `${Math.max(1, px(border.width ?? 15))}px ${border.style} ${this.color(border.color) ?? "#000"}`;
  }

  // Text

  /** The look of a run as CSS text. Runs share their settings, so it is kept. */
  look(char) {
    if (!this.styles.has(char)) this.styles.set(char, this.lookOf(char));
    return this.styles.get(char);
  }

  lookOf(char) {
    const span = make("span");
    const { style } = span;
    const fonts = [char.font ?? this.source.defaultFont, char.eastFont].map((id) => this.source.fonts.get(id)).filter(Boolean);
    const names = fonts.map((font) => JSON.stringify(font.name.replace(/;.*$/s, "").replace(/^@/, "").trim())).filter((name) => name !== '""');
    if (names.length) style.fontFamily = [...new Set(names), fonts[0].kind ?? "serif"].join(", ");
    style.fontSize = `${(char.size ?? 24) / 2}pt`;
    if (char.bold) style.fontWeight = "bold";
    if (char.italic) style.fontStyle = "italic";
    if (char.caps) style.textTransform = "uppercase";
    if (char.smallCaps) style.fontVariant = "small-caps";
    if (char.spacing) style.letterSpacing = `${px(char.spacing)}px`;
    if (char.shadow) style.textShadow = "1px 1px 2px #888";
    if (char.outline) style.webkitTextStroke = "0.5px";
    const color = this.color(char.color);
    if (color) style.color = color;
    const back = this.color(char.back);
    if (back) style.backgroundColor = back;
    const lines = [char.underline && "underline", char.strike && "line-through"].filter(Boolean);
    if (lines.length) style.textDecorationLine = lines.join(" ");
    if (char.underline) style.textDecorationStyle = char.underline;
    if (char.underlineColor) style.textDecorationColor = this.color(char.underlineColor) ?? "";
    if (char.shift) {
      style.verticalAlign = char.shift;
      style.fontSize = `${((char.size ?? 24) / 2) * 0.65}pt`;
      style.lineHeight = "0";
    } else if (char.raise) {
      style.verticalAlign = `${char.raise / 2}pt`;
      style.lineHeight = "0";
    }
    return style.cssText;
  }

  run(run, paragraph) {
    if (run.anchor !== undefined) {
      const mark = make("span");
      mark.id = run.anchor;
      return mark;
    }
    if (run.comment) return this.comment(run.comment);
    if (run.math) return this.math(run);
    if (run.shape) return this.shape(run.shape);
    if (run.picture) return this.picture(run.picture);
    if (run.note) return this.note(run);
    const span = make("span");
    span.style.cssText = this.look(run.char);
    if (run.line) span.append(make("br"));
    else if (run.tab) span.append(make("span", "tab"));
    else if (run.field) {
      span.classList.add(run.field === "page" ? "page-number" : "page-count");
      span.textContent = "1";
    } else {
      // Paragraphs of Word sometimes hold their list label as text already.
      span.textContent = readable(run.text);
      if (!span.textContent) return null;
    }
    paragraph.dataset.text = "";
    return span;
  }

  math({ math, own }) {
    const chars = [];
    const visit = (node) => {
      if (node.char) {
        chars.push(node.char);
        const color = this.color(node.char.color);
        node.look = color ? `color: ${color}` : "";
      }
      node.children.forEach(visit);
    };
    visit(math);
    const holder = document.createElement("template");
    const align = own?.children[0]?.children.find((entry) => entry.name === "jc")?.text.trim();
    holder.innerHTML = mathToMarkup(math, { block: own ? align || "center" : null, size: `${(chars.find((char) => char.size)?.size ?? 24) / 2}pt` });
    return holder.content.firstElementChild;
  }

  comment({ author = "", date = 0, blocks }) {
    const mark = make("span");
    mark.id = `officeview-comment-${this.comments.length}`;
    const text = blocks.flatMap(({ runs }) => (runs ? [runs.map((run) => (run.tab ? "\t" : run.line ? "\n" : readable(run.text ?? ""))).join("")] : [])).join("\n").trim();
    // Minutes, hours, day, month and years since 1900 in the bits of one number.
    const part = (from, size) => String((date >> from) & ((1 << size) - 1)).padStart(2, "0");
    const written = date ? `${1900 + Number(part(20, 9))}-${part(16, 4)}-${part(11, 5)}T${part(6, 5)}:${part(0, 6)}` : "";
    if (text) this.comments.push({ text, author, date: written, page: { anchor: mark.id } });
    return mark;
  }

  note({ note, char }) {
    const id = `officeview-note-${this.notes.length}`;
    this.notes.push({ id, blocks: note });
    const link = make("a", "note-mark");
    link.href = `#${id}`;
    link.id = `${id}-back`;
    link.dataset.note = id;
    link.style.color = this.color(char.color) ?? "#000";
    link.textContent = String(this.notes.length);
    return link;
  }

  paragraph({ props, end, runs }, labelled) {
    const element = make("p");
    const { style } = element;
    const first = (props.first ?? 0);
    const left = props.left ?? 0;
    if (left) style.marginLeft = `${px(left)}px`;
    if (props.right) style.marginRight = `${px(props.right)}px`;
    if (first) style.textIndent = `${px(first)}px`;
    if (props.before) style.marginTop = `${px(props.before)}px`;
    if (props.after) style.marginBottom = `${px(props.after)}px`;
    if (props.align) style.textAlign = props.align;
    if (props.rtl) {
      style.direction = "rtl";
      // The sides follow the direction of the text.
      style.marginRight = `${px(left)}px`;
      style.marginLeft = `${px(props.right ?? 0)}px`;
      style.textAlign = { left: "right", right: "left" }[props.align] ?? props.align ?? "";
    }
    const back = this.shade(props);
    if (back) style.backgroundColor = back;
    for (const [side, border] of Object.entries(props.borders ?? {})) {
      style.setProperty(`border-${side}`, this.line(border));
      if (border.space) style.setProperty(`padding-${side}`, `${px(border.space)}px`);
    }

    const list = labelled ? null : this.label(props);
    const all = list ? [{ text: list, char: runs.find((run) => run.text)?.char ?? end }, { tab: true, char: end }, ...runs] : runs;
    let size = 0;
    let link = null;
    for (const run of all) {
      const node = this.run(run, element);
      if (!node) continue;
      if (run.text || run.field || run.tab) size = Math.max(size, run.char.size ?? 24);
      if (!run.link) {
        element.append(node);
        continue;
      }
      if (link?.dataset.href !== run.link) {
        link = make("a");
        link.dataset.href = run.link;
        link.setAttribute("href", run.link);
        element.append(link);
      }
      link.append(node);
    }
    // A line is as tall as the text in it.
    style.fontSize = `${(size || (end.size ?? 24)) / 2}pt`;
    if (!size) style.fontFamily = "";
    const { line = 0 } = props;
    if (line && props.lineMultiple) style.lineHeight = String((Math.abs(line) / 240) * LINE);
    else if (line < 0) style.lineHeight = `${px(-line)}px`;
    else if (line > ((size || (end.size ?? 24)) * 10) * LINE) style.lineHeight = `${px(line)}px`;
    if (!element.textContent && !element.querySelector("img, .tab, .missing, br, .shape, math")) element.append(make("br"));

    const stops = [...(props.tabs ?? [])].map((tab) => ({ at: px(tab.at - left), type: tab.type, leader: tab.leader ?? "" }));
    // A hanging first line has a stop where the other lines start.
    if (first < 0) stops.push({ at: 0, type: "left", leader: "" });
    if (stops.length) element.dataset.stops = JSON.stringify(stops.sort((a, b) => a.at - b.at));

    const named = this.source.styles.get(props.style);
    const level = props.outline ?? named?.outline ?? (/^(?:heading|제목|標題|見出し) ?([1-9])$/i.exec(named?.name ?? "")?.[1] ?? 0) - 1;
    if (level >= 0 && level < 9 && !props.table) element.dataset.level = level;
    if (props.keep) element.dataset.keep = "";
    return element;
  }

  /** Most files carry the label as text. This is for those that do not. */
  label(props) {
    if (!props.list) return null;
    const source = this.source.lists.get(this.source.overrides.get(props.list)?.list);
    const index = props.level ?? 0;
    const level = source?.levels[index];
    if (!level) return null;
    if (!this.counters.has(source)) this.counters.set(source, []);
    const counters = this.counters.get(source);
    counters[index] = (counters[index] ?? level.start - 1) + 1;
    counters.length = index + 1;
    if (level.format === 255) return null;
    // The first character is the length; small numbers stand for levels.
    const text = level.text.slice(1).replace(/;$/, "");
    if (level.format === 23) return readable(text) || "•";
    return text.replace(/[\0-\x08]/g, (sign) => {
      const at = sign.charCodeAt(0);
      return formatNumber(counters[at] ?? source.levels[at]?.start ?? 1, NUMBERS[source.levels[at]?.format] ?? "1");
    });
  }

  blocks(list, target, labelled) {
    for (const block of list) {
      const place = block.props?.frame;
      if (place?.width && place.top !== undefined && place.down && place.down !== "text" && !block.props.table) this.framed(block, place, target, labelled);
      else if (block.rows) target.append(this.table(block, labelled));
      else if (block.runs) this.add(this.paragraph(block, labelled), block.props, target);
    }
  }

  /** A paragraph with a place of its own. Neighbours in the same place share a box. */
  framed(block, place, target, labelled) {
    const key = JSON.stringify(place);
    let box = target.lastElementChild?.querySelector(":scope > .shape");
    if (box?.dataset.place !== key) {
      const holder = make("p", "holder");
      box = make("span", "shape");
      Object.assign(box.dataset, { place: key, across: place.across ?? "margin", down: place.down });
      box.style.cssText = `position: absolute; left: ${px(place.left ?? 0)}px; top: ${px(place.top)}px; width: ${px(place.width)}px`;
      if (place.height) box.style.minHeight = `${px(Math.abs(place.height))}px`;
      if (place.height < 0) box.style.maxHeight = `${px(-place.height)}px`;
      holder.append(box);
      target.append(holder);
    }
    this.add(this.paragraph(block, labelled), block.props, box);
  }

  add(element, props, target) {
    const previous = target.lastElementChild;
    const before = previous && this.previous?.element === previous ? this.previous.props : null;
    if (before && props.contextual && before.style === props.style) {
      element.style.marginTop = "0";
      previous.style.marginBottom = "0";
    }
    // Neighbours with the same frame share one.
    if (before?.borders && JSON.stringify([before.borders, before.left, before.right]) === JSON.stringify([props.borders, props.left, props.right])) {
      previous.style.borderBottom = "none";
      previous.style.paddingBottom = `${Number.parseFloat(previous.style.marginBottom) || 0}px`;
      previous.style.marginBottom = "0";
      element.style.borderTop = "none";
    }
    this.previous = { element, props };
    target.append(element);
  }

  // Tables

  table({ rows }, labelled) {
    const edges = new Set();
    for (const row of rows) {
      let at = row.left ?? 0;
      edges.add(at);
      for (const cell of row.cells) {
        // Rows can have more cells than the file gives positions for.
        cell.left = at;
        at = Math.max(cell.right ?? at + 1440, at + 1);
        cell.right = at;
        edges.add(at);
      }
    }
    // Edges a hair apart are meant to be the same.
    const lines = [];
    for (const edge of [...edges].sort((a, b) => a - b)) if (!lines.length || edge - lines.at(-1) > 15) lines.push(edge);
    const indexOf = (edge) => {
      const at = lines.findIndex((line) => line >= edge - 15);
      return at < 0 ? lines.length - 1 : at;
    };

    const table = make("table");
    const columns = make("colgroup");
    lines.slice(1).forEach((line, index) => {
      const column = make("col");
      column.style.width = `${px(line - lines[index])}px`;
      columns.append(column);
    });
    table.append(columns);
    table.style.width = `${px(lines.at(-1) - lines[0])}px`;
    const { align } = rows[0];
    if (align) table.style.marginLeft = "auto";
    else table.style.marginLeft = `${px(lines[0])}px`;
    if (align === "center") table.style.marginRight = "auto";

    const body = make("tbody");
    const open = new Map();
    rows.forEach((row, rowIndex) => {
      const line = make("tr");
      if (row.heading) line.dataset.heading = "";
      if (row.whole) line.dataset.whole = "";
      if (row.height) line.style.height = `${px(Math.abs(row.height))}px`;
      const start = indexOf(row.cells[0].left);
      if (start > 0) line.append(this.gap(start));
      let last = null;
      for (const cell of row.cells) {
        const [from, to] = [indexOf(cell.left), Math.max(indexOf(cell.right), indexOf(cell.left) + 1)];
        if (cell.across === "more" && last) {
          last.colSpan += to - from;
          continue;
        }
        const above = open.get(from);
        if (cell.down === "more" && above?.until === rowIndex) {
          above.element.rowSpan += 1;
          above.until += 1;
          last = above.element;
          continue;
        }
        const element = this.cell(row, cell, { first: rowIndex === 0, last: rowIndex === rows.length - 1, labelled });
        element.colSpan = to - from;
        if (cell.down === "first") open.set(from, { element, until: rowIndex + 1 });
        last = element;
        line.append(element);
      }
      body.append(line);
    });
    table.append(body);
    return table;
  }

  gap(span) {
    const cell = make("td");
    cell.colSpan = span;
    return cell;
  }

  cell(row, cell, { first, last, labelled }) {
    const element = make("td");
    const { style } = element;
    const index = row.cells.indexOf(cell);
    for (const side of ["top", "right", "bottom", "left"]) {
      const edge = { top: first, bottom: last, left: index === 0, right: index === row.cells.length - 1 }[side];
      const shared = side === "top" || side === "bottom" ? row.borders?.inside : row.borders?.between;
      style.setProperty(`border-${side}`, this.line(cell.borders?.[side] ?? (edge ? row.borders?.[side] : shared)));
      const usual = side === "left" || side === "right" ? row.gap ?? 0 : 0;
      style.setProperty(`padding-${side}`, `${px(cell.padding?.[side] ?? row.padding?.[side] ?? usual)}px`);
    }
    if (cell.vertical) style.verticalAlign = cell.vertical;
    const back = this.shade(cell);
    if (back) style.backgroundColor = back;
    this.blocks(cell.blocks, element, labelled);
    return element;
  }

  // Pictures and shapes

  imageOf(picture) {
    const { kind, binary } = picture;
    if (TYPES[kind]) return URL.createObjectURL(new Blob([binary], { type: TYPES[kind] }));
    if (kind === "wmf" || kind === "emf") return metafileUrl(binary);
    const file = kind === "dib" ? bitmapFile(binary) : null;
    return file && URL.createObjectURL(new Blob([file], { type: "image/bmp" }));
  }

  picture(picture, size) {
    const box = make("span", "picture");
    const { crop } = picture;
    const [across, down] = [picture.goalWidth || (picture.width ?? 100) * 15, picture.goalHeight || (picture.height ?? 100) * 15];
    const [scaleX, scaleY] = [(picture.scaleX || 100) / 100, (picture.scaleY || 100) / 100];
    const width = size?.width ?? px(across - (crop.left ?? 0) - (crop.right ?? 0)) * scaleX;
    const height = size?.height ?? px(down - (crop.top ?? 0) - (crop.bottom ?? 0)) * scaleY;
    box.style.width = `${width}px`;
    box.style.height = `${height}px`;
    const url = this.imageOf(picture);
    const missing = () => {
      box.classList.add("missing");
      box.textContent = "×";
    };
    if (!url) {
      missing();
      return box;
    }
    const image = make("img");
    image.src = url;
    image.addEventListener("error", missing);
    if (size) image.style.cssText = "width: 100%; height: 100%";
    else image.style.cssText = `width: ${px(across) * scaleX}px; height: ${px(down) * scaleY}px; margin: ${-px(crop.top ?? 0) * scaleY}px 0 0 ${-px(crop.left ?? 0) * scaleX}px`;
    box.append(image);
    return box;
  }

  /** Text boxes, pictures and plain rectangles that float over the page. */
  shape(shape) {
    const { place } = shape;
    const width = px((place.right ?? 0) - (place.left ?? 0));
    const height = px((place.bottom ?? 0) - (place.top ?? 0));
    const element = this.shapeBox(shape, width, height);
    if (!element) return null;
    const { style } = element;
    // Text on both sides or none: over the page. Otherwise text makes room.
    const over = place.wrap === 3 || place.wrap === undefined || place.across === "page" || place.down === "page";
    if (over) {
      style.position = "absolute";
      element.dataset.across = place.across ?? "margin";
      element.dataset.down = place.down ?? "text";
      style.left = `${px(place.left ?? 0)}px`;
      style.top = `${px(place.top ?? 0)}px`;
      if (place.behind || shape.props.fBehindDocument === "1") style.zIndex = "-1";
      // Named places: 1 is left or top, 2 the middle, 3 right or bottom.
      const { posh, posrelh, posv, posrelv } = shape.props;
      if (posh > 0 && posh < 4) [element.dataset.alongX, element.dataset.across] = [posh, posrelh === "1" ? "page" : "margin"];
      if (posv > 0 && posv < 4 && posrelv < 2) [element.dataset.alongY, element.dataset.down] = [posv, posrelv === "1" ? "page" : "margin"];
    } else if (place.wrap === 1) {
      style.display = "block";
      style.marginLeft = `${Math.max(0, px(place.left ?? 0))}px`;
    } else {
      style.float = (place.left ?? 0) > 4000 ? "right" : "left";
      style.margin = "0 8px 4px";
    }
    return element;
  }

  shapeBox(shape, width, height) {
    const { props } = shape;
    const color = (name, usual) => {
      const value = Number(props[name] ?? usual);
      return `rgb(${value & 255}, ${(value >> 8) & 255}, ${(value >> 16) & 255})`;
    };
    const element = make("span", "shape");
    element.style.width = `${width}px`;
    element.style.height = `${height}px`;
    if (props.pib?.binary) {
      element.append(this.picture(props.pib, { width, height }));
      return element;
    }
    if (shape.parts.length) {
      const number = (name) => Number(props[name] ?? 0);
      const [left, top] = [number("groupLeft"), number("groupTop")];
      const [scaleX, scaleY] = [width / (number("groupRight") - left || 1), height / (number("groupBottom") - top || 1)];
      for (const part of shape.parts) {
        const at = (name) => Number(part.props[name] ?? 0);
        const box = this.shapeBox(part, (at("relRight") - at("relLeft")) * scaleX, (at("relBottom") - at("relTop")) * scaleY);
        if (!box) continue;
        box.style.position = "absolute";
        box.style.left = `${(at("relLeft") - left) * scaleX}px`;
        box.style.top = `${(at("relTop") - top) * scaleY}px`;
        element.append(box);
      }
      return element.childElementCount ? element : null;
    }
    const type = Number(props.shapeType ?? 1);
    const turn = Number(props.rotation ?? 0) / 65536;
    if (turn) element.style.rotate = `${turn}deg`;
    if (props.gtextUNICODE && type >= 136 && type <= 175 && width > 0 && height > 0) {
      const art = { lines: props.gtextUNICODE.split(/[\r\n]+/).filter(Boolean), family: `"${(props.gtextFont ?? "Arial").replace(/["\\]/g, "")}", sans-serif`, weight: props.gtextFBold === "1" ? "bold" : "normal", style: props.gtextFItalic === "1" ? "italic" : "normal" };
      element.append(bentWords({ ...art, w: width, h: height, paths: [`M0 0L${width} 0`, `M0 ${height}L${width} ${height}`], fill: props.fFilled === "0" ? "none" : color("fillColor", 0xffffff),
        opacity: Number(props.fillOpacity ?? 65536) / 65536, stroke: props.fLine === "0" ? undefined : color("lineColor", 0), strokeWidth: 1 }));
      return element;
    }
    const outline = type ? NAMES[type] && presetOutline(NAMES[type], width, height) : freeform(props, width, height);
    // Rectangles, rounded rectangles, ellipses and text boxes; others keep only their text.
    if ([1, 2, 3, 202].includes(type)) {
      if (props.fFilled !== "0" && !props.fillBlip) element.style.backgroundColor = color("fillColor", 0xffffff);
      if (props.fLine !== "0") element.style.border = `${Math.max(1, Number(props.lineWidth ?? 9525) / 9525)}px solid ${color("lineColor", 0)}`;
      if (type === 3) element.style.borderRadius = "50%";
      if (type === 2) element.style.borderRadius = "10px";
    } else if (type === 20) {
      const [x1, x2] = props.fFlipH === "1" ? [width, 0] : [0, width];
      const [y1, y2] = props.fFlipV === "1" ? [height, 0] : [0, height];
      if (props.fLine !== "0") element.append(drawOutline(`M${x1} ${y1}L${x2} ${y2}`, { width, height, stroke: color("lineColor", 0), wide: Number(props.lineWidth ?? 9525) / 9525 }));
    } else if (outline) {
      const svg = drawOutline(outline.d, {
        width, height, fill: props.fFilled === "0" || outline.open || props.fillBlip ? undefined : color("fillColor", 0xffffff), opacity: Number(props.fillOpacity ?? 65536) / 65536,
        stroke: props.fLine === "0" ? undefined : color("lineColor", 0), wide: Number(props.lineWidth ?? 9525) / 9525,
      });
      if (props.fFlipH === "1" || props.fFlipV === "1") svg.style.scale = `${props.fFlipH === "1" ? -1 : 1} ${props.fFlipV === "1" ? -1 : 1}`;
      element.append(svg);
    } else if (!shape.blocks) return null;
    if (shape.blocks) {
      const inset = (name, usual) => `${Number(props[name] ?? usual) / 9525}px`;
      element.style.padding = `${inset("dyTextTop", 45720)} ${inset("dxTextRight", 91440)} ${inset("dyTextBottom", 45720)} ${inset("dxTextLeft", 91440)}`;
      this.blocks(shape.blocks, element, true);
      if (props.fFitShapeToText === "1") element.style.height = "auto";
    }
    return element;
  }

  // Sheets

  sheet(section, index) {
    const { page } = section;
    const element = make("section", "sheet rtf");
    element.dataset.section = index;
    const { style } = element;
    style.width = `${px(page.width)}px`;
    style.minHeight = `${px(page.height)}px`;
    style.paddingLeft = `${px(page.left + page.gutter)}px`;
    style.paddingRight = `${px(page.right)}px`;
    element.append(make("article"));
    this.margins(element, section, { first: false, left: false });
    return element;
  }

  /** The header and footer fill the margin and push the text when they are taller. */
  margins(element, section, { first, left }) {
    for (const old of element.querySelectorAll(":scope > header, :scope > footer")) old.remove();
    const { page, headers, titlePage } = section;
    for (const [place, near, far] of [["header", "headerAt", "top"], ["footer", "footerAt", "bottom"]]) {
      const blocks = first && titlePage ? headers[`${place}f`]
        : (this.source.facing && left ? headers[`${place}l`] : headers[`${place}r`]) ?? headers[place];
      element.style.setProperty(`padding-${far}`, `${px(blocks ? Math.min(page[near], page[far]) : page[far])}px`);
      if (!blocks) continue;
      const box = make(place);
      box.style.minHeight = `${px(Math.max(0, page[far] - page[near]))}px`;
      this.blocks(blocks, box, true);
      if (place === "header") element.prepend(box);
      else element.append(box);
    }
  }

  /** Text in columns gets an article of its own on the page. */
  band(section) {
    const article = make("article");
    const { count = 1, gap = 720, line, sizes = [] } = section.columns ?? {};
    if (!(count > 1)) return article;
    article.style.columnCount = count;
    article.style.columnGap = `${px(gap)}px`;
    if (line) article.style.columnRule = "1px solid #000";
    const own = Array.from({ length: count }, (_, index) => [px(sizes[index]?.width ?? 0), index < count - 1 ? px(sizes[index]?.space ?? gap) : 0]);
    if (own.every(([width]) => width > 0) && own.some(([width]) => Math.abs(width - own[0][0]) > 1)) article.dataset.widths = JSON.stringify(own);
    return article;
  }

  build(root) {
    const { sections } = this.source;
    const labelled = this.source.body.labelled;
    let article = null;
    let shape = null;
    let columnNext = false;
    sections.forEach((section, index) => {
      const start = () => {
        const sheet = this.sheet(section, index);
        root.append(sheet);
        article = this.band(section);
        sheet.querySelector("article").replaceWith(article);
      };
      const same = shape === JSON.stringify([section.page.width, section.page.height]);
      if (!article || !section.joined || !same) start();
      else if (section.columns?.count > 1 || article.style.columnCount) {
        const band = this.band(section);
        if (article.childElementCount) article.after(band);
        else article.replaceWith(band);
        article = band;
      }
      shape = JSON.stringify([section.page.width, section.page.height]);
      for (const block of section.blocks) {
        if (block.pageBreak || (block.props?.newPage && article.childElementCount)) start();
        if (block.columnBreak) columnNext = true;
        if (block.pageBreak || block.columnBreak) continue;
        const before = article.childElementCount;
        this.blocks([block], article, labelled);
        const first = article.children[before];
        if (first && columnNext) first.dataset.column = "";
        if (first) columnNext = false;
      }
    });
    // A last sheet with nothing on it comes from a break at the very end.
    const last = root.lastElementChild;
    if (root.childElementCount > 1 && !last.querySelector("article > *")) last.remove();
    for (const empty of root.querySelectorAll("article:empty")) if (empty.parentElement.querySelectorAll(":scope > article").length > 1) empty.remove();
    this.appendNotes();
  }

  /** Notes go to the bottom of the sheet of their mark. */
  appendNotes() {
    // Notes may hold notes, which join the end of the list.
    for (let index = 0; index < this.notes.length; index += 1) {
      const { id, blocks } = this.notes[index];
      const holder = make("div");
      this.blocks(blocks, holder, true);
      const back = make("a");
      back.href = `#${id}-back`;
      back.textContent = `${index + 1} `;
      const first = holder.firstElementChild;
      if (!first) continue;
      first.id = id;
      first.prepend(back);
      const place = document.getElementById(`${id}-back`);
      // A note in a note stays with it.
      const around = place?.closest("[data-note-for]");
      const section = place?.closest("section.sheet");
      if (around) around.append(...holder.children);
      else if (section) {
        let notes = section.querySelector(":scope > [data-notes]");
        if (!notes) {
          notes = make("aside");
          notes.dataset.notes = "";
          [...section.querySelectorAll(":scope > article")].at(-1).after(notes);
        }
        holder.dataset.noteFor = id;
        notes.append(holder);
      }
    }
  }

  /** Headers, page numbers and page-bound shapes, once the pages are known. */
  finish(root) {
    const sheets = [...root.querySelectorAll("section.sheet")];
    let number = 0;
    let before = null;
    sheets.forEach((sheet) => {
      const section = this.source.sections[sheet.dataset.section];
      const first = before !== sheet.dataset.section;
      before = sheet.dataset.section;
      number = first && section.restart ? section.page.start ?? 1 : number + 1;
      this.margins(sheet, section, { first, left: number % 2 === 0 });
      for (const field of sheet.querySelectorAll(".page-number")) field.textContent = formatNumber(number, section.numbers ?? "1");
      for (const field of sheet.querySelectorAll(".page-count")) field.textContent = String(sheets.length);
      for (const shape of sheet.querySelectorAll(".shape[data-across]")) this.position(shape, sheet, section.page);
    });
  }

  /** Moves a shape from its paragraph to the page when it is placed on the page. */
  position(shape, sheet, page) {
    const { across, down, alongX, alongY } = shape.dataset;
    if (across !== "page" && down !== "page" && down !== "margin" && !alongX) return;
    const [box, area, spot] = [shape, sheet, shape.parentElement].map((element) => element.getBoundingClientRect());
    const along = (kind, start, end, size) => (kind === "1" ? start : kind === "3" ? end - size : (start + end - size) / 2);
    const [first, last] = across === "page" ? [0, sheet.offsetWidth] : [px(page.left + page.gutter), sheet.offsetWidth - px(page.right)];
    const [upper, lower] = down === "page" ? [0, sheet.offsetHeight] : [px(page.top), sheet.offsetHeight - px(page.bottom)];
    const left = alongX ? along(alongX, first, last, shape.offsetWidth) : Number.parseFloat(shape.style.left) + (across === "page" ? 0 : px(page.left + page.gutter));
    const top = alongY ? along(alongY, upper, lower, shape.offsetHeight) : Number.parseFloat(shape.style.top) + (down === "page" ? 0 : down === "margin" ? px(page.top) : spot.top - area.top);
    if (!box.width) return;
    shape.style.left = `${left}px`;
    shape.style.top = `${top}px`;
    sheet.append(shape);
  }
}

runFrame(async (bytes, root, hooks) => {
  const source = readRtf(bytes);
  const drawer = new Drawer(source);
  const view = new FlowView(root, hooks);
  drawer.build(view.body);
  await settle(view.body);
  const distance = px(source.tabDistance);
  setTabs(view.body, distance);
  splitLongPages(view.body, { isHeading: (node) => "keep" in node.dataset, tolerance: 0 });
  drawer.finish(view.body);
  await settle(view.body);
  for (const edge of view.body.querySelectorAll("header, footer")) setTabs(edge, distance);
  view.start();
  return { view, outline: view.outline((node) => (node.dataset.level === undefined ? undefined : Number(node.dataset.level))), notes: drawer.comments };
});
