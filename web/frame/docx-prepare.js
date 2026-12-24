// Word documents hold charts and Windows drawings the renderer does not know.
// They are drawn here and put in the place of ordinary pictures first.
import { chartToSvg } from "./chart.js";
import { metafileToSvg } from "./metafile.js";
import { formatValue } from "./number-format.js";
import { readOoxmlChart, themeColors } from "./ooxml-chart.js";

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

/** Changes the opened package and says whether it did. Anything that goes wrong leaves the document as it was. */
export async function prepareDocx(archive) {
  const read = async (path) => {
    const text = await archive.file(path)?.async("string");
    return text ? parse(text) : null;
  };
  const drawings = archive.file(/\.(emf|wmf)$/i);
  const charts = archive.file(/^word\/charts\/[^/]+\.xml$/i);
  const types = drawings.length + charts.length ? await read("[Content_Types].xml") : null;
  if (!types) return false;
  const drawn = new Map();

  await Promise.all(drawings.map(async (entry) => {
    const svg = metafileToSvg(await entry.async("uint8array"));
    if (svg) drawn.set(entry.name, svg);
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

  for (const [path, svg] of drawn) {
    archive.file(path, svg);
    const type = types.createElementNS(TYPES, "Override");
    type.setAttribute("PartName", path);
    type.setAttribute("ContentType", "image/svg+xml");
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
