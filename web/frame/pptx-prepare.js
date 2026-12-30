// Pictures of presentations that the renderer does not know: Windows drawings
// (WMF and EMF), and those of objects embedded by older versions of PowerPoint,
// which are named only in a drawing of its own beside the slide. Charts get the
// titles that PowerPoint makes up, and the fill of their background. Bent words,
// upright words in tables, repeated pictures and backgrounds inside charts are
// only marked here, and drawn by pptx-looks.js.
import JSZip from "jszip";
import { metafileToSvg } from "./metafile.js";
import { isTiff, tiffToPng } from "./tiff.js";
import { settingsOf } from "./word-art.js";

const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PACKAGE = "http://schemas.openxmlformats.org/package/2006/relationships";
const SLIDE = "http://schemas.openxmlformats.org/presentationml/2006/main";
const CHART = "http://schemas.openxmlformats.org/drawingml/2006/chart";
const DRAWING = "http://schemas.openxmlformats.org/drawingml/2006/main";
const FOREIGN = /(\bTarget\s*=\s*["'])([^"']+\.(?:wmf|emf|tiff?))(?=["'])/gi;

const parse = (text) => {
  const file = new DOMParser().parseFromString(text.replace(/^\ufeff/, ""), "application/xml");
  return file.querySelector("parsererror") ? null : file;
};
const write = (file) => new XMLSerializer().serializeToString(file);
const elements = (node, name) => [...node.getElementsByTagNameNS("*", name)];
const nameOf = (path) => path.split(/[\\/]/).at(-1);

/** Objects without a picture: `<p:oleObj>` with the number of a shape in the drawing for older versions. */
async function addPictures(files, read) {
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

/** The fill behind the bars is one colour for the renderer. Others get a colour that says which one they are. */
function markPlots(files, path, file, plots) {
  const holder = child(file.documentElement, "chart", "plotArea", "spPr");
  const fill = [...holder?.children ?? []].find((node) => /^(blip|grad|patt)Fill$/.test(node.localName));
  if (!fill || plots.length > 255) return false;
  const rels = parse(files.chartRels?.get(path.replace(/([^/]+)$/, "_rels/$1.rels")) ?? "");
  const id = elements(fill, "blip")[0]?.getAttributeNS(REL, "embed");
  const target = id && [...rels?.documentElement.children ?? []].find((link) => link.getAttribute("Id") === id)?.getAttribute("Target");
  const color = `01fe${plots.length.toString(16).padStart(2, "0")}`;
  plots.push({ color: `#${color}`, fill, target });
  const [solid, value] = [file.createElementNS(DRAWING, "a:solidFill"), file.createElementNS(DRAWING, "a:srgbClr")];
  value.setAttribute("val", color);
  solid.append(value);
  fill.replaceWith(solid);
  return true;
}

function prepareCharts(files, plots) {
  const filled = new Map();
  for (const [path, text] of files.charts) {
    const file = parse(text);
    if (!file) continue;
    if ([nameChart(file), markPlots(files, path, file, plots)].some(Boolean)) files.charts.set(path, write(file));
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

const relsOf = (path) => path.replace(/([^/]+)$/, "_rels/$1.rels");

/** What the renderer reads differently from PowerPoint, put in words that it knows. */
function settle(files) {
  // The renderer would break lines inside of words.
  const whole = (text) => text.replace(/ eaLnBrk="(?:0|false)"/g, "");
  files.presentation = whole(files.presentation ?? "");
  // Table styles may name a fill of the theme without the element that the renderer looks for.
  files.tableStyles = files.tableStyles?.replace(/(<\/a:tcBdr>|<a:tcBdr\s*\/>)\s*(<a:fillRef\b[\s\S]*?<\/a:fillRef>)/g, "$1<a:fill>$2</a:fill>");
  // Text boxes take their usual style from the presentation, not from the master.
  if (/<p:defaultTextStyle>[\s\S]*?<a:lvl1pPr/.test(files.presentation)) {
    for (const [path, text] of files.slideMasters) files.slideMasters.set(path, text.replace(/<p:otherStyle>[\s\S]*?<\/p:otherStyle>/, ""));
  }
  const own = (text) => /<a:overrideClrMapping\b[^>]*?(?:\/>|>[\s\S]*?<\/a:overrideClrMapping>)/.exec(text ?? "")?.[0];
  for (const [path, text] of files.slides) {
    // A slide that names no colours of its own has those of its layout.
    const layout = /slideLayouts\/([^"'/]+\.xml)/.exec(files.slideRels.get(relsOf(path)) ?? "")?.[1];
    const colors = layout && !own(text) && own(files.slideLayouts.get(`ppt/slideLayouts/${layout}`));
    if (colors) files.slides.set(path, text.replace(/<a:masterClrMapping\s*(?:\/>|>\s*<\/a:masterClrMapping>)/, colors));
  }
  for (const parts of [files.slides, files.slideLayouts, files.slideMasters]) {
    for (const [path, text] of parts) {
      parts.set(path, whole(text)
        // Darker and lighter as in old versions: of the colour as it is written.
        .replace(/<a:gamma\s*\/>\s*<a:(shade|tint) val="(\d+)"\s*\/>\s*<a:invGamma\s*\/>/g, (all, kind, share) =>
          ["red", "green", "blue"].map((part) => `<a:${part}Mod val="${share}"/>${kind === "tint" ? `<a:${part}Off val="${100000 - share}"/>` : ""}`).join("")));
    }
  }
}

/** Pictures in diagrams are named beside the drawing of the diagram, where the renderer does not look. */
async function addDiagramPictures(files, read) {
  const links = new Map();
  for (const [path, text] of files.diagramDrawings) {
    if (!/\/drawing\d*\.xml$/.test(path) || !/\br:embed=/.test(text)) continue;
    const rels = await read(relsOf(path));
    if (!rels) continue;
    const name = `officeview-${nameOf(path).replace(/\W/g, "")}-`;
    files.diagramDrawings.set(path, text.replace(/\br:embed="([^"]+)"/g, `r:embed="${name}$1"`));
    links.set(nameOf(path), [...rels.documentElement.children].filter((link) => /\/image$/.test(link.getAttribute("Type"))).map((link) => {
      link.setAttribute("Id", name + link.getAttribute("Id"));
      return link;
    }));
  }
  if (!links.size) return;
  for (const [path, text] of files.slideRels) {
    const used = [...text.matchAll(/diagrams\/(drawing\d*\.xml)/g)].flatMap(([, name]) => links.get(name) ?? []);
    const rels = used.length && parse(text);
    if (!rels) continue;
    rels.documentElement.append(...used.map((link) => rels.importNode(link, true)));
    files.slideRels.set(path, write(rels));
  }
}

/** Repeated and see-through pictures in shapes get a place far outside, which says which one they are. */
function markFills(files, fills) {
  for (const parts of [files.slides, files.slideLayouts, files.slideMasters, files.diagramDrawings]) {
    for (const [path, text] of parts) {
      if (!text.includes("<a:blipFill")) continue;
      const part = parse(text);
      let changed = false;
      for (const fill of part ? elements(part, "blipFill") : []) {
        const [tile, blip] = [child(fill, "tile"), child(fill, "blip")];
        const seen = Number(child(blip, "alphaModFix")?.getAttribute("amt") ?? 100000) / 100000;
        const shape = fill.parentElement;
        if (shape.localName !== "spPr") continue;
        // The renderer draws no picture in a placeholder that leaves its outline to the layout.
        if (![...shape.children].some((node) => /Geom$/.test(node.localName))) {
          const outline = part.createElementNS(DRAWING, "a:prstGeom");
          outline.setAttribute("prst", "rect");
          fill.before(outline);
          changed = true;
        }
        if (!tile && seen === 1) continue;
        const number = (from, name, usual) => Number(from?.getAttribute(name) ?? usual);
        const edges = child(fill, "stretch", "fillRect");
        fills.push(tile ? { seen, x: number(tile, "tx", 0) / 9525, y: number(tile, "ty", 0) / 9525, across: number(tile, "sx", 100000) / 100000, down: number(tile, "sy", 100000) / 100000, corner: tile.getAttribute("algn") ?? "tl" }
          : { seen, edges: ["l", "t", "r", "b"].map((side) => number(edges, side, 0) / 100000) });
        const [stretch, place] = [part.createElementNS(DRAWING, "a:stretch"), part.createElementNS(DRAWING, "a:fillRect")];
        place.setAttribute("l", String(-1e8 * fills.length));
        stretch.append(place);
        for (const old of [tile, child(fill, "stretch")]) old?.remove();
        fill.append(stretch);
        changed = true;
      }
      if (changed) parts.set(path, write(part));
    }
  }
}

/** Bent words are marked with their number between two signs that no text has. */
function markWords(files, words) {
  for (const parts of [files.slides, files.slideLayouts, files.slideMasters]) {
    for (const [path, text] of parts) {
      if (!text.includes("prstTxWarp") && !/<a:tcPr\b[^>]* vert="/.test(text)) continue;
      const part = parse(text);
      let changed = false;
      const mark = (run, word) => {
        const [sign, letters] = [part.createElementNS(DRAWING, "a:r"), part.createElementNS(DRAWING, "a:t")];
        letters.textContent = `\ue0fe${words.length}\ue0ff`;
        sign.append(letters);
        run.before(sign);
        words.push(word);
        changed = true;
      };
      for (const cell of part ? elements(part, "tcPr") : []) {
        const upright = cell.getAttribute("vert");
        const first = upright && upright !== "horz" && elements(cell.parentElement, "r")[0];
        if (first) mark(first, { upright });
      }
      for (const form of part ? elements(part, "prstTxWarp") : []) {
        const name = form.getAttribute("prst");
        const first = elements(form.closest("txBody") ?? form, "r").find((run) => child(run, "t")?.textContent.trim());
        if (name === "textNoShape" || !first) continue;
        mark(first, { name, settings: settingsOf(form) });
        // The renderer has two simple curves of its own.
        form.remove();
      }
      if (changed) parts.set(path, write(part));
    }
  }
}

/** Draws Windows drawings and turns TIFF pictures into PNG. Those that cannot be read stay as they are, and the renderer says so. */
async function drawForeign(files) {
  const drawn = new Map();
  for (const links of [files.slideRels, files.slideLayoutRels, files.slideMasterRels]) {
    for (const [path, text] of links) {
      for (const [, , target] of text.matchAll(FOREIGN)) {
        if (drawn.has(target)) continue;
        drawn.set(target, "");
        const found = await files.mediaResolver?.resolve(target);
        const png = found && isTiff(found.data) && await tiffToPng(found.data);
        const svg = found && !png && metafileToSvg(found.data);
        if (!png && !svg) continue;
        const ending = png ? ".png" : ".svg";
        files.media.set(found.mediaPath + ending, png || new TextEncoder().encode(svg));
        drawn.set(target, ending);
      }
      links.set(path, text.replace(FOREIGN, (whole, start, target) => `${start}${target}${drawn.get(target) ?? ""}`));
    }
  }
}

/** Changes the parts the renderer has read, and gives what is left to draw, and `read` for other parts. Anything that goes wrong leaves them as they were. */
export async function preparePptx(files, bytes) {
  let archive;
  const read = async (path) => {
    archive ??= await JSZip.loadAsync(bytes);
    const text = await archive.file(path)?.async("string");
    return text ? parse(text) : null;
  };
  const left = { words: [], plots: [], fills: [], read };
  const steps = [
    () => settle(files), () => addPictures(files, read), () => addDiagramPictures(files, read), () => prepareCharts(files, left.plots),
    () => markWords(files, left.words), () => markFills(files, left.fills), () => drawForeign(files),
  ];
  for (const step of steps) {
    try {
      await step();
    } catch (error) {
      console.warn("A part of the presentation could not be prepared", error);
    }
  }
  return left;
}
