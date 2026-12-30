// Word documents hold charts and Windows drawings the renderer does not know.
// They are drawn here and put in the place of ordinary pictures first.
// Equations, marks of notes, column breaks and settings of table rows get a
// bookmark, which the renderer turns into an empty element that can be found afterwards.
import { chartToSvg } from "./chart.js";
import { hasShapes, takeShapes } from "./docx-shapes.js";
import { hasTabs, TabStops } from "./docx-tabs.js";
import { mathToMarkup } from "./math.js";
import { metafileToSvg } from "./metafile.js";
import { isTiff, tiffToPng } from "./tiff.js";
import { formatValue } from "./number-format.js";
import { themeColors } from "./drawing-ml.js";
import { readOoxmlChart } from "./ooxml-chart.js";
import { hasPageFields, markPageFields, markSections } from "./page-fields.js";

const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PACKAGE = "http://schemas.openxmlformats.org/package/2006/relationships";
const DRAWING = "http://schemas.openxmlformats.org/drawingml/2006/main";
const PICTURE = "http://schemas.openxmlformats.org/drawingml/2006/picture";
const TYPES = "http://schemas.openxmlformats.org/package/2006/content-types";

const parse = (text) => {
  const file = new DOMParser().parseFromString(text.replace(/^\ufeff/, ""), "application/xml");
  return file.querySelector("parsererror") ? null : file;
};
const write = (file) => new XMLSerializer().serializeToString(file);
const relsOf = (path) => path.replace(/([^/]+)$/, "_rels/$1.rels");
const resolve = (from, target) => {
  const parts = target.startsWith("/") ? [] : from.split("/").slice(0, -1);
  for (const part of target.replace(/^\//, "").split("/")) {
    if (part === "..") parts.pop();
    else if (part !== ".") parts.push(part);
  }
  return parts.join("/");
};

const WORD = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const elements = (node, name) => [...node.getElementsByTagNameNS("*", name)];
const attribute = (node, name) => [...(node?.attributes ?? [])].find((entry) => entry.localName === name)?.value;

/** An equation as plain nodes for math.js. */
function readMath(element) {
  const node = { name: element.localName, text: attribute(element, "val") ?? "", children: [] };
  if (node.name !== "r") {
    for (const entry of element.children) node.children.push(readMath(entry));
    return node;
  }
  const looks = [];
  for (const entry of element.children) {
    if (entry.localName === "t") node.text += entry.textContent;
    else if (entry.localName === "br") node.name = "br";
    else if (entry.localName !== "rPr") continue;
    // A run has settings of the equation and settings of Word under one name.
    else if (entry.namespaceURI === WORD) {
      const color = attribute(elements(entry, "color")[0], "val");
      if (/^[\da-f]{6}$/i.test(color ?? "")) looks.push(`color: #${color}`);
      node.size = Number(attribute(elements(entry, "sz")[0], "val")) || undefined;
    } else node.children.push(readMath(entry));
  }
  node.look = looks.join("; ");
  return node;
}

const sizeIn = (node) => node.size ?? node.children.map(sizeIn).find(Boolean);

/** The renderer gives all columns one width. Every paragraph says which columns it is in. */
function markWidths(part, place, widths) {
  const body = elements(part, "body")[0];
  let texts = [];
  for (const node of body?.children ?? []) {
    if (node.localName === "p") texts.push(node);
    const columns = elements(node.localName === "sectPr" ? node : elements(node, "sectPr")[0] ?? node, "cols")[0];
    if (!columns && node.localName !== "sectPr" && !elements(node, "sectPr").length) continue;
    const sizes = [...columns?.children ?? []].filter((child) => child.localName === "col")
      .map((child) => [(Number(attribute(child, "w")) || 0) / 15, (Number(attribute(child, "space")) || 0) / 15]);
    if (sizes.length > 1 && /^(0|false|off)$/.test(attribute(columns, "equalWidth") ?? "") && sizes.every(([width]) => width > 0)) {
      sizes.at(-1)[1] = 0;
      for (const text of texts) {
        const mark = place("widths");
        widths.set(mark.getAttributeNS(WORD, "name"), JSON.stringify(sizes));
        text.append(mark);
      }
    }
    texts = [];
  }
}

/**
 * The renderer starts a new page for a section only when its paper differs.
 * Word says where pages started, other apps leave it to the kind of section.
 */
function breakSections(part) {
  const sections = elements(part, "sectPr").filter((section) => ["body", "pPr"].includes(section.parentNode.localName));
  const paper = (section) => ["w", "h", "orient"].map((name) => attribute(elements(section, "pgSz")[0], name)).join();
  sections.slice(0, -1).forEach((section, index) => {
    const next = sections[index + 1];
    const kind = attribute([...next.children].find((child) => child.localName === "type"), "val") ?? "nextPage";
    const last = section.closest("p");
    if (!last || !["nextPage", "oddPage", "evenPage"].includes(kind) || paper(section) !== paper(next)) return;
    const [run, end] = ["w:r", "w:br"].map((name) => part.createElementNS(WORD, name));
    end.setAttributeNS(WORD, "w:type", "page");
    run.append(end);
    last.append(run);
  });
}

/** Pictures without a file in the document. The renderer fails on some of them and asks for "null" for others. */
const isEmpty = (picture) => !attribute(elements(picture, "blip")[0], "embed") || !elements(picture, "spPr").length;
const mayHaveEmpty = (text) => (text.match(/<(?:\w+:)?pic[\s>]/g)?.length ?? 0) > (text.match(/<(?:\w+:)?blip\s[^>]*\bembed="[^"]/g)?.length ?? 0);

// Word for Mac stores PDF pictures with a usual picture as the fallback.
const PDF_PICTURE = /nvPicPr>\s*<(?:\w+:)?AlternateContent\b/;

function useFallback(picture) {
  for (const choice of [...picture.children].filter((child) => child.localName === "AlternateContent")) {
    choice.replaceWith(...[...choice.children].find((child) => child.localName === "Fallback")?.childNodes ?? []);
  }
}

const mayHaveControls = (text) => /<(?:\w+:)?sdt[\s>]/.test(text) && /<(?:\w+:)?(?:tbl|txbxContent)[\s>]/.test(text);

/** The renderer leaves out content controls between the rows, between the cells and in the cells of a table. */
function openControls(part) {
  for (const control of elements(part, "sdt")) {
    if (!["tbl", "tr", "tc"].includes(control.parentNode.localName)) continue;
    control.replaceWith(...[...control.children].find((child) => child.localName === "sdtContent")?.childNodes ?? []);
  }
}

/** Boxes to tick in forms are only a setting of a field, which the renderer leaves out. */
function showCheckBoxes(part) {
  for (const box of elements(part, "checkBox")) {
    const run = box.closest("r");
    if (box.parentNode.localName !== "ffData" || !run) continue;
    const state = elements(box, "checked")[0] ?? elements(box, "default")[0];
    const isOn = state && !/^(0|false|off)$/.test(state.getAttributeNS(WORD, "val") ?? "1");
    const text = part.createElementNS(WORD, "w:t");
    text.textContent = isOn ? "\u2612" : "\u2610";
    const shown = part.createElementNS(WORD, "w:r");
    const look = [...run.children].find((child) => child.localName === "rPr");
    shown.append(...(look ? [look.cloneNode(true)] : []), text);
    run.after(shown);
  }
}

/** What others wrote in the margin, by number. */
async function readComments(read) {
  const part = await read("word/comments.xml");
  const words = (paragraph) => elements(paragraph, "*").map((node) => ({ t: node.textContent, tab: "\t", br: "\n" })[node.localName] ?? "").join("");
  return new Map((part ? elements(part, "comment") : []).map((note) => [attribute(note, "id"), {
    text: elements(note, "p").map(words).join("\n").trim(), author: attribute(note, "author") ?? "",
    // Word writes the time of its own clock, and a sign for another one.
    date: (attribute(note, "date") ?? "").replace(/Z$/, ""),
  }]));
}

/** Leaves places in the main text, headers and notes. Returns the markup for each place. */
async function markPlaces(archive) {
  const places = { math: new Map(), alt: new Map(), widths: new Map(), fields: new Map(), sections: new Map(), tabs: new Map(), shapes: new Map(), notes: [], changed: false };
  let count = 0;
  const texts = new Map();
  for (const entry of archive.file(/^word\/(document|header|footer|footnotes|endnotes)\d*\.xml$/i)) texts.set(entry, await entry.async("string"));
  const numbered = [...texts.values()].some(hasPageFields);
  const read = async (path) => parse(await archive.file(path)?.async("string") ?? "");
  const theme = [...texts.values()].some(hasShapes) ? themeColors(await read(archive.file(/^word\/theme\/theme\d*\.xml$/i)[0]?.name ?? "")) : null;
  const stops = [...texts.values()].some(hasTabs) ? new TabStops(await read("word/styles.xml"), await read("word/settings.xml")) : null;
  if (stops) places.tabDistance = stops.distance;
  for (const [entry, text] of texts) {
    const counts = (numbered && (hasPageFields(text) || (/document\d*\.xml$/i.test(entry.name) && (text.includes("pgNumType") || text.split("sectPr").length > 3)))) || text.includes("pgBorders");
    const breaks = /document\d*\.xml$/i.test(entry.name) && !text.includes("lastRenderedPageBreak") && text.split("<w:sectPr").length > 2;
    if (!breaks && !counts && !mayHaveControls(text) && !text.includes("checkBox") && !hasShapes(text) && !hasTabs(text) && !PDF_PICTURE.test(text) && !mayHaveEmpty(text) && !/<(?:\w+:)?(?:oMath|footnoteReference|endnoteReference|commentReference)\b|type="column"|descr="[^"]|<(?:\w+:)?(?:tblHeader|cantSplit)\b|equalWidth="(?:0|false|off)"/.test(text)) continue;
    const part = parse(text);
    if (!part) continue;
    const place = (kind) => {
      const mark = part.createElementNS(WORD, "w:bookmarkStart");
      count += 1;
      mark.setAttributeNS(WORD, "w:id", `officeview-${count}`);
      mark.setAttributeNS(WORD, "w:name", `officeview-${kind}-${count}`);
      return mark;
    };
    const mark = (kind, known) => (value) => {
      const own = place(kind);
      known.set(own.getAttributeNS(WORD, "name"), value);
      return own;
    };
    // Before the shapes, whose text gets paragraphs of its own for a while.
    if (counts && /document\d*\.xml$/i.test(entry.name)) markSections(part, mark("section", places.sections));
    if (hasShapes(text)) takeShapes(part, theme, (kind, value) => mark(kind, places.shapes)(value));
    if (mayHaveControls(text)) openControls(part);
    if (text.includes("checkBox")) showCheckBoxes(part);
    if (hasTabs(text)) stops.markIn(part, mark("tabs", places.tabs));
    if (counts) markPageFields(part, mark("field", places.fields));
    for (const picture of elements(part, "pic")) {
      useFallback(picture);
      if (isEmpty(picture)) picture.remove();
    }
    for (const equation of elements(part, "oMath")) {
      const own = equation.parentNode.localName === "oMathPara" ? equation.parentNode : null;
      const node = readMath(equation);
      const size = sizeIn(node);
      const mark = place("math");
      const block = own ? attribute(elements(own, "jc")[0], "val") ?? "center" : null;
      places.math.set(mark.getAttributeNS(WORD, "name"), mathToMarkup(node, { block, size: size ? `${size / 2}pt` : "" }));
      if (own) own.before(mark);
      else equation.replaceWith(mark);
    }
    for (const own of elements(part, "oMathPara")) own.remove();
    for (const drawing of elements(part, "docPr")) {
      const words = drawing.getAttribute("descr")?.trim();
      const run = words && drawing.closest("r");
      if (!run) continue;
      const mark = place("alt");
      places.alt.set(mark.getAttributeNS(WORD, "name"), words);
      run.before(mark);
    }
    // The renderer raises these marks itself, and lists a note twice when the run does so too.
    for (const note of [...elements(part, "footnoteReference"), ...elements(part, "endnoteReference")]) {
      for (const raised of elements(note.parentNode, "vertAlign")) raised.remove();
    }
    if (/document\d*\.xml$/i.test(entry.name)) {
      const marks = elements(part, "commentReference");
      const comments = marks.length ? await readComments(read) : null;
      for (const sign of marks) {
        const run = sign.closest("r");
        const note = comments.get(attribute(sign, "id"));
        if (!run || !note?.text) continue;
        const mark = place("comment");
        run.before(mark);
        places.notes.push({ ...note, page: { anchor: mark.getAttributeNS(WORD, "name") } });
      }
      for (const note of elements(part, "footnoteReference")) note.closest("r")?.before(place("note"));
      for (const [name, kind] of [["tblHeader", "head"], ["cantSplit", "whole"]]) {
        for (const setting of elements(part, name)) {
          const row = setting.closest("tr");
          const first = row && [...row.children].find((child) => child.localName === "tc");
          const text = first && [...first.children].find((child) => child.localName === "p");
          if (text && !/^(0|false|off)$/.test(attribute(setting, "val") ?? "")) text.append(place(kind));
        }
      }
      markWidths(part, place, places.widths);
      if (breaks) breakSections(part);
      for (const end of elements(part, "br")) if (attribute(end, "type") === "column") end.closest("r")?.before(place("column"));
    }
    archive.file(entry.name, write(part));
    places.changed = true;
  }
  return places;
}

/**
 * Changes the opened package. Says whether it did, and gives the equations,
 * the descriptions of pictures, the widths of columns, the page numbers,
 * the numbering of sections, the tab stops and the shapes by the name of their place, and the comments. Anything that goes wrong leaves the document as it was.
 */
export async function prepareDocx(archive) {
  let places = { math: new Map(), alt: new Map(), widths: new Map(), fields: new Map(), sections: new Map(), tabs: new Map(), shapes: new Map(), notes: [], changed: false };
  try {
    places = await markPlaces(archive);
  } catch (error) {
    console.warn("Equations could not be read", error);
  }
  const drawn = await drawPictures(archive);
  return { ...places, changed: places.changed || drawn };
}

async function drawPictures(archive) {
  const read = async (path) => {
    const text = await archive.file(path)?.async("string");
    return text ? parse(text) : null;
  };
  const drawings = archive.file(/\.(emf|wmf|tiff?)$/i);
  const charts = archive.file(/^word\/charts\/[^/]+\.xml$/i);
  const types = drawings.length + charts.length ? await read("[Content_Types].xml") : null;
  if (!types) return false;
  const drawn = new Map();

  await Promise.all(drawings.map(async (entry) => {
    const bytes = await entry.async("uint8array");
    const picture = isTiff(bytes) ? await tiffToPng(bytes) : metafileToSvg(bytes);
    if (picture) drawn.set(entry.name, picture);
  }));

  if (charts.length) {
    const theme = themeColors(await read(archive.file(/^word\/theme\/theme\d*\.xml$/i)[0]?.name ?? ""));
    const parts = archive.file(/^word\/(document|header|footer|footnotes|endnotes)\d*\.xml$/i);
    const links = (await Promise.all(parts.map((entry) => replaceCharts(archive, entry.name, theme, read)))).flat();
    // The renderer looks up pictures in notes in the main part.
    const main = relsOf(parts.find((entry) => /document\d*\.xml$/i.test(entry.name))?.name ?? "word/document.xml");
    const rels = links.length ? await read(main) : null;
    if (rels) {
      const known = new Set([...rels.documentElement.children].map((entry) => entry.getAttribute("Id")));
      rels.documentElement.append(...links.filter((link) => !known.has(link.getAttribute("Id"))).map((link) => rels.importNode(link, true)));
      archive.file(main, write(rels));
    }
  }

  for (const [path, picture] of drawn) {
    archive.file(path, picture);
    const type = types.createElementNS(TYPES, "Override");
    type.setAttribute("PartName", path);
    type.setAttribute("ContentType", typeof picture === "string" ? "image/svg+xml" : "image/png");
    // The renderer takes the first entry that fits.
    types.documentElement.prepend(type);
  }
  const usual = types.createElementNS(TYPES, "Default");
  usual.setAttribute("Extension", "officeview.svg");
  usual.setAttribute("ContentType", "image/svg+xml");
  types.documentElement.prepend(usual);
  archive.file("[Content_Types].xml", write(types));
  return true;
}

async function replaceCharts(archive, path, theme, read) {
  const [part, rels] = await Promise.all([read(path), read(relsOf(path))]);
  if (!part || !rels) return [];
  const targets = new Map([...rels.documentElement.children].map((entry) => [entry.getAttribute("Id"), entry.getAttribute("Target")]));
  const links = [];
  for (const chart of [...part.getElementsByTagNameNS("*", "chart")]) {
    const target = targets.get(chart.getAttributeNS(REL, "id"));
    const data = chart.parentNode;
    const holder = chart.closest("inline, anchor");
    const size = holder && [...holder.children].find((child) => child.localName === "extent");
    if (!target || data.localName !== "graphicData" || !size) continue;
    const [cx, cy] = [Number(size.getAttribute("cx")), Number(size.getAttribute("cy"))];
    try {
      const source = await read(resolve(path, target));
      const model = source && readOoxmlChart(source.documentElement, theme, formatValue);
      if (!model?.groups.length) continue;
      const id = `${path.replace(/\W/g, "-")}-${links.length + 1}`;
      const name = `${id}.officeview.svg`;
      archive.file(`word/${name}`, chartToSvg(model, cx / 9525, cy / 9525));
      const link = rels.createElementNS(PACKAGE, "Relationship");
      for (const [key, value] of [["Id", id], ["Type", `${REL}/image`], ["Target", name]]) link.setAttribute(key, value);
      rels.documentElement.append(link);
      links.push(link);
      data.replaceChildren(picture(part, id, cx, cy));
    } catch (error) {
      console.warn("A chart could not be drawn", error);
    }
  }
  if (!links.length) return links;
  archive.file(path, write(part));
  archive.file(relsOf(path), write(rels));
  return links;
}

function picture(file, id, cx, cy) {
  const make = (space, name, attributes = {}, ...children) => {
    const node = file.createElementNS(space, name);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    node.append(...children);
    return node;
  };
  const blip = make(DRAWING, "a:blip");
  blip.setAttributeNS(REL, "r:embed", id);
  return make(PICTURE, "pic:pic", {},
    make(PICTURE, "pic:blipFill", {}, blip),
    make(PICTURE, "pic:spPr", {}, make(DRAWING, "a:xfrm", {}, make(DRAWING, "a:off", { x: 0, y: 0 }), make(DRAWING, "a:ext", { cx, cy }))));
}
