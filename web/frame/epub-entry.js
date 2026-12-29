// Shows every chapter of a book as one sheet. Books have no pages of their own.
import JSZip from "jszip";
import { fontKey, isFontMethod, mix } from "./epub-fonts.js";
import { FlowView, problem, settle } from "./flow-view.js";
import { runFrame } from "./runtime.js";

const XLINK = "http://www.w3.org/1999/xlink";
const SVG = "image/svg+xml";
// Scripts are already blocked by the frame. The rest could load, navigate or
// restyle the frame itself.
const UNWANTED = "script, meta, base, link, style, title, iframe, frame, object, embed, applet, portal";

const parse = (text, type) => new DOMParser().parseFromString(text, type);
const byName = (root, name) => [...root.getElementsByTagNameNS("*", name)];
const isRemote = (href) => /^([a-z][a-z0-9+.-]*:|\/\/)/i.test(href);
// The frame may not load anything from the network. Leaving outside files out
// here as well means it is not even tried.
const NOTHING = "data:,";

/** Splits a reference into a path inside the book and a fragment. */
export function resolvePath(base, href) {
  const [path, fragment = ""] = href.split("#", 2);
  const decode = (text) => { try { return decodeURIComponent(text); } catch { return text; } };
  if (!path) return { path: base, id: decode(fragment) };
  const parts = path.startsWith("/") ? [] : base.split("/").slice(0, -1);
  for (const part of decode(path.split("?")[0]).split("/")) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  return { path: parts.join("/"), id: decode(fragment) };
}

class Book {
  constructor(zip) {
    this.zip = zip;
    this.urls = new Map();
    this.sheets = new Map();
    this.head = document.createElement("style");
    this.scoped = document.createElement("style");
  }

  async text(path) {
    const file = this.zip.file(path);
    if (!file) return null;
    const bytes = await file.async("uint8array");
    const label = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be"
      : /encoding=["']([\w-]+)/.exec(new TextDecoder("latin1").decode(bytes.subarray(0, 100)))?.[1];
    try {
      return new TextDecoder(label ?? "utf-8").decode(bytes);
    } catch {
      return new TextDecoder().decode(bytes);
    }
  }

  async open() {
    const container = await this.text("META-INF/container.xml");
    const root = container && byName(parse(container, "application/xml"), "rootfile")[0]?.getAttribute("full-path");
    const source = root && await this.text(root);
    if (!source) throw problem("damaged");
    const encryption = await this.text("META-INF/encryption.xml");
    const opf = parse(source, "application/xml");
    this.fontKeys = new Map();
    if (encryption) {
      const list = parse(encryption, "application/xml");
      const methodOf = (element) => element?.getAttribute("Algorithm");
      if (!byName(list, "EncryptionMethod").every((element) => isFontMethod(methodOf(element)))) throw problem("protectedBook");
      const main = opf.documentElement.getAttribute("unique-identifier");
      const ids = byName(opf, "identifier").sort((a, b) => (b.getAttribute("id") === main) - (a.getAttribute("id") === main)).map((item) => item.textContent);
      for (const part of byName(list, "EncryptedData")) {
        const path = byName(part, "CipherReference")[0]?.getAttribute("URI");
        if (path) this.fontKeys.set(resolvePath("", path).path, fontKey(methodOf(byName(part, "EncryptionMethod")[0]), ids));
      }
    }
    this.items = new Map();
    this.types = new Map();
    for (const item of byName(opf, "item")) {
      const entry = {
        path: resolvePath(root, item.getAttribute("href") ?? "").path,
        type: item.getAttribute("media-type") ?? "",
        properties: (item.getAttribute("properties") ?? "").split(/\s+/),
        fallback: item.getAttribute("fallback"),
      };
      this.items.set(item.getAttribute("id"), entry);
      this.types.set(entry.path, entry.type);
    }
    const spine = byName(opf, "spine")[0];
    const fixedBook = byName(opf, "meta").some((meta) =>
      (meta.getAttribute("property") === "rendition:layout" && meta.textContent.trim() === "pre-paginated")
      || (meta.getAttribute("name") === "fixed-layout" && meta.getAttribute("content") === "true"));
    this.chapters = byName(opf, "itemref").map((ref) => {
      let item = this.items.get(ref.getAttribute("idref"));
      for (let guard = 0; item && !/xhtml|html|svg|image\//.test(item.type) && item.fallback && guard < 9; guard += 1) {
        item = this.items.get(item.fallback);
      }
      const own = /rendition:layout-(\S+)/.exec(ref.getAttribute("properties") ?? "")?.[1];
      return item && { ...item, fixed: own ? own === "pre-paginated" : fixedBook };
    }).filter(Boolean);
    this.numbers = new Map(this.chapters.map((chapter, index) => [chapter.path, index]).reverse());
    this.ncx = this.items.get(spine?.getAttribute("toc"))?.path
      ?? [...this.items.values()].find((item) => item.type === "application/x-dtbncx+xml")?.path;
  }

  /** The bytes of a file in the book, with fonts made readable. */
  async bytes(path, file) {
    const bytes = await file.async("uint8array");
    const key = this.fontKeys.get(path);
    return key ? mix(bytes, key) : bytes;
  }

  /** A blob address for a file in the book, or null. */
  async url(path) {
    if (!this.urls.has(path)) {
      const file = this.zip.file(path);
      this.urls.set(path, file && this.bytes(path, file).then((bytes) =>
        URL.createObjectURL(new Blob([bytes], { type: this.types.get(path) ?? (/\.svg$/i.test(path) ? SVG : "") }))));
    }
    return this.urls.get(path);
  }

  /** What a reference in a chapter or stylesheet may load. */
  async resource(base, href) {
    if (/^data:/i.test(href)) return href;
    return (!isRemote(href) && await this.url(resolvePath(base, href).path)) || NOTHING;
  }

  async replaceUrls(css, base) {
    const found = new Map();
    const pattern = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"']*))\s*\)/g;
    for (const [, a, b, c] of css.matchAll(pattern)) {
      const href = (a ?? b ?? c).trim();
      if (href && !href.startsWith("#")) found.set(href, await this.resource(base, href));
    }
    return css.replace(pattern, (whole, a, b, c) => {
      const href = (a ?? b ?? c).trim();
      return found.has(href) ? `url("${found.get(href)}")` : whole;
    });
  }

  async flatten(css, base, seen) {
    let text = "";
    let at = 0;
    for (const match of css.matchAll(/@import\s+(?:url\(\s*)?["']?([^"')\s;]+)["']?\s*\)?\s*([^;]*);/g)) {
      // Only the own part: addresses that were replaced already would count as outside ones.
      text += await this.replaceUrls(css.slice(at, match.index), base);
      at = match.index + match[0].length;
      const { path } = resolvePath(base, match[1]);
      if (isRemote(match[1]) || seen.has(path)) continue;
      const inner = await this.text(path);
      if (inner === null) continue;
      const rules = await this.flatten(inner, path, new Set([...seen, path]));
      text += match[2].trim() ? `@media ${match[2]} {${rules}}` : rules;
    }
    return text + await this.replaceUrls(css.slice(at), base);
  }

  /** Adds a stylesheet that only reaches the chapters with the given class. */
  async addStyles(css, base) {
    const name = `styles-${this.sheets.size}`;
    this.sheets.set(name, true);
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(await this.flatten(css.replace(/\/\*[\s\S]*?\*\//g, ""), base, new Set([base])));
    const inside = [];
    for (const rule of sheet.cssRules) {
      if (rule instanceof CSSFontFaceRule || rule instanceof CSSKeyframesRule) this.head.append(`${rule.cssText}\n`);
      else if (rule instanceof CSSStyleRule || rule instanceof CSSGroupingRule) inside.push(rule.cssText);
    }
    this.scoped.append(`@scope (.${name}) {\n${inside.join("\n")}\n}\n`);
    return name;
  }

  linkedStyles(path) {
    this.linked ??= new Map();
    if (!this.linked.has(path)) {
      this.linked.set(path, this.text(path).then((css) => (css === null ? null : this.addStyles(css, path))));
    }
    return this.linked.get(path);
  }

  async chapter(item, index) {
    const section = document.createElement("section");
    section.className = `sheet epub ${item.fixed ? "fixed" : "flowing"}`;
    // The book's rules start here, so they cannot reach the sheet itself.
    const scope = document.createElement("book-chapter");
    section.append(scope);

    let source;
    if (/^image\/(?!svg)/.test(item.type)) {
      source = parse("<body><img></body>", "text/html");
      source.querySelector("img").setAttribute("src", item.path.split("/").at(-1));
    } else {
      const text = await this.text(item.path);
      if (text === null) return section;
      source = parse(text, item.type === SVG ? SVG : "application/xhtml+xml");
      if (source.querySelector("parsererror") && item.type !== SVG) source = parse(text, "text/html");
    }

    for (const element of source.querySelectorAll('link[rel~="stylesheet"][href], style')) {
      if (/alternate/.test(element.getAttribute("rel") ?? "")) continue;
      const href = element.getAttribute("href");
      const name = element.localName === "style" ? await this.addStyles(element.textContent, item.path)
        : isRemote(href) ? null : await this.linkedStyles(resolvePath(item.path, href).path);
      if (name) scope.classList.add(name);
    }
    if (item.fixed) this.setSize(section, source);

    for (const element of [...source.querySelectorAll(UNWANTED)]) if (element !== source.documentElement) element.remove();
    await this.connect(source, item.path);
    const html = document.importNode(source.documentElement, true);
    const body = [...html.children].find((child) => child.localName === "body") ?? html;
    for (const name of ["lang", "dir", "class"]) {
      if (html !== body && html.hasAttribute(name) && !body.hasAttribute(name)) body.setAttribute(name, html.getAttribute(name));
    }
    scope.append(body);
    section.dataset.chapter = index;
    return section;
  }

  /** Pages with a fixed layout say how large they are. */
  setSize(section, source) {
    const viewport = source.querySelector('meta[name="viewport"]')?.getAttribute("content") ?? "";
    const box = source.querySelector("svg[viewBox]")?.getAttribute("viewBox").trim().split(/[\s,]+/).map(Number);
    const width = Number.parseFloat(/width\s*=\s*([\d.]+)/.exec(viewport)?.[1]) || box?.[2] || 800;
    const height = Number.parseFloat(/height\s*=\s*([\d.]+)/.exec(viewport)?.[1]) || box?.[3] || 1100;
    section.style.cssText = `width: ${width}px; height: ${height}px; min-height: ${height}px`;
  }

  /** Points pictures, media and links at the files inside the book. */
  async connect(source, base) {
    for (const element of source.querySelectorAll("*")) {
      for (const { name } of [...element.attributes]) if (/^on/i.test(name) || name === "srcset") element.removeAttribute(name);
      const style = element.getAttribute("style");
      if (style?.includes("url(")) element.setAttribute("style", await this.replaceUrls(style, base));

      if (element.localName === "a" || element.localName === "area") {
        const href = element.getAttribute("href") ?? element.getAttributeNS(XLINK, "href");
        if (!href || isRemote(href)) continue;
        const { path, id } = resolvePath(base, href);
        element.removeAttributeNS(XLINK, "href");
        if (this.numbers.has(path)) element.setAttribute("href", `#${this.numbers.get(path)}!${encodeURIComponent(id)}`);
        else element.removeAttribute("href");
        continue;
      }
      for (const name of ["src", "poster"]) {
        const value = element.getAttribute(name);
        if (value) element.setAttribute(name, await this.resource(base, value));
      }
      if (element.localName !== "image") continue;
      const value = element.getAttribute("href") ?? element.getAttributeNS(XLINK, "href");
      if (!value) continue;
      element.removeAttributeNS(XLINK, "href");
      element.setAttribute("href", await this.resource(base, value));
    }
  }

  async outline() {
    const entries = [];
    const add = (title, href, base, level) => {
      const { path, id } = resolvePath(base, href ?? "");
      const text = title?.replace(/\s+/g, " ").trim();
      if (href && text && this.numbers.has(path)) {
        entries.push({ title: text.slice(0, 200), level, page: { anchor: `${this.numbers.get(path)}!${id}` } });
      }
    };
    const nav = [...this.items.values()].find((item) => item.properties.includes("nav"));
    if (nav) {
      const source = parse(await this.text(nav.path) ?? "", "application/xhtml+xml");
      const lists = byName(source, "nav");
      const toc = lists.find((item) => /\btoc\b/.test(item.getAttribute("epub:type") ?? "")) ?? lists[0];
      const walk = (list, level) => {
        for (const item of list.children) {
          const children = [...item.children];
          const link = children.find((child) => child.localName === "a");
          if (link) add(link.textContent, link.getAttribute("href"), nav.path, level);
          for (const child of children) if (child.localName === "ol") walk(child, level + 1);
        }
      };
      for (const child of toc?.children ?? []) if (child.localName === "ol") walk(child, 0);
    }
    if (!entries.length && this.ncx) {
      const walk = (point, level) => {
        for (const child of point.children) {
          if (child.localName !== "navPoint") continue;
          const label = [...child.children].find((item) => item.localName === "navLabel");
          const target = [...child.children].find((item) => item.localName === "content");
          add(label?.textContent, target?.getAttribute("src"), this.ncx, level);
          walk(child, level + 1);
        }
      };
      const map = byName(parse(await this.text(this.ncx) ?? "", "application/xml"), "navMap")[0];
      if (map) walk(map, 0);
    }
    return entries;
  }
}

runFrame(async (bytes, root, hooks) => {
  const book = new Book(await JSZip.loadAsync(bytes));
  await book.open();
  if (!book.chapters.length) throw problem("damaged");
  const flowing = book.chapters.some((chapter) => !chapter.fixed);
  const view = new FlowView(root, hooks, { flowing });
  view.styles.append(book.head, book.scoped);
  // The same id may be used in several chapters, so links name the chapter.
  view.anchor = (target) => {
    const [, number, id] = /^(\d+)!(.*)$/s.exec(target ?? "") ?? [];
    const section = view.sections[number];
    return (id && section?.querySelector(`[id="${CSS.escape(id)}"]`)) || section;
  };
  // Kept apart from the page until complete, so styles are applied once.
  const sheets = [];
  for (const [index, item] of book.chapters.entries()) sheets.push(await book.chapter(item, index));
  view.body.append(...sheets);
  // As in a browser, the background of the text belongs to the whole sheet.
  const colors = sheets.map((sheet) => sheet.querySelector("body") && getComputedStyle(sheet.querySelector("body")).backgroundColor);
  sheets.forEach((sheet, index) => {
    if (colors[index] && colors[index] !== "rgba(0, 0, 0, 0)") sheet.style.backgroundColor = colors[index];
  });
  await settle(view.body);
  view.start();
  return { view, outline: await book.outline() };
});
