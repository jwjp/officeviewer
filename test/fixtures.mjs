// Small documents made on the fly, so no third-party files are in the repository.
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import JSZip from "jszip";

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PACKAGE_REL = "http://schemas.openxmlformats.org/package/2006/relationships";

const zip = (files) => {
  const archive = new JSZip();
  for (const [name, body] of Object.entries(files)) archive.file(name, body);
  return archive.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
};
const relationships = (items) =>
  `${XML}<Relationships xmlns="${PACKAGE_REL}">${items.map(([id, type, target, mode]) =>
    `<Relationship Id="${id}" Type="${REL}/${type}" Target="${target}"${mode ? ` TargetMode="${mode}"` : ""}/>`).join("")}</Relationships>`;
const contentTypes = (overrides) =>
  `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/><Default Extension="html" ContentType="text/html"/>' +
  overrides.map(([part, type]) => `<Override PartName="${part}" ContentType="application/vnd.openxmlformats-officedocument.${type}+xml"/>`).join("") +
  "</Types>";

export function makePdf(texts) {
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  const kids = [];
  texts.forEach((text, index) => {
    const content = `BT /F1 24 Tf 72 700 Td (${text}) Tj ET`;
    objects.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
    const stream = objects.length;
    const link = `<< /Type /Annot /Subtype /Link /Rect [72 600 272 640] /Border [0 0 0] /A << /S /URI /URI (https://example.com/page${index + 1}) >> >>`;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${stream} 0 R /Resources << /Font << /F1 3 0 R >> >> /Annots [${link}] >>`);
    kids.push(`${objects.length} 0 R`);
  });
  objects[1] = `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${kids.length} >>`;
  let body = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const at = body.length;
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return at;
  });
  const start = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  body += offsets.map((at) => `${String(at).padStart(10, "0")} 00000 n \n`).join("");
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return Buffer.from(body, "latin1");
}

/** Holds a heading, a link, a page break, an outside image and an HTML part with a script. */
export function makeDocx() {
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const run = (text) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
  return zip({
    "[Content_Types].xml": contentTypes([
      ["/word/document.xml", "wordprocessingml.document.main"], ["/word/styles.xml", "wordprocessingml.styles"],
    ]),
    "_rels/.rels": relationships([["rId1", "officeDocument", "word/document.xml"]]),
    "word/_rels/document.xml.rels": relationships([
      ["rId1", "styles", "styles.xml"],
      ["rId2", "hyperlink", "https://example.com/docx", "External"],
      ["rId3", "aFChunk", "evil.html"],
      ["rId4", "image", "https://tracker.example/pixel.png", "External"],
    ]),
    "word/evil.html": "<script>parent.parent.postMessage({ event: 'link', value: { url: 'https://evil.example' } }, '*')</script>",
    "word/styles.xml": `${XML}<w:styles xmlns:w="${w}"><w:style w:type="paragraph" w:styleId="1"><w:name w:val="heading 1"/></w:style></w:styles>`,
    "word/document.xml": `${XML}<w:document xmlns:w="${w}" xmlns:r="${REL}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>` +
      `<w:p><w:pPr><w:pStyle w:val="1"/></w:pPr>${run("첫 번째 제목")}</w:p>` +
      `<w:p>${run("나누어진 ")}${run("한글")}${run(" 문장")}</w:p>` +
      `<w:p><w:hyperlink r:id="rId2">${run("example link")}</w:hyperlink></w:p>` +
      `<w:p><w:r><w:drawing><wp:inline><wp:extent cx="952500" cy="952500"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:blipFill><a:blip r:link="rId4" r:embed="rId4"/></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="952500" cy="952500"/></a:xfrm></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>` +
      '<w:altChunk r:id="rId3"/><w:p><w:r><w:br w:type="page"/></w:r></w:p>' +
      `<w:p>${run("둘째 쪽 한글 문장")}</w:p>` +
      '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>',
  });
}

/** Like a Google Docs export: many paragraphs and a long table, no page breaks. */
export function makeLongDocx(paragraphs, rows, lines = 0) {
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const line = (text) => `<w:p><w:pPr><w:spacing w:before="120" w:after="240"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const list = (make, count) => Array.from({ length: count }, (_, index) => make(index + 1)).join("");
  return zip({
    "[Content_Types].xml": contentTypes([["/word/document.xml", "wordprocessingml.document.main"]]),
    "_rels/.rels": relationships([["rId1", "officeDocument", "word/document.xml"]]),
    "word/document.xml": `${XML}<w:document xmlns:w="${w}"><w:body>${list((n) => line(`Paragraph ${n}.`), paragraphs)}` +
      `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>${list((n) => `<w:tr><w:tc>${line(`Row ${n}.`)}</w:tc></w:tr>`, rows)}</w:tbl><w:p><w:r>${list((n) => `<w:t>Line ${n}.</w:t><w:br/>`, lines)}<w:t>${"wrapped words ".repeat(lines * 8)}</w:t></w:r></w:p>${line("The end.")}` +
      '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>',
  });
}

export function makePptx(texts) {
  const p = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';
  const tree = (shapes) => `<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${shapes}</p:spTree></p:cSld>`;
  const shape = (text) =>
    '<p:sp><p:nvSpPr><p:cNvPr id="2" name="Text"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="914400" y="914400"/><a:ext cx="6096000" cy="914400"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>' +
    `<p:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="2800"/><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`;
  const files = {
    "[Content_Types].xml": contentTypes([
      ["/ppt/presentation.xml", "presentationml.presentation.main"],
      ["/ppt/slideMasters/slideMaster1.xml", "presentationml.slideMaster"],
      ["/ppt/slideLayouts/slideLayout1.xml", "presentationml.slideLayout"],
      ...texts.map((_, index) => [`/ppt/slides/slide${index + 1}.xml`, "presentationml.slide"]),
    ]),
    "_rels/.rels": relationships([["rId1", "officeDocument", "ppt/presentation.xml"]]),
    "ppt/presentation.xml": `${XML}<p:presentation ${p} xmlns:r="${REL}"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId100"/></p:sldMasterIdLst><p:sldIdLst>${texts.map((_, index) => `<p:sldId id="${256 + index}" r:id="rId${index + 1}"/>`).join("")}</p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`,
    "ppt/_rels/presentation.xml.rels": relationships([
      ["rId100", "slideMaster", "slideMasters/slideMaster1.xml"],
      ...texts.map((_, index) => [`rId${index + 1}`, "slide", `slides/slide${index + 1}.xml`]),
    ]),
    "ppt/slideMasters/slideMaster1.xml": `${XML}<p:sldMaster ${p} xmlns:r="${REL}">${tree("")}<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>`,
    "ppt/slideMasters/_rels/slideMaster1.xml.rels": relationships([["rId1", "slideLayout", "../slideLayouts/slideLayout1.xml"]]),
    "ppt/slideLayouts/slideLayout1.xml": `${XML}<p:sldLayout ${p}>${tree("")}</p:sldLayout>`,
    "ppt/slideLayouts/_rels/slideLayout1.xml.rels": relationships([["rId1", "slideMaster", "../slideMasters/slideMaster1.xml"]]),
  };
  texts.forEach((text, index) => {
    files[`ppt/slides/slide${index + 1}.xml`] = `${XML}<p:sld ${p}>${tree(shape(text))}</p:sld>`;
    files[`ppt/slides/_rels/slide${index + 1}.xml.rels`] = relationships([["rId1", "slideLayout", "../slideLayouts/slideLayout1.xml"]]);
  });
  return zip(files);
}

let engine = null;
export async function makeHwp(text, { format = "hwp", password } = {}) {
  engine ??= (async () => {
    globalThis.measureTextWidth ??= (font, value) => value.length * 10;
    const rhwp = await import("@rhwp/core");
    const wasm = createRequire(import.meta.url).resolve("@rhwp/core").replace(/rhwp\.js$/, "rhwp_bg.wasm");
    await rhwp.default({ module_or_path: await readFile(wasm) });
    return rhwp;
  })();
  const { HwpDocument } = await engine;
  const doc = HwpDocument.createEmpty();
  try {
    doc.insertText(0, 0, 0, text);
    const bytes = password ? doc.exportHwpWithPassword(password) : format === "hwpx" ? doc.exportHwpx() : doc.exportHwp();
    return Buffer.from(bytes);
  } finally {
    doc.free();
  }
}

export const makeZip = zip;
