// Turns an OpenDocument text file into sheets of HTML.
import JSZip from "jszip";
import { FlowView, problem, settle } from "./flow-view.js";
import { formatNumber } from "./numbering.js";
import { splitLongPages } from "./paginate.js";
import { runFrame } from "./runtime.js";

const UNITS = { in: 96, inch: 96, cm: 96 / 2.54, mm: 96 / 25.4, pt: 96 / 72, pc: 16, px: 1 };
const px = (length) => {
  const [, value, unit] = /^\s*(-?[\d.]+)\s*([a-z]+)\s*$/.exec(length ?? "") ?? [];
  return unit in UNITS ? Number(value) * UNITS[unit] : undefined;
};
const kids = (node, name) => [...(node?.children ?? [])].filter((child) => !name || child.nodeName === name);
const kid = (node, name) => kids(node, name)[0];
const make = (name, className) => {
  const element = document.createElement(name);
  if (className) element.className = className;
  return element;
};
// The part of a line's height that fonts add on their own, on average.
const LINE = 1.17;

const SKIPPED = new Set(["text:tracked-changes", "text:sequence-decls", "text:variable-decls", "text:user-field-decls",
  "text:dde-connection-decls", "text:alphabetical-index-auto-mark-file", "office:forms", "office:annotation",
  "office:annotation-end", "office:event-listeners", "svg:title", "svg:desc", "text:bookmark-end",
  "text:change", "text:change-start", "text:change-end", "text:soft-page-break"]);
const SHAPES = new Set(["draw:frame", "draw:custom-shape", "draw:rect", "draw:ellipse", "draw:circle", "draw:line",
  "draw:connector", "draw:path", "draw:polygon", "draw:polyline", "draw:g", "draw:a", "draw:control"]);

// Symbol fonts put common bullets at private code points.
const BULLETS = { "\uf0b7": "•", "\uf0a7": "▪", "\uf0d8": "➢", "\uf0fc": "✓", "\uf0a8": "□", "\uf076": "❖", "\uf06e": "■", "\uf06c": "●", "\uf0e0": "→", "\ue00c": "✗" };

/** Finds styles by family and name. Each file has its own automatic styles. */
class Styles {
  constructor(content, styles) {
    this.fonts = new Map();
    this.defaults = new Map();
    this.common = new Map();
    this.automatic = { content: new Map(), styles: new Map() };
    const read = (root, map) => {
      for (const node of kids(root)) {
        if (node.nodeName === "style:default-style") this.defaults.set(node.getAttribute("style:family"), node);
        const name = node.getAttribute("style:name");
        if (!name) continue;
        const family = node.nodeName === "style:style" ? node.getAttribute("style:family") : node.nodeName;
        map.set(`${family} ${name}`, node);
      }
    };
    for (const root of [styles, content]) {
      for (const face of kids(kid(root, "office:font-face-decls"))) {
        this.fonts.set(face.getAttribute("style:name"), face.getAttribute("svg:font-family"));
      }
    }
    const shared = kid(styles, "office:styles");
    read(shared, this.common);
    read(kid(styles, "office:automatic-styles"), this.automatic.styles);
    read(kid(content, "office:automatic-styles"), this.automatic.content);
    this.masters = new Map(kids(kid(styles, "office:master-styles"), "style:master-page")
      .map((node) => [node.getAttribute("style:name"), node]));
    this.outline = kid(shared, "text:outline-style");
    this.scope = "content";
  }

  find(family, name) {
    const key = `${family} ${name}`;
    return this.automatic[this.scope].get(key) ?? this.common.get(key);
  }

  /** The style itself, then its parents, then the default. */
  chain(family, name, withDefault = true) {
    const list = [];
    for (let node = this.find(family, name); node && !list.includes(node);) {
      list.push(node);
      node = this.common.get(`${family} ${node.getAttribute("style:parent-style-name")}`);
    }
    if (withDefault && this.defaults.has(family)) list.push(this.defaults.get(family));
    return list;
  }

  /** Merged attributes of one kind of properties, such as "text". */
  props(chain, kind) {
    const merged = {};
    for (const node of [...chain].reverse()) {
      const element = kid(node, `style:${kind}-properties`);
      if (!element) continue;
      const size = merged["fo:font-size"];
      for (const { name, value } of element.attributes) merged[name] = value;
      const share = /^([\d.]+)%$/.exec(merged["fo:font-size"] ?? "")?.[1];
      if (share && size && !size.endsWith("%")) merged["fo:font-size"] = `${(px(size) * share) / 100}px`;
      for (const child of element.children) merged[child.nodeName] = child;
    }
    return merged;
  }
}

// CSS has fewer kinds of lines.
const cssLine = (value) => value.replace(/\b(fine-dashed|long-dash|dash-dot-dot|dot-dot-dash|dash-dot|dot-dash)\b/, "dashed")
  .replace(/\b(double-thin|[\w-]*(?:thin|thick)[\w-]*)\b/, "double").replace(/\bwave\b/, "solid");

function setBox(style, props) {
  for (const side of ["", "-top", "-right", "-bottom", "-left"]) {
    for (const name of ["border", "padding"]) {
      const value = props[`fo:${name}${side}`];
      if (value) style.setProperty(name + side, name === "border" ? cssLine(value) : value);
    }
  }
  if (props["fo:background-color"]) style.backgroundColor = props["fo:background-color"];
}

class Converter {
  constructor(zip, content, styles) {
    this.zip = zip;
    this.styles = new Styles(content, styles);
    this.body = kid(kid(content, "office:body"), "office:text");
    this.lists = new Map();
    this.lastList = new Map();
    this.headings = [];
    this.notes = [];
    this.floating = [];
    this.pictures = [];
    this.ids = 0;
  }

  // Text

  fontOf(props) {
    const names = ["", "-asian", "-complex"].map((script) =>
      props[`fo:font-family${script}`] ?? props[`style:font-family${script}`] ?? this.styles.fonts.get(props[`style:font-name${script}`]));
    return [...new Set(names.filter(Boolean))].join(", ");
  }

  setText(style, props) {
    const copy = { "fo:font-weight": "fontWeight", "fo:font-style": "fontStyle", "fo:letter-spacing": "letterSpacing", "fo:text-transform": "textTransform", "fo:font-variant": "fontVariant", "fo:color": "color", "fo:text-shadow": "textShadow" };
    for (const [name, target] of Object.entries(copy)) if (props[name]) style[target] = props[name];
    if (props["style:use-window-font-color"] === "true") style.color = "#000";
    const font = this.fontOf(props);
    if (font) style.fontFamily = font;
    if (props["fo:font-size"]) style.fontSize = props["fo:font-size"];
    if (props["fo:background-color"]) style.backgroundColor = props["fo:background-color"];
    const lines = [];
    const on = (name) => props[`style:text-${name}-style`] && props[`style:text-${name}-style`] !== "none";
    if (on("underline")) lines.push("underline");
    if (on("overline")) lines.push("overline");
    if (on("line-through")) lines.push("line-through");
    if (lines.length) style.textDecorationLine = lines.join(" ");
    if (on("underline")) {
      const kind = props["style:text-underline-style"];
      style.textDecorationStyle = props["style:text-underline-type"] === "double" ? "double"
        : { dotted: "dotted", dash: "dashed", wave: "wavy" }[kind] ?? "solid";
      const color = props["style:text-underline-color"];
      if (color?.startsWith("#")) style.textDecorationColor = color;
    }
    const [shift, size] = (props["style:text-position"] ?? "").split(/\s+/);
    if (shift && !/^0%?$/.test(shift)) {
      style.verticalAlign = /%$/.test(shift) ? `${Number.parseFloat(shift) / 100}em` : shift;
      style.fontSize = size ?? "58%";
      style.lineHeight = "0";
    }
    if (props["text:display"] === "none") style.display = "none";
  }

  inline(source, target) {
    for (const node of source.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) {
        target.append(node.data.replace(/[\t\r\n ]+/g, " "));
        continue;
      }
      if (node.nodeType !== Node.ELEMENT_NODE || SKIPPED.has(node.nodeName)) continue;
      if (SHAPES.has(node.nodeName)) {
        const shape = this.shape(node);
        if (shape) target.append(shape);
        continue;
      }
      this.inlineElement(node, target);
    }
  }

  inlineElement(node, target) {
    switch (node.nodeName) {
      case "text:s":
        target.append(" ".repeat(Math.min(1000, Number(node.getAttribute("text:c") ?? 1))));
        break;
      case "text:tab":
        target.append(make("span", "tab"));
        break;
      case "text:line-break":
        target.append(make("br"));
        break;
      case "text:a": {
        const link = make("a");
        link.setAttribute("href", node.getAttribute("xlink:href") ?? "");
        this.styled(node, link);
        target.append(link);
        break;
      }
      case "text:bookmark":
      case "text:bookmark-start":
      case "text:reference-mark":
      case "text:reference-mark-start": {
        const mark = make("span");
        mark.id = node.getAttribute("text:name");
        target.append(mark);
        break;
      }
      case "text:note":
        this.note(node, target);
        break;
      case "text:ruby": {
        const ruby = make("ruby");
        this.inline(kid(node, "text:ruby-base"), ruby);
        const above = make("rt");
        this.inline(kid(node, "text:ruby-text"), above);
        ruby.append(above);
        target.append(ruby);
        break;
      }
      case "text:page-number":
      case "text:page-count": {
        const field = make("span", node.localName);
        field.textContent = node.textContent;
        field.dataset.adjust = node.getAttribute("text:page-adjust") ?? 0;
        field.dataset.format = node.getAttribute("style:num-format") ?? "1";
        target.append(field);
        break;
      }
      case "text:hidden-text":
      case "text:hidden-paragraph":
        break;
      default: {
        const span = make("span");
        this.styled(node, span);
        target.append(span);
      }
    }
  }

  styled(node, target) {
    const name = node.getAttribute("text:style-name");
    if (name) this.setText(target.style, this.styles.props(this.styles.chain("text", name, false), "text"));
    this.inline(node, target);
  }

  note(node, target) {
    const id = `officeview-note-${this.notes.length}`;
    const link = make("a");
    link.href = `#${id}`;
    link.id = `${id}-back`;
    link.textContent = kid(node, "text:note-citation")?.textContent ?? "*";
    link.style.cssText = "vertical-align: super; font-size: 58%; line-height: 0; text-decoration: none";
    target.append(link);
    this.notes.push({ id, mark: link.textContent, body: kid(node, "text:note-body") });
  }

  // Paragraphs and lists

  paragraph(node, out, item) {
    const element = make("p");
    const { style } = element;
    const name = node.getAttribute("text:style-name");
    const chain = this.styles.chain("paragraph", name);
    const props = this.styles.props(chain, "paragraph");
    const text = this.styles.props(chain, "text");
    this.setText(style, { "fo:font-size": "12pt", ...text });
    if (text["fo:background-color"]) style.backgroundColor = "";
    setBox(style, props);
    for (const side of ["", "-top", "-right", "-bottom", "-left"]) {
      const value = props[`fo:margin${side}`];
      if (value && !value.endsWith("%")) style.setProperty(`margin${side}`, value);
    }
    if (props["fo:text-indent"] && !props["fo:text-indent"].endsWith("%")) style.textIndent = props["fo:text-indent"];
    if (props["fo:text-align"]) style.textAlign = props["fo:text-align"];
    if (props["style:writing-mode"]?.startsWith("rl")) style.direction = "rtl";
    const line = props["fo:line-height"];
    if (/%$/.test(line ?? "")) style.lineHeight = String((Number.parseFloat(line) / 100) * LINE);
    else if (px(line)) style.lineHeight = line;
    const least = px(props["style:line-height-at-least"]);
    if (least && least > (px(style.fontSize) || 16) * LINE) style.lineHeight = `${least}px`;

    if (props["style:contextual-spacing"] === "true") {
      const previous = out.lastBlock;
      if (previous?.dataset.style === name) {
        previous.style.marginBottom = "0";
        style.marginTop = "0";
      }
      element.dataset.style = name;
    }
    if (props["fo:keep-with-next"] === "always") element.dataset.keep = "";

    const level = Number(node.getAttribute("text:outline-level"));
    if (node.nodeName === "text:h" && level) {
      element.dataset.level = level - 1;
      element.dataset.keep = "";
      // Headings outside a list are numbered by the document's outline.
      if (!item && node.getAttribute("text:is-list-header") !== "true") {
        const format = kids(this.styles.outline).find((entry) => entry.getAttribute("text:level") === String(level));
        if (format?.getAttribute("style:num-format")) {
          const counters = this.headings;
          this.count(counters, level - 1, format, node.getAttribute("text:restart-numbering") === "true" ? node.getAttribute("text:start-value") : null);
          item = { format, level: level - 1, counters, all: kids(this.styles.outline) };
        }
      }
    }
    const stops = kids(props["style:tab-stops"]).map((stop) => ({
      at: px(stop.getAttribute("style:position")),
      type: stop.getAttribute("style:type") ?? "left",
      leader: stop.getAttribute("style:leader-text") ?? (stop.getAttribute("style:leader-style") ? "." : ""),
    })).filter((stop) => stop.at !== undefined).sort((a, b) => a.at - b.at);
    if (stops.length) element.dataset.stops = JSON.stringify(stops);

    if (item) this.label(element, item, chain[0], props);
    this.inline(node, element);
    if (!element.textContent && !element.querySelector("img, .tab, .missing, br")) element.append(make("br"));
    out.add(element, { props, master: chain[0]?.getAttribute("style:master-page-name") });
  }

  count(counters, level, format, start) {
    const first = Number(format.getAttribute("text:start-value") ?? 1);
    counters[level] = start ? Number(start) : (counters[level] ?? first - 1) + 1;
    counters.length = level + 1;
  }

  labelText({ format, level, counters, all }) {
    if (format.nodeName === "text:list-level-style-bullet") {
      const bullet = format.getAttribute("text:bullet-char") ?? "•";
      return BULLETS[bullet] ?? bullet;
    }
    if (format.nodeName === "text:list-level-style-image") return "•";
    const number = (at) => {
      const own = all.find((entry) => entry.getAttribute("text:level") === String(at + 1)) ?? format;
      return formatNumber(counters[at] ?? Number(own.getAttribute("text:start-value") ?? 1), own.getAttribute("style:num-format") ?? "");
    };
    const pattern = format.getAttribute("loext:num-list-format");
    if (pattern) return pattern.replace(/%(\d+)%/g, (_, at) => number(Number(at) - 1));
    if (!format.getAttribute("style:num-format")) return format.getAttribute("style:num-prefix") ?? "";
    const shown = Math.min(level + 1, Number(format.getAttribute("text:display-levels") ?? 1));
    const numbers = Array.from({ length: shown }, (_, index) => number(level - shown + 1 + index)).filter(Boolean);
    return (format.getAttribute("style:num-prefix") ?? "") + numbers.join(".") + (format.getAttribute("style:num-suffix") ?? "");
  }

  label(element, item, own, props) {
    const layout = kid(item.format, "style:list-level-properties");
    const alignment = kid(layout, "style:list-level-label-alignment");
    let left;
    let indent;
    if (alignment) {
      left = px(alignment.getAttribute("fo:margin-left")) ?? 0;
      indent = px(alignment.getAttribute("fo:text-indent")) ?? 0;
      // Indents set on this very paragraph win over those of the list.
      const direct = kid(own, "style:paragraph-properties");
      left = px(direct?.getAttribute("fo:margin-left")) ?? left;
      indent = px(direct?.getAttribute("fo:text-indent")) ?? indent;
    } else {
      const width = px(layout?.getAttribute("text:min-label-width")) ?? 0;
      left = (px(layout?.getAttribute("text:space-before")) ?? 0) + width + (px(props["fo:margin-left"]) ?? 0);
      indent = -width;
    }
    element.style.marginLeft = `${left}px`;
    element.style.textIndent = `${indent}px`;
    const text = item.plain ? "" : this.labelText(item);
    if (!text) {
      if (item.plain) element.style.textIndent = "0";
      return;
    }
    const label = make("span", "label");
    const style = item.format.getAttribute("text:style-name");
    if (style) this.setText(label.style, this.styles.props(this.styles.chain("text", style, false), "text"));
    if (item.format.nodeName.endsWith("bullet")) label.style.fontFamily = "";
    label.textContent = text;
    const follow = alignment?.getAttribute("text:label-followed-by") ?? "listtab";
    if (follow === "space") label.textContent += "\u00a0";
    else if (follow === "listtab") {
      if (indent < 0) label.style.minWidth = `${-indent}px`;
      label.style.paddingRight = "4px";
      label.style.boxSizing = "border-box";
    }
    element.append(label);
  }

  list(node, out, level = 0, inherited = null) {
    const name = node.getAttribute("text:style-name") ?? inherited?.name;
    let counters = inherited?.counters;
    if (!counters) {
      counters = this.lists.get(node.getAttribute("text:continue-list"))
        ?? (node.getAttribute("text:continue-numbering") === "true" ? this.lastList.get(name) : null) ?? [];
      this.lastList.set(name, counters);
      const id = node.getAttribute("xml:id");
      if (id) this.lists.set(id, counters);
    }
    const all = kids(this.styles.find("text:list-style", name));
    const format = all.find((entry) => entry.getAttribute("text:level") === String(level + 1));
    for (const item of kids(node)) {
      let first = item.nodeName === "text:list-item";
      for (const child of item.children) {
        if (child.nodeName === "text:list") {
          this.list(child, out, level + 1, { name, counters });
        } else if (format && (child.nodeName === "text:p" || child.nodeName === "text:h")) {
          if (first) this.count(counters, level, format, item.getAttribute("text:start-value"));
          this.paragraph(child, out, { format, level, counters, all, plain: !first });
          first = false;
        } else {
          this.block(child, out);
        }
      }
    }
  }

  // Blocks

  blocks(parent, out) { for (const node of parent?.children ?? []) this.block(node, out); }

  block(node, out) {
    const name = node.nodeName;
    if (SKIPPED.has(name)) return;
    if (name === "text:p" || name === "text:h") this.paragraph(node, out);
    else if (name === "text:list" || name === "text:numbered-paragraph") this.list(node, out);
    else if (name === "table:table") this.table(node, out);
    else if (SHAPES.has(name)) {
      const shape = this.shape(node, true);
      if (shape) out.float(shape, Number(node.getAttribute("text:anchor-page-number") ?? 1));
    } else if (node.getAttribute("text:display") !== "none" && !name.endsWith("-source")) {
      // Sections, tables of contents and other indexes.
      this.blocks(node, out);
    }
  }

  /** Collects blocks in an element that does not break into pages. */
  into(element) {
    return {
      get lastBlock() { return element.lastElementChild; },
      add: (block) => element.append(block),
      float: (shape) => element.append(shape),
    };
  }

  table(node, out) {
    const table = make("table");
    const chain = this.styles.chain("table", node.getAttribute("table:style-name"));
    const props = this.styles.props(chain, "table");
    const columns = make("colgroup");
    const rows = [];
    const widths = [];
    const visit = (parent) => {
      for (const child of parent.children) {
        if (child.nodeName === "table:table-row") rows.push(child);
        else if (child.nodeName === "table:table-column") {
          const width = this.styles.props(this.styles.chain("table-column", child.getAttribute("table:style-name")), "table-column")["style:column-width"];
          const repeat = Math.min(1000, Number(child.getAttribute("table:number-columns-repeated") ?? 1));
          for (let index = 0; index < repeat; index += 1) widths.push(px(width));
        } else if (/^table:table-(header-)?(rows?|columns?)(-group)?$/.test(child.nodeName)) visit(child);
      }
    };
    visit(node);
    for (const width of widths) {
      const column = make("col");
      if (width) column.style.width = `${width}px`;
      columns.append(column);
    }
    table.append(columns);
    const total = widths.every(Boolean) ? widths.reduce((sum, width) => sum + width, 0) : px(props["style:width"]);
    table.style.width = props["style:rel-width"] ?? (total ? `${total}px` : "100%");
    const align = props["table:align"];
    for (const side of ["-top", "-bottom", "-left", "-right"]) {
      if (props[`fo:margin${side}`]) table.style.setProperty(`margin${side}`, props[`fo:margin${side}`]);
    }
    if (align === "center" || align === "right") table.style.marginLeft = "auto";
    if (align === "center") table.style.marginRight = "auto";
    if (align === "right") table.style.marginRight = "0";
    if (props["fo:background-color"]) table.style.backgroundColor = props["fo:background-color"];

    const body = make("tbody");
    for (const source of rows) {
      const row = make("tr");
      const rowProps = this.styles.props(this.styles.chain("table-row", source.getAttribute("table:style-name")), "table-row");
      const height = rowProps["style:row-height"] ?? rowProps["style:min-row-height"];
      if (height) row.style.height = height;
      if (rowProps["fo:background-color"]) row.style.backgroundColor = rowProps["fo:background-color"];
      for (const cell of kids(source, "table:table-cell")) this.cell(cell, row);
      body.append(row);
    }
    table.append(body);
    out.add(table, { props, master: chain[0]?.getAttribute("style:master-page-name") });
  }

  cell(source, row) {
    const cell = make("td");
    cell.colSpan = Number(source.getAttribute("table:number-columns-spanned") ?? 1);
    cell.rowSpan = Number(source.getAttribute("table:number-rows-spanned") ?? 1);
    const props = this.styles.props(this.styles.chain("table-cell", source.getAttribute("table:style-name")), "table-cell");
    setBox(cell.style, props);
    cell.style.verticalAlign = { middle: "middle", bottom: "bottom" }[props["style:vertical-align"]] ?? "top";
    this.blocks(source, this.into(cell));
    row.append(cell);
  }

  // Pictures, text boxes and simple shapes

  shape(node, onPage = false) {
    if (node.nodeName === "draw:a") {
      const inner = kids(node).find((child) => SHAPES.has(child.nodeName));
      const shape = inner && this.shape(inner, onPage);
      if (!shape) return null;
      const link = make("a");
      link.setAttribute("href", node.getAttribute("xlink:href") ?? "");
      link.append(shape);
      return link;
    }
    if (node.nodeName === "draw:control") return null;
    const props = this.styles.props(this.styles.chain("graphic", node.getAttribute("draw:style-name")), "graphic");
    const box = make("span");
    box.style.cssText = "display: inline-block; box-sizing: border-box; text-indent: 0; vertical-align: bottom";
    const line = node.nodeName === "draw:line" || node.nodeName === "draw:connector";
    let x = px(node.getAttribute("svg:x"));
    let y = px(node.getAttribute("svg:y"));
    let width = px(node.getAttribute("svg:width"));
    let height = px(node.getAttribute("svg:height"));

    if (line) {
      const [x1, y1, x2, y2] = ["x1", "y1", "x2", "y2"].map((name) => px(node.getAttribute(`svg:${name}`)) ?? 0);
      [x, y, width, height] = [Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1)];
      box.append(this.drawLine({ width, height, falling: (x2 - x1) * (y2 - y1) >= 0 }, props));
    } else if (node.nodeName === "draw:g") {
      const parts = kids(node).filter((child) => SHAPES.has(child.nodeName));
      const spots = parts.map((part) => ({ part, x: px(part.getAttribute("svg:x")) ?? 0, y: px(part.getAttribute("svg:y")) ?? 0 }));
      x = Math.min(...spots.map((spot) => spot.x));
      y = Math.min(...spots.map((spot) => spot.y));
      if (!spots.length) return null;
      width = Math.max(...spots.map((spot) => spot.x - x + (px(spot.part.getAttribute("svg:width")) ?? 0)));
      height = Math.max(...spots.map((spot) => spot.y - y + (px(spot.part.getAttribute("svg:height")) ?? 0)));
      for (const spot of spots) {
        const shape = this.shape(spot.part, true);
        if (!shape) continue;
        shape.style.left = `${spot.x - x}px`;
        shape.style.top = `${spot.y - y}px`;
        box.append(shape);
      }
    } else if (node.nodeName === "draw:frame") {
      setBox(box.style, props);
      this.frame(node, box);
    } else {
      this.drawn(node, box, props);
    }

    const share = node.getAttribute("style:rel-width");
    if (/^\d+%$/.test(share ?? "")) box.style.width = share;
    else if (width !== undefined) box.style.width = `${width}px`;
    if (height !== undefined) box.style[kid(node, "draw:text-box") ? "minHeight" : "height"] = `${height}px`;
    const tall = node.getAttribute("style:rel-height");
    if (/^\d+%$/.test(tall ?? "") && (onPage || node.getAttribute("text:anchor-type") === "page")) box.style.height = tall;
    const turn = /rotate\s*\(\s*(-?[\d.]+)/.exec(node.getAttribute("draw:transform") ?? "")?.[1];
    if (turn) box.style.transform = `rotate(${-Number(turn)}rad)`;
    this.place(node, box, props, { x, y, width, onPage });
    return box;
  }

  place(node, box, props, { x, y, width, onPage }) {
    const { style } = box;
    const anchor = node.getAttribute("text:anchor-type");
    if (onPage || anchor === "page") {
      style.position = "absolute";
      style.left = `${x ?? 0}px`;
      style.top = `${y ?? 0}px`;
      const across = props["style:horizontal-pos"];
      if (anchor === "page" && (across === "center" || across === "right")) {
        style.left = across === "center" ? "50%" : "100%";
        style.translate = across === "center" ? "-50%" : "-100%";
      }
      return;
    }
    if (anchor === "as-char") return;
    for (const side of ["-top", "-right", "-bottom", "-left"]) {
      if (props[`fo:margin${side}`]) style.setProperty(`margin${side}`, props[`fo:margin${side}`]);
    }
    const horizontal = props["style:horizontal-pos"] ?? "from-left";
    const wrap = props["style:wrap"] ?? "none";
    if (wrap === "run-through") {
      style.position = "absolute";
      style.top = `${props["style:vertical-pos"] === "from-top" || y ? y ?? 0 : 0}px`;
      if (horizontal === "center") style.left = `calc(50% - ${(width ?? 0) / 2}px)`;
      else if (horizontal === "right") style.right = "0";
      else style.left = `${x ?? 0}px`;
      if (props["style:run-through"] === "background") style.zIndex = "-1";
      return;
    }
    if (wrap === "none" || horizontal === "center") {
      style.display = "block";
      if (horizontal === "center") style.margin = `${style.marginTop || 0} auto ${style.marginBottom || 0}`;
      else if (horizontal === "right") style.marginLeft = "auto";
      else if (x > 0) style.marginLeft = `${x}px`;
      return;
    }
    style.float = horizontal === "right" || wrap === "left" || (wrap !== "right" && x > 200) ? "right" : "left";
  }

  /** A frame lists the same content in several forms, best first. */
  frame(node, box) {
    const text = kid(node, "draw:text-box");
    if (text) {
      this.blocks(text, this.into(box));
      return;
    }
    const object = kid(node, "draw:object")?.getAttribute("xlink:href");
    const images = kids(node, "draw:image").map((image) => image.getAttribute("xlink:href")).filter(Boolean);
    this.pictures.push(this.picture(object, images).then((picture) => {
      if (picture) {
        box.append(picture);
        return;
      }
      box.classList.add("missing");
      box.textContent = "×";
    }));
  }

  async picture(object, images) {
    if (object) {
      const source = await this.zip.file(`${object.replace(/^\.\//, "")}/content.xml`)?.async("string");
      const root = source && new DOMParser().parseFromString(source, "application/xml").documentElement;
      if (root?.localName === "math") return document.importNode(root, true);
    }
    for (const href of images) {
      const bytes = await this.zip.file(href.replace(/^\.\//, ""))?.async("uint8array");
      const type = bytes && imageType(bytes);
      if (!type) continue;
      const image = make("img");
      image.src = URL.createObjectURL(new Blob([bytes], { type }));
      image.style.cssText = "width: 100%; height: 100%; display: block";
      try {
        await image.decode();
        return image;
      } catch { /* Damaged: the next form may be fine. */ }
    }
    return null;
  }

  paint(props) {
    const fill = props["draw:fill"] === "none" ? "transparent" : props["draw:fill-color"] ?? "transparent";
    const stroke = props["draw:stroke"] === "none" ? null : props["svg:stroke-color"] ?? "#000";
    return { fill, stroke, width: Math.max(1, px(props["svg:stroke-width"]) ?? 1), dashed: props["draw:stroke"] === "dash" };
  }

  drawn(node, box, props) {
    const type = kid(node, "draw:enhanced-geometry")?.getAttribute("draw:type") ?? node.localName;
    // Other outlines are not drawn, but their text is kept.
    if (/^(rect|rectangle|round-rectangle|ellipse|circle|mso-spt202)$/.test(type)) {
      const { fill, stroke, width, dashed } = this.paint(props);
      box.style.background = fill;
      if (stroke) box.style.border = `${width}px ${dashed ? "dashed" : "solid"} ${stroke}`;
      if (/ellipse|circle/.test(type)) box.style.borderRadius = "50%";
      if (type === "round-rectangle") box.style.borderRadius = "10px";
    }
    const middle = props["draw:textarea-vertical-align"];
    const inner = make("span");
    inner.style.cssText = `display: flex; flex-direction: column; height: 100%; justify-content: ${{ middle: "center", bottom: "end" }[middle] ?? "start"}`;
    this.blocks(node, { ...this.into(inner), float() {} });
    box.append(inner);
  }

  drawLine({ width, height, falling }, props) {
    const { stroke, width: thick, dashed } = this.paint(props);
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("style", `display: block; overflow: visible; width: ${width}px; height: ${height}px`);
    const line = document.createElementNS(svg.namespaceURI, "line");
    const ends = { x1: 0, y1: falling ? 0 : height, x2: width, y2: falling ? height : 0, stroke: stroke ?? "none", "stroke-width": thick };
    for (const [name, value] of Object.entries(ends)) line.setAttribute(name, value);
    if (dashed) line.setAttribute("stroke-dasharray", `${thick * 4}`);
    svg.append(line);
    return svg;
  }

  // Sheets

  layoutOf(master) {
    const name = this.styles.masters.get(master)?.getAttribute("style:page-layout-name");
    const layout = this.styles.automatic.styles.get(`style:page-layout ${name}`);
    return { layout, props: this.styles.props(layout ? [layout] : [], "page-layout") };
  }

  sheet(master) {
    const section = make("section", "sheet odt");
    section.dataset.master = master;
    section.dataset.run = this.ids++;
    const { props } = this.layoutOf(master);
    const { style } = section;
    style.width = `${px(props["fo:page-width"]) ?? 794}px`;
    style.minHeight = `${px(props["fo:page-height"]) ?? 1123}px`;
    for (const side of ["top", "right", "bottom", "left"]) {
      style.setProperty(`padding-${side}`, props[`fo:margin-${side}`] ?? props["fo:margin"] ?? "2cm");
    }
    if (props["fo:background-color"]?.startsWith("#")) style.backgroundColor = props["fo:background-color"];
    const article = make("article");
    const columns = props["style:columns"];
    if (Number(columns?.getAttribute("fo:column-count")) > 1) {
      article.style.columnCount = columns.getAttribute("fo:column-count");
      article.style.columnGap = columns.getAttribute("fo:column-gap") ?? "";
    }
    section.append(article);
    this.margins(section, master, 1);
    return section;
  }

  /** Puts the header and footer for this page number around the text. */
  margins(section, master, number) {
    for (const old of section.querySelectorAll(":scope > header, :scope > footer")) old.remove();
    const page = this.styles.masters.get(master);
    const { layout } = this.layoutOf(master);
    this.styles.scope = "styles";
    for (const place of ["header", "footer"]) {
      const usual = kid(page, `style:${place}`);
      if (!usual || usual.getAttribute("style:display") === "false") continue;
      const left = kid(page, `style:${place}-left`);
      const source = number % 2 === 0 && left && left.getAttribute("style:display") !== "false" ? left : usual;
      const props = this.styles.props([kid(layout, `style:${place}-style`)].filter(Boolean), "header-footer");
      const element = make(place);
      const height = props["svg:height"] ?? props["fo:min-height"];
      if (height) element.style.minHeight = height;
      const gap = place === "header" ? "margin-bottom" : "margin-top";
      if (props[`fo:${gap}`]) element.style.setProperty(gap, props[`fo:${gap}`]);
      element.style.boxSizing = "border-box";
      setBox(element.style, props);
      this.blocks(source, this.into(element));
      if (place === "header") section.prepend(element);
      else section.append(element);
    }
    this.styles.scope = "content";
  }

  /** Fills `root` with one sheet per stretch between fixed page breaks. */
  async build(root) {
    let master = this.styles.masters.has("Standard") ? "Standard" : this.styles.masters.keys().next().value;
    let article = null;
    let breakNext = false;
    const start = () => {
      const section = this.sheet(master);
      root.append(section);
      article = section.querySelector("article");
    };
    const out = {
      get lastBlock() { return article?.lastElementChild; },
      add: (block, { props = {}, master: next } = {}) => {
        const isBreak = breakNext || next || props["fo:break-before"] === "page";
        if (next && this.styles.masters.has(next)) master = next;
        else if (isBreak && article) master = this.following(master);
        if (!article || (isBreak && article.childElementCount)) start();
        article.append(block);
        breakNext = props["fo:break-after"] === "page";
      },
      float: (shape, page) => this.floating.push({ shape, page }),
    };
    this.blocks(this.body, out);
    if (!article) start();
    this.appendNotes(article);
    // Pictures in the notes and headers are found while the sheets are made.
    await Promise.all(this.pictures);
  }

  following(master) { return this.styles.masters.get(master)?.getAttribute("style:next-style-name") || master; }

  appendNotes(article) {
    if (!this.notes.length) return;
    const rule = make("div", "notes");
    rule.dataset.keep = "";
    article.append(rule);
    // Notes may hold notes, which join the end of the list.
    for (let index = 0; index < this.notes.length; index += 1) {
      const { id, mark, body } = this.notes[index];
      const holder = make("div");
      this.blocks(body, this.into(holder));
      const back = make("a");
      back.href = `#${id}-back`;
      back.textContent = `${mark} `;
      const first = holder.firstElementChild;
      if (first) {
        first.id = id;
        first.prepend(back);
      }
      article.append(...holder.children);
    }
  }

  /** Page numbers, headers and page-bound shapes, once the pages are known. */
  async finish(root) {
    const sections = [...root.querySelectorAll("section.sheet")];
    this.pictures = [];
    let run = null;
    let master = null;
    sections.forEach((section, index) => {
      master = section.dataset.run === run ? this.following(master) : section.dataset.master;
      run = section.dataset.run;
      this.margins(section, master, index + 1);
    });
    for (const { shape, page } of this.floating) sections[Math.min(sections.length, page) - 1]?.append(shape);
    await Promise.all(this.pictures);
    sections.forEach((section, index) => {
      for (const field of section.querySelectorAll(".page-number")) {
        field.textContent = formatNumber(index + 1 + Number(field.dataset.adjust), field.dataset.format);
      }
      for (const field of section.querySelectorAll(".page-count")) field.textContent = String(sections.length);
    });
  }

  /** Widens each tab so the text after it reaches its tab stop. */
  setTabs(root) {
    const distance = px(this.styles.props(this.styles.chain("paragraph", ""), "paragraph")["style:tab-stop-distance"]) || 47;
    for (const paragraph of root.querySelectorAll("p:has(> .tab, > span .tab, > a .tab)")) {
      const stops = JSON.parse(paragraph.dataset.stops ?? "[]");
      const box = paragraph.getBoundingClientRect();
      const left = box.left + Number.parseFloat(getComputedStyle(paragraph).paddingLeft);
      const tabs = [...paragraph.querySelectorAll(".tab")];
      tabs.forEach((tab, index) => {
        tab.style.width = "0";
        const at = tab.getBoundingClientRect().left - left;
        const stop = stops.find((item) => item.at > at + 1) ?? { at: (Math.floor((at + 1) / distance) + 1) * distance, type: "left" };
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
}

function imageType(bytes) {
  const head = String.fromCharCode(...bytes.subarray(0, 16));
  if (head.startsWith("\x89PNG")) return "image/png";
  if (head.startsWith("\xff\xd8")) return "image/jpeg";
  if (head.startsWith("GIF8")) return "image/gif";
  if (head.startsWith("RIFF") && head.slice(8, 12) === "WEBP") return "image/webp";
  if (head.startsWith("BM")) return "image/bmp";
  if (/<svg[\s>]/.test(new TextDecoder().decode(bytes.subarray(0, 2000)))) return "image/svg+xml";
  return null;
}

async function read(zip, name) {
  const text = await zip.file(name)?.async("string");
  if (!text) return null;
  const root = new DOMParser().parseFromString(text, "application/xml");
  if (root.querySelector("parsererror")) throw problem("damaged");
  return root.documentElement;
}

runFrame(async (bytes, root, hooks) => {
  const zip = await JSZip.loadAsync(bytes);
  if ((await zip.file("META-INF/manifest.xml")?.async("string"))?.includes(":encryption-data")) throw problem("encryptedOffice");
  const converter = new Converter(zip, await read(zip, "content.xml"), await read(zip, "styles.xml"));
  if (!converter.body) throw problem("damaged");
  const view = new FlowView(root, hooks);
  await converter.build(view.body);
  await settle(view.body);
  converter.setTabs(view.body);
  splitLongPages(view.body, { isHeading: (node) => "keep" in node.dataset, tolerance: 0 });
  await converter.finish(view.body);
  await settle(view.body);
  for (const edge of view.body.querySelectorAll("header, footer")) converter.setTabs(edge);
  view.start();
  const levelOf = (node) => (node.dataset.level === undefined ? undefined : Number(node.dataset.level));
  return { view, outline: view.outline(levelOf) };
});
