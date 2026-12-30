// Turns the parts OpenDocument texts and presentations share into HTML: styles,
// paragraphs, lists, tables, pictures and shapes.
import JSZip from "jszip";
import { chartToSvg } from "./chart.js";
import { embeddedPicture } from "./embedded.js";
import { fillCss } from "./fill.js";
import { problem } from "./flow-view.js";
import { isTiff, tiffToPng } from "./tiff.js";
import { isMetafile, metafileUrl } from "./metafile.js";
import { formatNumber } from "./numbering.js";
import { readOdfChart } from "./odf-chart.js";
import { fitPath, shapeOutline } from "./shapes.js";
import { bendText, pictureData } from "./word-art.js";

const UNITS = { in: 96, inch: 96, cm: 96 / 2.54, mm: 96 / 25.4, pt: 96 / 72, pc: 16, px: 1 };
export const px = (length) => {
  const [, value, unit] = /^\s*(-?[\d.]+)\s*([a-z]+)\s*$/.exec(length ?? "") ?? [];
  return unit in UNITS ? Number(value) * UNITS[unit] : undefined;
};
export const kids = (node, name) => [...(node?.children ?? [])].filter((child) => !name || child.nodeName === name);
export const kid = (node, name) => kids(node, name)[0];
export const make = (name, className) => {
  const element = document.createElement(name);
  if (className) element.className = className;
  return element;
};
// The part of a line's height that fonts add on their own, on average.
const LINE = 1.17;

const SKIPPED = new Set(["text:tracked-changes", "text:sequence-decls", "text:variable-decls", "text:user-field-decls",
  "text:dde-connection-decls", "text:alphabetical-index-auto-mark-file", "office:forms",
  "office:annotation-end", "office:event-listeners", "svg:title", "svg:desc", "text:bookmark-end",
  "text:change", "text:change-start", "text:change-end", "text:soft-page-break"]);

/** The words of a part without their look. */
export function plainText(node) {
  const words = (parent) => [...parent.childNodes].map((child) => {
    if (child.nodeType === Node.TEXT_NODE) return child.data;
    return { "text:s": " ".repeat(Math.min(1000, Number(child.getAttribute?.("text:c") ?? 1))), "text:tab": "\t", "text:line-break": "\n", "office:annotation": "" }[child.nodeName] ?? words(child);
  }).join("");
  return [...node.querySelectorAll("p, h")].map(words).join("\n").trim();
}
/** What someone wrote in the margin. */
export const commentOf = (node) => ({ text: plainText(node), author: kid(node, "dc:creator")?.textContent ?? "", date: kid(node, "dc:date")?.textContent ?? "" });

export const SHAPES = new Set(["draw:frame", "draw:custom-shape", "draw:rect", "draw:ellipse", "draw:circle", "draw:line",
  "draw:connector", "draw:path", "draw:polygon", "draw:polyline", "draw:regular-polygon", "draw:measure", "draw:caption", "draw:g", "draw:a", "draw:control"]);

// Symbol fonts put common bullets at private code points.
const BULLETS = { "\uf0b7": "•", "\uf0a7": "▪", "\uf0d8": "➢", "\uf0fc": "✓", "\uf0a8": "□", "\uf076": "❖", "\uf06e": "■", "\uf06c": "●", "\uf0e0": "→", "\ue00c": "✗" };

// The free fonts LibreOffice uses and the ones they were made to match.
const SAME_WIDTH = { "Liberation Sans": "Arial", "Liberation Serif": "Times New Roman", "Liberation Mono": "Courier New", Carlito: "Calibri", Caladea: "Cambria" };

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
        const name = node.getAttribute("style:name") ?? node.getAttribute("draw:name") ?? node.getAttribute("table:name");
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
    this.notes = kids(shared, "text:notes-configuration").find((node) => node.getAttribute("text:note-class") === "footnote");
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
    const shared = this.defaults.get(family) ?? (family === "presentation" ? this.defaults.get("graphic") : null);
    if (withDefault && shared) list.push(shared);
    return list;
  }

  /** Merged attributes of one kind of properties, such as "text". */
  props(chain, kind) {
    const merged = {};
    for (const node of [...chain].reverse()) {
      const element = kid(node, `style:${kind}-properties`) ?? kid(node, `loext:${kind}-properties`);
      if (!element) continue;
      const size = merged["fo:font-size"];
      // A colour and "use the window's colour" replace each other.
      if (element.hasAttribute("fo:color")) delete merged["style:use-window-font-color"];
      if (element.hasAttribute("style:use-window-font-color")) delete merged["fo:color"];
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

export function setBox(style, props) {
  for (const side of ["", "-top", "-right", "-bottom", "-left"]) {
    for (const name of ["border", "padding"]) {
      const value = props[`fo:${name}${side}`];
      if (value) style.setProperty(name + side, name === "border" ? cssLine(value) : value);
    }
  }
  if (props["fo:background-color"]) style.backgroundColor = props["fo:background-color"];
}

/** An equation of the file as MathML that the browser can draw. */
function equation(root) {
  const math = document.importNode(root, true);
  // The formula's source would be found by the search.
  for (const note of math.querySelectorAll("annotation, annotation-xml")) note.remove();
  const make = (name, text = "") => Object.assign(document.createElementNS(math.namespaceURI, name), { textContent: text });
  // Browsers no longer know this element, which older versions write.
  for (const fenced of [...math.getElementsByTagNameNS("*", "mfenced")].reverse()) {
    const row = make("mrow");
    const between = [...(fenced.getAttribute("separators") ?? ",").replace(/\s/g, "")];
    row.append(make("mo", fenced.getAttribute("open") ?? "("));
    [...fenced.children].forEach((child, index) => {
      if (index && between.length) row.append(make("mo", between[Math.min(index, between.length) - 1]));
      row.append(child);
    });
    row.append(make("mo", fenced.getAttribute("close") ?? ")"));
    fenced.replaceWith(row);
  }
  return math;
}

export class Converter {
  constructor(zip, content, styles, body) {
    this.zip = zip;
    this.styles = new Styles(content, styles);
    this.body = kid(kid(content, "office:body"), body);
    this.lists = new Map();
    this.lastList = new Map();
    this.headings = [];
    this.notes = [];
    this.comments = [];
    this.notesAtEnd = this.styles.notes?.getAttribute("text:footnotes-position") === "document";
    this.pictures = [];
    this.urls = new Map();
    this.ids = 0;
    this.controls = new Map([...content.getElementsByTagName("office:forms")].flatMap((forms) => [...forms.getElementsByTagName("*")])
      .map((control) => [control.getAttribute("xml:id") ?? control.getAttribute("form:id"), control]).filter(([id]) => id));
    // Text in the shapes of a presentation takes its style from the shape.
    this.shapeText = null;
  }

  /** Paper size and margins. */
  layoutOf(master) {
    const name = this.styles.masters.get(master)?.getAttribute("style:page-layout-name");
    const layout = this.styles.automatic.styles.get(`style:page-layout ${name}`);
    return { layout, props: this.styles.props(layout ? [layout] : [], "page-layout") };
  }

  // Text

  fontOf(props) {
    const names = ["", "-asian", "-complex"].map((script) =>
      props[`fo:font-family${script}`] ?? props[`style:font-family${script}`] ?? this.styles.fonts.get(props[`style:font-name${script}`]));
    // Presentations call nearly every font "roman", so that says nothing there.
    const generic = { roman: this.shapeText ? "sans-serif" : "serif", modern: "monospace", swiss: "sans-serif" }[props["style:font-family-generic"]];
    const list = [...new Set(names.filter(Boolean))].flatMap((name) => {
      const other = SAME_WIDTH[name.replace(/^['"]|['"]$/g, "")];
      return other ? [name, `"${other}"`] : [name];
    });
    if (generic && list.length) list.push(generic);
    return list.join(", ");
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
    else if (props["style:text-underline-style"] === "none") style.textDecorationLine = "none";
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
      case "office:annotation": {
        const mark = make("span");
        mark.id = `officeview-comment-${this.comments.length}`;
        const note = commentOf(node);
        if (note.text) this.comments.push({ ...note, page: { anchor: mark.id } });
        target.append(mark);
        break;
      }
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
    const end = node.getAttribute("text:note-class") === "endnote" || this.notesAtEnd;
    if (!end) link.dataset.note = id;
    link.style.cssText = "vertical-align: super; font-size: 58%; line-height: 0; text-decoration: none";
    target.append(link);
    this.notes.push({ id, mark: link.textContent, end, body: kid(node, "text:note-body") });
  }

  // Paragraphs and lists

  paragraph(node, out, item) {
    const element = make("p");
    const { style } = element;
    const name = node.getAttribute("text:style-name");
    const chain = [...this.styles.chain("paragraph", name), ...this.shapeStyles(item?.level)];
    const props = this.styles.props(chain, "paragraph");
    const text = this.styles.props(chain, "text");
    // Headings stand out even when the file has no style for them.
    const usual = node.nodeName === "text:h" && !name ? { "fo:font-size": "14pt", "fo:font-weight": "bold" } : { "fo:font-size": this.shapeText ? "18pt" : "12pt" };
    this.setText(style, { ...usual, ...text });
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

    if (item) this.label(element, this.shapeText && !node.textContent ? { ...item, plain: true } : item, chain[0], props);
    const before = element.childNodes.length;
    this.inline(node, element);
    // A line is as tall as the text in it, not as the paragraph's usual size.
    let runs = [...element.childNodes].slice(before);
    // Lines of a paragraph go to its runs, as a run cannot take away those around it.
    if (style.textDecorationLine && style.textDecorationLine !== "none") {
      const { textDecorationLine, textDecorationStyle, textDecorationColor } = style;
      style.textDecoration = "";
      runs = runs.map((run) => {
        let holder = run;
        if (run.nodeType === Node.TEXT_NODE) {
          holder = make("span");
          run.replaceWith(holder);
          holder.append(run);
        }
        if (holder.matches("span:not([class]), a") && !holder.style.textDecorationLine) Object.assign(holder.style, { textDecorationLine, textDecorationStyle, textDecorationColor });
        return holder;
      });
    }
    const sizes = runs.map((run) => (run.tagName === "SPAN" && run.textContent ? px(run.style.fontSize) : undefined));
    if (sizes.length && sizes.every(Boolean)) style.fontSize = `${Math.max(...sizes)}px`;
    if (!element.textContent && !element.querySelector("img, .tab, .missing, br")) element.append(make("br"));
    out.add(element, { props, master: chain[0]?.getAttribute("style:master-page-name") });
  }

  /** The styles a list level or paragraph takes from the shape around it. */
  shapeStyles(level = 0) {
    if (!this.shapeText) return [];
    const { chain } = this.shapeText;
    const outline = level > 0 && chain.map((node) => node.getAttribute("style:name")).find((name) => /outline1$/.test(name ?? ""));
    if (!outline) return chain;
    return [...chain.slice(0, chain.findIndex((node) => node.getAttribute("style:name") === outline)),
      ...this.styles.chain("presentation", outline.replace(/1$/, String(level + 1)))];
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

  label(element, item, paragraph, props) {
    const layout = kid(item.format, "style:list-level-properties");
    const alignment = kid(layout, "style:list-level-label-alignment");
    let left;
    let indent;
    if (alignment) {
      left = px(alignment.getAttribute("fo:margin-left")) ?? 0;
      indent = px(alignment.getAttribute("fo:text-indent")) ?? 0;
      // Indents set on this very paragraph win over those of the list.
      const direct = kid(paragraph, "style:paragraph-properties");
      left = px(direct?.getAttribute("fo:margin-left")) ?? left;
      indent = px(direct?.getAttribute("fo:text-indent")) ?? indent;
    } else {
      const width = px(layout?.getAttribute("text:min-label-width")) ?? 0;
      left = (px(layout?.getAttribute("text:space-before")) ?? 0) + width + (px(props["fo:margin-left"]) ?? 0);
      indent = -width;
    }
    element.style.marginLeft = `${left}px`;
    element.style.textIndent = `${indent}px`;
    let text = item.plain ? "" : this.labelText(item);
    if (!text) {
      if (item.plain) element.style.textIndent = "0";
      return;
    }
    const label = make("span", "label");
    const style = item.format.getAttribute("text:style-name");
    if (style) this.setText(label.style, this.styles.props(this.styles.chain("text", style, false), "text"));
    const own = kid(item.format, "style:text-properties");
    if (own) this.setText(label.style, Object.fromEntries([...own.attributes].map(({ name, value }) => [name, value])));
    // LibreOffice's own symbol font has a large dot, which it makes smaller.
    if (text === "●" && Number.parseFloat(label.style.fontSize) < 60 && label.style.fontSize.endsWith("%")) {
      label.style.fontSize = "";
      text = "•";
    }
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
    const all = kids(this.styles.find("text:list-style", name)
      ?? this.styles.props(this.shapeStyles(), "graphic")["text:list-style"]);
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
    } else if (node.getAttribute("text:display") !== "none" && node.getAttribute("text:is-hidden") !== "true" && !name.endsWith("-source")) {
      // Sections, tables of contents and other indexes.
      const props = this.styles.props(this.styles.chain("section", node.getAttribute("text:style-name")), "section");
      out.enter?.(props);
      this.blocks(node, out);
      out.leave?.(props);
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
    const columnCells = [];
    const visit = (parent) => {
      for (const child of parent.children) {
        if (child.nodeName === "table:table-row") rows.push(child);
        else if (child.nodeName === "table:table-column") {
          const width = this.styles.props(this.styles.chain("table-column", child.getAttribute("table:style-name")), "table-column")["style:column-width"];
          const repeat = Math.min(1000, Number(child.getAttribute("table:number-columns-repeated") ?? 1));
          for (let index = 0; index < repeat; index += 1) {
            widths.push(px(width));
            columnCells.push(child.getAttribute("table:default-cell-style-name"));
          }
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
    const template = this.styles.common.get(`table:table-template ${node.getAttribute("table:template-name")}`);
    rows.forEach((source, rowIndex) => {
      const row = make("tr");
      const rowProps = this.styles.props(this.styles.chain("table-row", source.getAttribute("table:style-name")), "table-row");
      const height = rowProps["style:row-height"] ?? rowProps["style:min-row-height"];
      if (height) row.style.height = height;
      if (source.parentElement.nodeName === "table:table-header-rows") row.dataset.heading = "";
      if (rowProps["fo:keep-together"] === "always") row.dataset.whole = "";
      if (rowProps["fo:background-color"]) row.style.backgroundColor = rowProps["fo:background-color"];
      let column = 0;
      for (const cell of kids(source)) {
        if (cell.nodeName === "table:table-cell") {
          const name = cell.getAttribute("table:style-name") ?? source.getAttribute("table:default-cell-style-name") ?? columnCells[column];
          const looks = template ? this.templateStyles(node, template, { row: rowIndex, rows: rows.length, column, columns: widths.length }) : [];
          this.cell(cell, row, [...this.styles.chain("table-cell", name), ...looks]);
        }
        column += Number(cell.getAttribute("table:number-columns-repeated") ?? 1);
      }
      body.append(row);
    });
    table.append(body);
    out.add(table, { props, master: chain[0]?.getAttribute("style:master-page-name") });
  }

  /** Table designs style the first and last lines, then every other one. */
  templateStyles(table, template, { row, rows, column, columns }) {
    const uses = (name) => table.getAttribute(`table:use-${name}-styles`) === "true";
    const places = [
      ["first-row", uses("first-row") && row === 0], ["last-row", uses("last-row") && row === rows - 1],
      ["first-column", uses("first-column") && column === 0], ["last-column", uses("last-column") && column === columns - 1],
      ["odd-rows", uses("banding-rows") && (row - (uses("first-row") ? 1 : 0)) % 2 === 0],
      ["odd-columns", uses("banding-columns") && (column - (uses("first-column") ? 1 : 0)) % 2 === 0], ["body", true],
    ];
    return places.filter(([, used]) => used).flatMap(([place]) =>
      this.styles.chain("table-cell", kid(template, `table:${place}`)?.getAttribute("table:style-name"), false));
  }

  cell(source, row, chain) {
    const cell = make("td");
    cell.colSpan = Number(source.getAttribute("table:number-columns-spanned") ?? 1);
    cell.rowSpan = Number(source.getAttribute("table:number-rows-spanned") ?? 1);
    const props = { ...this.styles.props(chain, "table-cell") };
    if (this.shapeText) {
      // Presentations keep the borders with the paragraph and the rest with the shape.
      const drawn = this.styles.props(chain, "graphic");
      const lines = this.styles.props(chain, "paragraph");
      for (const name of Object.keys(lines)) if (name.startsWith("fo:border")) props[name] = lines[name];
      Object.assign(props, drawn);
      if (drawn["draw:fill"] === "solid") props["fo:background-color"] = drawn["draw:fill-color"];
      else if (drawn["draw:fill"] && drawn["draw:fill"] !== "none") this.fill(cell, drawn, 0, 0);
    }
    setBox(cell.style, props);
    if (/^tb/.test(props["style:writing-mode"] ?? "") && !this.shapeText) cell.style.writingMode = "vertical-rl";
    if (props["style:background-image"]?.hasAttribute("xlink:href") && !this.shapeText) this.fill(cell, { "style:background-image": props["style:background-image"] });
    cell.style.verticalAlign = { middle: "middle", bottom: "bottom" }[props["style:vertical-align"] ?? props["draw:textarea-vertical-align"]] ?? "top";
    this.withStyles(chain, () => this.blocks(source, this.into(cell)));
    // The cell has the borders already.
    if (this.shapeText) for (const paragraph of cell.children) paragraph.style.border = paragraph.style.padding = "";
    row.append(cell);
  }

  // Pictures, text boxes and simple shapes

  shape(node, onPage = false) {
    if (node.nodeName === "draw:a") {
      const inner = kids(node).find((child) => SHAPES.has(child.nodeName));
      const shape = inner && this.shape(inner, onPage);
      return shape ? this.linked(shape, node.getAttribute("xlink:href")) : null;
    }
    if (node.nodeName === "draw:control" && !this.controls.has(node.getAttribute("draw:control"))) return null;
    const chain = this.shapeChain(node);
    const props = this.styles.props(chain, "graphic");
    const box = make("span");
    box.style.cssText = "display: inline-block; box-sizing: border-box; position: relative; text-indent: 0; vertical-align: bottom";
    let { x, y, width, height } = this.boxOf(node);

    if (["draw:line", "draw:connector", "draw:measure"].includes(node.nodeName)) {
      this.draw(box, this.lineOf(node, { x, y, width, height }), props, width, height);
      if (node.textContent.trim()) {
        const words = make("span", "line-text");
        this.withStyles(chain, () => this.blocks(node, { ...this.into(words), float() {} }));
        box.append(words);
      }
    } else if (node.nodeName === "draw:g") {
      const spots = kids(node).filter((child) => SHAPES.has(child.nodeName)).map((part) => ({ part, box: this.boxOf(part) }));
      if (!spots.length) return null;
      x = Math.min(...spots.map((spot) => spot.box.x ?? 0));
      y = Math.min(...spots.map((spot) => spot.box.y ?? 0));
      width = Math.max(...spots.map((spot) => (spot.box.x ?? 0) - x + (spot.box.width ?? 0)));
      height = Math.max(...spots.map((spot) => (spot.box.y ?? 0) - y + (spot.box.height ?? 0)));
      const parts = make("span");
      parts.style.cssText = `position: absolute; left: ${-x}px; top: ${-y}px`;
      for (const spot of spots) {
        const shape = this.shape(spot.part, true);
        if (shape) parts.append(shape);
      }
      box.append(parts);
    } else if (node.nodeName === "draw:control") {
      this.control(this.controls.get(node.getAttribute("draw:control")), box, chain);
    } else if (node.nodeName === "draw:frame") {
      this.frame(node, box, { chain, props, width, height });
    } else {
      const known = "draw:fill" in props || "draw:fill-color" in props || this.shapeText;
      this.drawn(node, box, { chain, props: known ? props : { ...props, "draw:fill": "solid", "draw:fill-color": "#99ccff" }, width: width ?? 0, height: height ?? 0 });
    }

    const share = node.getAttribute("style:rel-width");
    if (/^\d+%$/.test(share ?? "")) box.style.width = share;
    else if (width !== undefined) box.style.width = `${width}px`;
    const grows = kid(node, "draw:text-box") && !this.shapeText;
    if (height !== undefined) box.style[grows ? "minHeight" : "height"] = `${height}px`;
    else if (grows) box.style.minHeight = kid(node, "draw:text-box").getAttribute("fo:min-height") ?? "";
    const tall = node.getAttribute("style:rel-height");
    if (/^\d+%$/.test(tall ?? "") && (onPage || node.getAttribute("text:anchor-type") === "page")) box.style.height = tall;
    this.place(node, box, props, { x, y, width, onPage });
    this.turn(node, box, x !== undefined || y !== undefined);
    return box;
  }

  /** A field of a form as it was left: its words, choice or tick. */
  control(field, box, chain) {
    const kind = field.localName;
    const value = (name) => field.getAttribute(`form:${name}`);
    const face = make("span", `control ${kind}`);
    const words = [...field.getElementsByTagName("form:property")].find((entry) => entry.getAttribute("form:property-name") === "Text")?.getAttribute("office:string-value");
    const chosen = kids(field, "form:option").filter((option) => option.getAttribute("form:current-selected") === "true").map((option) => option.getAttribute("form:label"));
    if (kind === "checkbox" || kind === "radio") {
      const isOn = (value("current-state") ?? value("state")) === "checked" || (value("current-selected") ?? value("selected")) === "true";
      face.textContent = `${kind === "radio" ? (isOn ? "◉" : "○") : (isOn ? "☑" : "☐")} ${value("label") ?? ""}`;
    } else if (kind === "button" || kind === "fixed-text" || kind === "frame") face.textContent = value("label") ?? "";
    else if (kind === "password") face.textContent = "•".repeat(Math.min(40, (value("current-value") ?? value("value") ?? "").length));
    else face.textContent = chosen.join("\n") || (words ?? value("current-value") ?? value("value") ?? "");
    this.setText(face.style, this.styles.props(chain, "text"));
    box.append(face);
  }

  linked(shape, href) {
    const link = make("a");
    link.setAttribute("href", href ?? "");
    link.append(shape);
    return link;
  }

  shapeChain(node) { return this.styles.chain("graphic", node.getAttribute("draw:style-name")); }

  /** Position and size in pixels. Lines have ends instead. */
  boxOf(node) {
    const value = (name) => px(node.getAttribute(`svg:${name}`));
    if (value("x1") !== undefined && value("x2") !== undefined) {
      const [x1, y1, x2, y2] = ["x1", "y1", "x2", "y2"].map((name) => value(name) ?? 0);
      return { x: Math.min(x1, x2), y: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1) };
    }
    const rx = value("r") ?? value("rx");
    const ry = value("r") ?? value("ry");
    const box = { x: value("x"), y: value("y"), width: value("width") ?? (rx && rx * 2), height: value("height") ?? (ry && ry * 2) };
    if (value("cx") !== undefined && rx) box.x ??= value("cx") - rx;
    if (value("cy") !== undefined && ry) box.y ??= value("cy") - ry;
    return box;
  }

  /** `draw:transform` lists its steps in the order they happen; CSS is the other way round. */
  turn(node, box, placed) {
    const list = [...(node.getAttribute("draw:transform") ?? "").matchAll(/(\w+)\s*\(([^)]*)\)/g)];
    if (!list.length) return;
    const number = (text) => px(text) ?? (Number.parseFloat(text) || 0);
    const absolute = box.style.position === "absolute";
    const steps = list.map(([, name, inside]) => {
      const values = inside.trim().split(/[\s,]+/);
      if (name === "rotate") return `rotate(${-number(values[0])}rad)`;
      if (name === "skewX" || name === "skewY") return `${name}(${-number(values[0])}rad)`;
      if (name === "scale") return `scale(${values.map(number).join(", ")})`;
      if (name === "matrix") return `matrix(${values.map(number).join(", ")})`;
      if (name === "translate" && absolute) return `translate(${number(values[0])}px, ${number(values[1] ?? "0")}px)`;
      return "";
    });
    box.style.transform = steps.reverse().join(" ");
    if (absolute && !placed) box.style.transformOrigin = "0 0";
  }

  place(node, box, props, { x, y, width, onPage }) {
    const { style } = box;
    const anchor = node.getAttribute("text:anchor-type");
    if (onPage || anchor === "page") {
      box.place = { across: props["style:horizontal-pos"], acrossFrom: props["style:horizontal-rel"], down: props["style:vertical-pos"], downFrom: props["style:vertical-rel"] };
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
    if (horizontal === "from-left" && x > 0) {
      if (style.float === "left") style.marginLeft = `${x}px`;
      else if (width) style.marginRight = `max(0px, calc(100% - ${x + width}px))`;
    }
    if (props["style:vertical-pos"] === "from-top" && y > 4 && y <= 300) {
      // The first lines have the full width.
      style.marginTop = `${y}px`;
      style.shapeOutside = `inset(${y}px 0 0 0)`;
    }
  }

  /** A frame lists the same content in several forms, best first. */
  frame(node, box, { chain, props, width, height }) {
    if (!this.shapeText) {
      setBox(box.style, props);
      if (/^(solid|gradient|bitmap|hatch)$/.test(props["draw:fill"])) {
        box.style.backgroundColor = "";
        box.style.isolation = "isolate";
        const clear = Number.parseFloat(props["style:background-transparency"]);
        box.append(this.backdrop({ "draw:fill-color": props["fo:background-color"], ...(clear > 0 && { "draw:opacity": `${100 - clear}%` }), ...props }, width, height));
      }
    }
    const text = kid(node, "draw:text-box");
    if (text) {
      if (this.shapeText) {
        this.drawn(node, box, { chain, props: { "draw:stroke": "none", ...props }, width, height, text });
      } else {
        this.blocks(text, this.into(box));
      }
      return;
    }
    const table = kid(node, "table:table");
    if (table) {
      this.withStyles(chain, () => this.table(table, this.into(box)));
      return;
    }
    const object = kid(node, "draw:object")?.getAttribute("xlink:href");
    const images = kids(node, "draw:image").map((image) => image.getAttribute("xlink:href")).filter(Boolean);
    this.pictures.push(this.picture(object, images, width, height).then((picture) => {
      if (picture) {
        if (picture.className === "embedded") this.fill(box, props, width, height);
        const words = (kid(node, "svg:desc") ?? kid(node, "svg:title"))?.textContent.trim();
        if (picture.tagName === "IMG") picture.alt = words ?? "";
        const mirror = props["style:mirror"] ?? "";
        if (/^horizontal/.test(mirror)) picture.style.transform = "scaleX(-1)";
        const seen = Number.parseFloat(props["draw:image-opacity"]);
        if (seen < 100) picture.style.opacity = seen / 100;
        box.append(this.cropped(picture, props["fo:clip"], width, height));
        return;
      }
      box.classList.add("missing");
      box.textContent = "×";
    }));
  }

  /** `rect(top, right, bottom, left)` cuts off that much of the picture's own size. */
  cropped(picture, clip, width, height) {
    const cuts = /^rect\(([^)]*)\)$/.exec(clip ?? "")?.[1].trim().split(/[\s,]+/).map((value) => px(value) ?? 0);
    if (!cuts?.some(Boolean) || !picture.naturalWidth || !width || !height) return picture;
    const [top, right, bottom, left] = cuts;
    const [across, down] = [picture.naturalWidth - left - right, picture.naturalHeight - top - bottom];
    if (!(across > 0 && down > 0)) return picture;
    const [scaleX, scaleY] = [width / across, height / down];
    const holder = make("span");
    holder.style.cssText = "display: block; overflow: hidden; width: 100%; height: 100%";
    picture.style.cssText += `; max-width: none; width: ${picture.naturalWidth * scaleX}px; height: ${picture.naturalHeight * scaleY}px; margin: ${-top * scaleY}px 0 0 ${-left * scaleX}px`;
    holder.append(picture);
    return holder;
  }

  async picture(object, images, width, height) {
    let content;
    if (object) {
      const folder = object.replace(/^\.\/|\/$/g, "");
      const source = await this.zip.file(`${folder}/content.xml`)?.async("string");
      const root = source && new DOMParser().parseFromString(source.replace(/^\ufeff/, ""), "application/xml").documentElement;
      if (root?.localName === "math") return equation(root);
      content = root && { folder, content: root };
      const chart = root?.getElementsByTagName("chart:chart").length ? chartPicture(root, width, height) : null;
      if (chart) return chart;
    }
    for (const href of images) {
      const url = await this.pictureUrl(href);
      if (!url) continue;
      const image = make("img");
      image.src = url;
      image.style.cssText = "width: 100%; height: 100%; display: block";
      try {
        await image.decode();
        return image;
      } catch { /* Damaged: the next form may be fine. */ }
    }
    return content ? embeddedPicture(Converter, { ...content, zip: this.zip, read, width, height }).catch((error) => {
      console.warn("An embedded document could not be drawn", error);
      return null;
    }) : null;
  }

  /** Only pictures inside the file have an address. */
  pictureUrl(href) {
    if (!this.urls.has(href)) {
      this.urls.set(href, (async () => {
        const bytes = await this.zip.file(href.replace(/^\.\//, ""))?.async("uint8array");
        if (bytes && isMetafile(bytes)) return metafileUrl(bytes);
        const png = bytes && isTiff(bytes) && await tiffToPng(bytes);
        if (png) return URL.createObjectURL(new Blob([png], { type: "image/png" }));
        const type = bytes && imageType(bytes);
        const clear = type === "image/bmp" && await withMask(bytes);
        if (clear) return URL.createObjectURL(clear);
        return type ? URL.createObjectURL(new Blob([bytes], { type })) : null;
      })());
    }
    return this.urls.get(href);
  }

  named = (kind, name) => this.styles.common.get(`draw:${kind} ${name}`);

  /** Colour, gradient, hatch or picture behind an element. */
  fill(element, props, width, height) {
    const css = fillCss(props, this.named);
    let { picture } = css;
    delete css.picture;
    // Older files name the picture beside the other settings.
    const old = props["draw:fill"] ? null : props["style:background-image"];
    if (old?.getAttribute("xlink:href")) {
      picture = old.getAttribute("xlink:href");
      const repeat = old.getAttribute("style:repeat") ?? "repeat";
      if (repeat === "stretch") css.backgroundSize = "100% 100%";
      else [css.backgroundRepeat, css.backgroundPosition] = [repeat, old.getAttribute("style:position") ?? (repeat === "repeat" ? "0 0" : "center")];
    }
    Object.assign(element.style, css);
    const isPicture = props["draw:fill"] === "bitmap" || picture;
    if (isPicture) {
      this.pictures.push(Promise.resolve(picture && this.pictureUrl(picture)).then((url) => {
        if (url) element.style.backgroundImage = `url("${url}")`;
        else element.style.backgroundColor = props["draw:fill-color"] ?? "";
      }));
    }
  }

  /** The same in a layer of its own, so that it can be seen through without the words. */
  backdrop(props, width, height) {
    const layer = make("span", "backdrop");
    this.fill(layer, props, width, height);
    return layer;
  }

  /** Draws outlines: a filled layer for each part, and the lines above them. */
  draw(box, parts, props, width, height) {
    const mirror = [props["draw:mirror-horizontal"] === "true" ? "scaleX(-1)" : "", props["draw:mirror-vertical"] === "true" ? "scaleY(-1)" : ""].join(" ").trim();
    const layers = make("span");
    layers.style.cssText = `position: absolute; inset: 0; ${mirror && `transform: ${mirror}`}`;
    const filled = props["draw:fill"] ? props["draw:fill"] !== "none" : Boolean(props["draw:fill-color"]);
    for (const { d, shade } of filled ? parts.filter((part) => part.fill) : []) {
      const layer = make("span");
      layer.style.cssText = "position: absolute; inset: 0";
      this.fill(layer, props, width, height);
      layer.style.clipPath = `path(evenodd, "${d}")`;
      layers.append(layer);
      if (shade) {
        const tint = layer.cloneNode(false);
        tint.style.background = `rgb(${shade > 0 ? "255 255 255" : "0 0 0"} / ${Math.abs(shade)})`;
        layers.append(tint);
      }
    }
    const stroke = this.strokes(parts.filter((part) => part.stroke), props);
    if (stroke) layers.append(stroke);
    if (props["draw:shadow"] === "visible" && layers.childElementCount) {
      const seen = Number.parseFloat(props["draw:shadow-opacity"] ?? "100") / 100;
      const color = `color-mix(in srgb, ${props["draw:shadow-color"] ?? "#808080"} ${seen * 100}%, transparent)`;
      layers.style.filter = `drop-shadow(${px(props["draw:shadow-offset-x"]) ?? 0}px ${px(props["draw:shadow-offset-y"]) ?? 0}px ${px(props["loext:shadow-blur"]) ?? 0}px ${color})`;
    }
    if (layers.childElementCount) box.append(layers);
  }

  strokes(parts, props) {
    if (props["draw:stroke"] === "none" || !parts.length) return null;
    const wide = Math.max(0.75, px(props["svg:stroke-width"]) ?? 0.75);
    const color = props["svg:stroke-color"] ?? "#000";
    const svg = drawing("svg", { style: "position: absolute; inset: 0; width: max(1px, 100%); height: max(1px, 100%); overflow: visible", fill: "none", stroke: color, "stroke-width": wide });
    if (props["svg:stroke-opacity"]) svg.setAttribute("stroke-opacity", Number.parseFloat(props["svg:stroke-opacity"]) / 100);
    svg.setAttribute("stroke-linejoin", { miter: "miter", bevel: "bevel" }[props["draw:stroke-linejoin"]] ?? "round");
    svg.setAttribute("stroke-linecap", props["svg:stroke-linecap"] ?? "butt");
    if (props["draw:stroke"] === "dash") svg.setAttribute("stroke-dasharray", this.dashes(props["draw:stroke-dash"], wide));
    const ends = ["start", "end"].map((side) => this.marker(side, props, wide, color));
    svg.append(...ends.filter(Boolean));
    for (const { d } of parts) {
      const path = drawing("path", { d });
      ends.forEach((marker, index) => { if (marker && !/Z\s*$/i.test(d)) path.setAttribute(`marker-${index ? "end" : "start"}`, `url(#${marker.id})`); });
      svg.append(path);
    }
    return svg;
  }

  dashes(name, wide) {
    const dash = this.styles.common.get(`draw:stroke-dash ${name}`);
    const size = (text, usual) => (/%$/.test(text ?? "") ? (Number.parseFloat(text) / 100) * wide : px(text)) || usual;
    const gap = size(dash?.getAttribute("draw:distance"), wide * 3);
    const list = [];
    for (const kind of ["dots1", "dots2"]) {
      const count = Math.min(10, Number(dash?.getAttribute(`draw:${kind}`) ?? 0));
      for (let index = 0; index < count; index += 1) list.push(size(dash.getAttribute(`draw:${kind}-length`), wide), gap);
    }
    return (list.length ? list : [wide * 4, wide * 3]).join(" ");
  }

  /** Arrow heads point up in the file, with their tip on the end of the line. */
  marker(side, props, wide, color) {
    const source = this.styles.common.get(`draw:marker ${props[`draw:marker-${side}`]}`);
    const d = source?.getAttribute("svg:d");
    if (!d) return null;
    const [left, top, across, down] = numbers(source.getAttribute("svg:viewBox"));
    if (!(across > 0 && down > 0)) return null;
    const size = px(props[`draw:marker-${side}-width`]) ?? wide * 3;
    const middle = props[`draw:marker-${side}-center`] === "true" ? down / 2 : 0;
    const marker = drawing("marker", { id: `officeview-marker-${this.ids++}`, markerUnits: "userSpaceOnUse", markerWidth: 1, markerHeight: 1, orient: "auto-start-reverse", overflow: "visible" });
    marker.append(drawing("path", { d, fill: color, stroke: "none", transform: `rotate(90) scale(${size / across}) translate(${-(left + across / 2)} ${-(top + middle)})` }));
    return marker;
  }

  /** Shapes with an outline: rectangles, ellipses, polygons and custom shapes. */
  drawn(node, box, { chain, props, width = 0, height = 0, text = node }) {
    const { parts, area, own } = this.outline(node, width, height);
    const isBent = kid(node, "draw:enhanced-geometry")?.getAttribute("draw:text-path") === "true";
    if (!isBent) this.draw(box, parts, { ...props, ...own }, width, height);
    const inner = make("span", "shape-text");
    const [left, top, right, bottom] = area ?? [0, 0, width, height];
    const middle = { middle: "center", bottom: "end" }[props["draw:textarea-vertical-align"]] ?? "start";
    inner.style.cssText = `left: ${left}px; top: ${top}px; width: ${right - left}px; height: ${bottom - top}px; justify-content: ${middle}`;
    if (this.shapeText) setBox(inner.style, Object.fromEntries(Object.entries(props).filter(([name]) => name.startsWith("fo:padding"))));
    // Frames only stay on one line when they may grow sideways.
    if (props["fo:wrap-option"] === "no-wrap" && (text === node || props["draw:auto-grow-width"] === "true")) {
      inner.classList.add("one-line");
      inner.style.alignItems = { left: "start", right: "end" }[props["draw:textarea-horizontal-align"]] ?? "center";
    }
    if (props["style:shrink-to-fit"] === "true" || props["draw:fit-to-size"] === "shrink-to-fit") inner.classList.add("shrink");
    const words = make("span");
    const columns = Number(props["style:columns"]?.getAttribute("fo:column-count") ?? 1);
    if (columns > 1) {
      words.className = "columns";
      words.style.columnCount = columns;
      words.style.columnGap = props["style:columns"].getAttribute("fo:column-gap") ?? "0";
    }
    this.withStyles(chain, () => this.blocks(text, { ...this.into(words), float() {} }));
    inner.append(words);
    if (isBent) {
      inner.classList.remove("shrink");
      inner.dataset.bend = JSON.stringify({ paths: parts.flatMap(({ d }) => d.match(/M[^M]+/g) ?? []), w: width, h: height, isFitted: true, ...this.letterPaint(props) });
      const { picture } = fillCss(props, this.named);
      if (picture) this.pictures.push(this.pictureUrl(picture).then((url) => { if (url) inner.dataset.letters = url; }));
    }
    if (words.childElementCount) box.append(inner);
  }

  /** Bent words have the fill and the lines of their shape. */
  letterPaint(props) {
    const source = props["draw:fill"] === "gradient" && this.styles.common.get(`draw:gradient ${props["draw:fill-gradient-name"]}`);
    const ends = !source ? [] : ["start", "end"].map((side) => source.getAttribute(`draw:${side}-color`));
    const isDrawn = (props["draw:stroke"] ?? "solid") !== "none";
    return {
      fill: props["draw:fill"] === "none" ? "none" : props["draw:fill-color"] ?? "#729fcf", stops: ends.length && ends.every(Boolean) ? { list: [[0, ends[0]], [100, ends[1]]] } : undefined,
      stroke: isDrawn ? props["svg:stroke-color"] ?? "#3465a4" : undefined, strokeWidth: isDrawn ? Math.max(0.5, px(props["svg:stroke-width"]) || 0) : undefined,
    };
  }

  /** Text inside takes its style from `chain`, in presentations. */
  withStyles(chain, fill) {
    const before = this.shapeText;
    if (before) this.shapeText = { chain };
    fill();
    this.shapeText = before;
  }

  outline(node, width, height) {
    const solid = (d) => ({ parts: [{ d, fill: true, stroke: true, shade: 0 }] });
    const viewBox = numbers(node.getAttribute("svg:viewBox"));
    const geometry = kid(node, "draw:enhanced-geometry");
    if (geometry) {
      const value = (name) => geometry.getAttribute(`draw:${name}`);
      const { parts, text } = shapeOutline({
        path: value("enhanced-path"),
        equations: new Map(kids(geometry, "draw:equation").map((item) => [item.getAttribute("draw:name"), item.getAttribute("draw:formula") ?? ""])),
        modifiers: numbers(value("modifiers")),
        viewBox: numbers(geometry.getAttribute("svg:viewBox") ?? "0 0 21600 21600"),
        type: value("type") ?? "",
        stretchX: Number(value("path-stretchpoint-x") ?? 0),
        stretchY: Number(value("path-stretchpoint-y") ?? 0),
        textAreas: value("text-areas"),
      }, width, height);
      const own = { "draw:mirror-horizontal": value("mirror-horizontal"), "draw:mirror-vertical": value("mirror-vertical") };
      return { parts, area: text, own };
    }
    const d = node.getAttribute("svg:d");
    if (d) return { parts: [{ d: fitPath(d, viewBox, width, height), fill: /z\s*$/i.test(d), stroke: true, shade: 0 }] };
    const points = numbers(node.getAttribute("draw:points"));
    if (points.length > 3) {
      const path = `M${points.join(" ")}${node.nodeName === "draw:polyline" ? "" : "Z"}`;
      return { parts: [{ d: fitPath(path, viewBox, width, height), fill: node.nodeName !== "draw:polyline", stroke: true, shade: 0 }] };
    }
    if (node.nodeName === "draw:regular-polygon") {
      const count = Math.min(200, Math.max(3, Number(node.getAttribute("draw:corners") ?? 3)));
      const star = node.getAttribute("draw:concave") === "true";
      const inward = 1 - Number.parseFloat(node.getAttribute("draw:sharpness") ?? "50") / 100;
      const total = star ? count * 2 : count;
      const corners = Array.from({ length: total }, (_, index) => {
        const reach = star && index % 2 ? inward : 1;
        const angle = (index / total) * Math.PI * 2;
        return `${(width / 2) * (1 + reach * Math.sin(angle))} ${(height / 2) * (1 - reach * Math.cos(angle))}`;
      });
      return solid(`M${corners.join("L")}Z`);
    }
    if (node.nodeName === "draw:ellipse" || node.nodeName === "draw:circle") {
      const kind = node.getAttribute("draw:kind") ?? "full";
      // Angles run the other way round here than in custom shapes.
      const [from, to] = ["draw:end-angle", "draw:start-angle"].map((name) => -Number.parseFloat(node.getAttribute(name) ?? "0"));
      const angles = kind === "full" ? "0 360" : `${from} ${to}`;
      const close = { full: "Z", section: "L 1 1 Z", cut: "Z" }[kind] ?? "F";
      return shapeOutline({ path: `U 1 1 1 1 ${angles} ${close} N`, viewBox: [0, 0, 2, 2] }, width, height);
    }
    const round = Math.min(px(node.getAttribute("draw:corner-radius")) ?? 0, width / 2, height / 2);
    if (round > 0) {
      const arc = (x, y) => `A${round} ${round} 0 0 1 ${x} ${y}`;
      return solid(`M${round} 0H${width - round}${arc(width, round)}V${height - round}${arc(width - round, height)}H${round}${arc(0, height - round)}V${round}${arc(round, 0)}Z`);
    }
    return solid(`M0 0H${width}V${height}H0Z`);
  }

  lineOf(node, { x, y, width, height }) {
    const box = numbers(node.getAttribute("svg:viewBox"));
    const drawn = node.getAttribute("svg:d");
    const [x1, y1, x2, y2] = ["x1", "y1", "x2", "y2"].map((name, index) => (px(node.getAttribute(`svg:${name}`)) ?? 0) - (index % 2 ? y ?? 0 : x ?? 0));
    const straight = `M${x1} ${y1}L${x2} ${y2}`;
    if (!drawn || box.length < 4) return [{ d: straight, fill: false, stroke: true }];
    // Connectors draw in hundredths of a millimetre from their first end.
    const unit = 96 / 2540;
    const path = fitPath(drawn, [0, 0, 1, 1], unit, unit);
    const start = /^M\s*(-?[\d.]+)[\s,]*(-?[\d.]+)/i.exec(path);
    if (!start) return [{ d: straight, fill: false, stroke: true }];
    return [{ d: fitPath(path, [Number(start[1]) - x1, Number(start[2]) - y1, 1, 1], 1, 1), fill: false, stroke: true }];
  }
}

const numbers = (text) => (text?.match(/-?\d*\.?\d+(?:e[-+]?\d+)?/gi) ?? []).map(Number);

function drawing(name, attributes) {
  const element = document.createElementNS("http://www.w3.org/2000/svg", name);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
  return element;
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

const MASK = [0x62, 0x19, 0x09, 0x25, 0x01, 0x02, 0xb2, 0xac, 0x02];

/** LibreOffice adds a second bitmap to a BMP, which is white where the first is clear. */
async function withMask(bytes) {
  const start = bytes.findIndex((byte, at) => byte === MASK[0] && MASK.every((part, index) => bytes[at + index] === part));
  if (start < 0) return null;
  try {
    const [picture, mask] = await Promise.all([bytes, bytes.subarray(start + MASK.length)].map((part) => createImageBitmap(new Blob([part], { type: "image/bmp" }))));
    const canvas = new OffscreenCanvas(picture.width, picture.height);
    const context = canvas.getContext("2d");
    const pixels = (source) => {
      context.drawImage(source, 0, 0, picture.width, picture.height);
      return context.getImageData(0, 0, picture.width, picture.height);
    };
    const covers = pixels(mask).data;
    const result = pixels(picture);
    for (let index = 0; index < covers.length; index += 4) result.data[index + 3] = 255 - covers[index];
    context.putImageData(result, 0, 0);
    return await canvas.convertToBlob();
  } catch {
    return null;
  }
}

async function read(zip, name) {
  const text = await zip.file(name)?.async("string");
  if (!text) return null;
  const root = new DOMParser().parseFromString(text.replace(/^\ufeff/, ""), "application/xml");
  if (root.querySelector("parsererror")) throw problem("damaged");
  return root.documentElement;
}

/** Bends the words that follow a curve, once they are in the page. */
export async function bendWords(root) {
  for (const node of root.querySelectorAll("[data-bend]")) {
    const picture = node.dataset.letters && await pictureData(node.dataset.letters);
    bendText(node, { ...JSON.parse(node.dataset.bend), picture });
  }
}

/** Opens the parts every OpenDocument file has. */
export async function openPackage(bytes) {
  const zip = await JSZip.loadAsync(bytes);
  if ((await zip.file("META-INF/manifest.xml")?.async("string"))?.includes(":encryption-data")) throw problem("encryptedOffice");
  return [zip, await read(zip, "content.xml"), await read(zip, "styles.xml")];
}

function chartPicture(root, width, height) {
  try {
    const model = readOdfChart(root);
    if (!model?.groups.length) return null;
    const image = make("img");
    image.src = URL.createObjectURL(new Blob([chartToSvg(model, width || 480, height || 270)], { type: "image/svg+xml" }));
    image.style.cssText = "width: 100%; height: 100%; display: block";
    return image;
  } catch (error) {
    // The picture saved with the chart is still there.
    console.warn("A chart could not be drawn", error);
    return null;
  }
}
