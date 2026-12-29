// Pictures of presentations that the renderer does not know: Windows drawings
// (WMF and EMF), and those of objects embedded by older versions of PowerPoint,
// which are named only in a drawing of its own beside the slide. Charts get the
// titles that PowerPoint makes up, and the fill of their background.
import JSZip from "jszip";
import { metafileToSvg } from "./metafile.js";

const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PACKAGE = "http://schemas.openxmlformats.org/package/2006/relationships";
const SLIDE = "http://schemas.openxmlformats.org/presentationml/2006/main";
const CHART = "http://schemas.openxmlformats.org/drawingml/2006/chart";
const DRAWING = "http://schemas.openxmlformats.org/drawingml/2006/main";
const METAFILE = /(\bTarget\s*=\s*["'])([^"']+\.(?:wmf|emf))(?=["'])/gi;

const parse = (text) => {
  const file = new DOMParser().parseFromString(text.replace(/^\ufeff/, ""), "application/xml");
  return file.querySelector("parsererror") ? null : file;
};
const write = (file) => new XMLSerializer().serializeToString(file);
const elements = (node, name) => [...node.getElementsByTagNameNS("*", name)];
const nameOf = (path) => path.split(/[\\/]/).at(-1);

/** Objects without a picture: `<p:oleObj>` with the number of a shape in the drawing for older versions. */
async function addPictures(files, bytes) {
  let archive;
  const read = async (path) => {
    archive ??= await JSZip.loadAsync(bytes);
    const text = await archive.file(path)?.async("string");
    return text ? parse(text) : null;
  };
  for (const [path, text] of files.slides) {
    if (!text.includes("oleObj")) continue;
    const slide = parse(text);
    const relsPath = path.replace(/([^/]+)$/, "_rels/$1.rels");
    const rels = parse(files.slideRels.get(relsPath) ?? "");
    const objects = slide ? elements(slide, "oleObj").filter((object) => object.getAttribute("spid") && !elements(object, "pic").length && !object.closest("AlternateContent")) : [];
    const old = rels && [...rels.documentElement.children].find((link) => /\/vmlDrawing$/.test(link.getAttribute("Type")));
    if (!objects.length || !old) continue;
    const name = nameOf(old.getAttribute("Target"));
    const [shapes, targets] = [await read(`ppt/drawings/${name}`), await read(`ppt/drawings/_rels/${name}.rels`)];
    if (!shapes || !targets) continue;
    let changed = false;
    objects.forEach((object, index) => {
      const shape = elements(shapes, "shape").find((entry) => entry.getAttribute("id") === object.getAttribute("spid"));
      const image = shape && elements(shape, "imagedata")[0];
      const id = image && [...image.attributes].find((entry) => entry.localName === "relid")?.value;
      const target = id && [...targets.documentElement.children].find((link) => link.getAttribute("Id") === id)?.getAttribute("Target");
      const frame = object.closest("graphicFrame");
      const place = frame && [...frame.children].find((child) => child.localName === "xfrm");
      if (!target || !place) return;
      const own = `officeview${index + 1}`;
      const link = rels.createElementNS(PACKAGE, "Relationship");
      for (const [key, value] of [["Id", own], ["Type", `${REL}/image`], ["Target", target]]) link.setAttribute(key, value);
      rels.documentElement.append(link);
      const make = (space, tag, ...children) => {
        const node = slide.createElementNS(space, tag);
        node.append(...children);
        return node;
      };
      const [blip, area, outline] = [make(DRAWING, "a:blip"), make(DRAWING, "a:xfrm"), make(DRAWING, "a:prstGeom", make(DRAWING, "a:avLst"))];
      blip.setAttributeNS(REL, "r:embed", own);
      area.append(...[...place.children].map((child) => child.cloneNode(true)));
      outline.setAttribute("prst", "rect");
      const label = make(SLIDE, "p:cNvPr");
      label.setAttribute("id", "0");
      label.setAttribute("name", "");
      object.append(make(SLIDE, "p:pic", make(SLIDE, "p:nvPicPr", label, make(SLIDE, "p:cNvPicPr"), make(SLIDE, "p:nvPr")),
        make(SLIDE, "p:blipFill", blip, make(DRAWING, "a:stretch", make(DRAWING, "a:fillRect"))), make(SLIDE, "p:spPr", area, outline)));
      changed = true;
    });
    if (!changed) continue;
    files.slides.set(path, write(slide));
    files.slideRels.set(relsPath, write(rels));
  }
}

const child = (node, ...names) => names.reduce((from, name) => [...from?.children ?? []].find((entry) => entry.localName === name), node);

/** A title without words takes the name of the only series. */
function nameChart(file) {
  const chart = child(file.documentElement, "chart");
  const title = child(chart, "title");
  if (!title || child(title, "tx") || /^(1|true)$/.test(child(chart, "autoTitleDeleted")?.getAttribute("val") ?? "")) return false;
  const series = elements(chart, "ser");
  const name = series.length === 1 && child(series[0], "tx") && elements(child(series[0], "tx"), "v")[0]?.textContent.trim();
  const make = (space, tag, ...parts) => {
    const node = file.createElementNS(space, tag);
    node.append(...parts);
    return node;
  };
  const own = child(title, "txPr");
  const look = own && elements(own, "defRPr")[0];
  const run = make(DRAWING, "a:r", make(DRAWING, "a:t", name || "Chart Title"));
  if (look) {
    const settings = make(DRAWING, "a:rPr", ...[...look.children].map((part) => part.cloneNode(true)));
    for (const { name: key, value } of look.attributes) settings.setAttribute(key, value);
    run.prepend(settings);
  }
  title.prepend(make(CHART, "c:tx", make(CHART, "c:rich", make(DRAWING, "a:bodyPr"), make(DRAWING, "a:p", run))));
  return true;
}

/** Fills other than one colour go on a rectangle behind the chart. */
function fillCharts(files, filled) {
  for (const [path, text] of files.slides) {
    if (!text.includes("drawingml/2006/chart")) continue;
    const relsPath = path.replace(/([^/]+)$/, "_rels/$1.rels");
    const [slide, rels] = [parse(text), parse(files.slideRels.get(relsPath) ?? "")];
    if (!slide || !rels) continue;
    const links = [...rels.documentElement.children];
    let changed = false;
    for (const node of elements(slide, "chart")) {
      const id = node.getAttributeNS(REL, "id");
      const target = links.find((link) => link.getAttribute("Id") === id)?.getAttribute("Target");
      const found = target && filled.get(nameOf(target));
      const frame = node.closest("graphicFrame");
      const place = child(frame, "xfrm");
      if (!found || !place) continue;
      const make = (space, tag, ...parts) => {
        const made = slide.createElementNS(space, tag);
        made.append(...parts);
        return made;
      };
      const fill = slide.importNode(found.fill, true);
      const blip = elements(fill, "blip")[0];
      const picture = blip && [...parse(found.rels ?? "")?.documentElement.children ?? []].find((link) => link.getAttribute("Id") === blip.getAttributeNS(REL, "embed"));
      if (blip && !picture) continue;
      if (blip) {
        const own = `officeviewFill${elements(slide, "sp").length}`;
        const link = rels.createElementNS(PACKAGE, "Relationship");
        for (const [key, value] of [["Id", own], ["Type", `${REL}/image`], ["Target", picture.getAttribute("Target")]]) link.setAttribute(key, value);
        rels.documentElement.append(link);
        blip.setAttributeNS(REL, "r:embed", own);
      }
      const [label, area, outline] = [make(SLIDE, "p:cNvPr"), make(DRAWING, "a:xfrm", ...[...place.children].map((part) => part.cloneNode(true))), make(DRAWING, "a:prstGeom", make(DRAWING, "a:avLst"))];
      label.setAttribute("id", "0");
      label.setAttribute("name", "");
      outline.setAttribute("prst", "rect");
      frame.before(make(SLIDE, "p:sp", make(SLIDE, "p:nvSpPr", label, make(SLIDE, "p:cNvSpPr"), make(SLIDE, "p:nvPr")), make(SLIDE, "p:spPr", area, outline, fill, make(DRAWING, "a:ln", make(DRAWING, "a:noFill")))));
      found.isUsed = true;
      changed = true;
    }
    if (!changed) continue;
    files.slides.set(path, write(slide));
    files.slideRels.set(relsPath, write(rels));
  }
}

function prepareCharts(files) {
  const filled = new Map();
  for (const [path, text] of files.charts) {
    const file = parse(text);
    if (!file) continue;
    if (nameChart(file)) files.charts.set(path, write(file));
    const fill = [...child(file.documentElement, "spPr")?.children ?? []].find((node) => /^(blip|grad|patt)Fill$/.test(node.localName));
    if (fill) filled.set(nameOf(path), { path, file, fill, rels: files.chartRels?.get(path.replace(/([^/]+)$/, "_rels/$1.rels")) });
  }
  if (!filled.size) return;
  fillCharts(files, filled);
  for (const { path, file, fill, isUsed } of filled.values()) {
    if (!isUsed) continue;
    fill.replaceWith(file.createElementNS(DRAWING, "a:noFill"));
    files.charts.set(path, write(file));
  }
}

/** Draws Windows drawings. Those that cannot be read stay as they are, and the renderer says so. */
async function drawMetafiles(files) {
  const drawn = new Map();
  for (const links of [files.slideRels, files.slideLayoutRels, files.slideMasterRels]) {
    for (const [path, text] of links) {
      for (const [, , target] of text.matchAll(METAFILE)) {
        if (drawn.has(target)) continue;
        drawn.set(target, false);
        const found = await files.mediaResolver?.resolve(target);
        const svg = found && metafileToSvg(found.data);
        if (!svg) continue;
        files.media.set(`${found.mediaPath}.svg`, new TextEncoder().encode(svg));
        drawn.set(target, true);
      }
      links.set(path, text.replace(METAFILE, (whole, start, target) => (drawn.get(target) ? `${start}${target}.svg` : whole)));
    }
  }
}

/** Changes the parts the renderer has read. Anything that goes wrong leaves them as they were. */
export async function preparePptx(files, bytes) {
  try {
    await addPictures(files, bytes);
    prepareCharts(files);
    await drawMetafiles(files);
  } catch (error) {
    console.warn("Pictures could not be drawn", error);
  }
}
