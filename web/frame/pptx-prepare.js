// Pictures of presentations that the renderer does not know: Windows drawings
// (WMF and EMF), and those of objects embedded by older versions of PowerPoint,
// which are named only in a drawing of its own beside the slide.
import JSZip from "jszip";
import { metafileToSvg } from "./metafile.js";

const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PACKAGE = "http://schemas.openxmlformats.org/package/2006/relationships";
const SLIDE = "http://schemas.openxmlformats.org/presentationml/2006/main";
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
    await drawMetafiles(files);
  } catch (error) {
    console.warn("Pictures could not be drawn", error);
  }
}
