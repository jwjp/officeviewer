// Small documents made on the fly, so no third-party files are in the repository.
import { createCipheriv, createHash, pbkdf2Sync, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { deflateRawSync } from "node:zlib";
import { argon2id } from "@noble/hashes/argon2.js";
import JSZip from "jszip";
import { fontKey, mix } from "../web/frame/epub-fonts.js";

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PACKAGE_REL = "http://schemas.openxmlformats.org/package/2006/relationships";

const zip = (files, compression = "DEFLATE") => {
  const archive = new JSZip();
  for (const [name, body] of Object.entries(files)) archive.file(name, body);
  return archive.generateAsync({ type: "nodebuffer", compression });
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

/** `about` adds a title and a date; `jump` a link on page 1 to a line on the last page; `wide` makes page 2 landscape; `note` is a comment on the last page. */
export function makePdf(texts, { about = false, jump = false, wide = false, note = "" } = {}) {
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  const kids = [];
  texts.forEach((text, index) => {
    const content = `BT /F1 24 Tf 72 700 Td (${text}) Tj ET`;
    objects.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
    const stream = objects.length;
    const link = `<< /Type /Annot /Subtype /Link /Rect [72 600 272 640] /Border [0 0 0] /A << /S /URI /URI (https://example.com/page${index + 1}) >> >>`;
    const last = 5 + 2 * (texts.length - 1);
    const inside = jump && !index ? `<< /Type /Annot /Subtype /Link /Rect [72 500 272 540] /Border [0 0 0] /Dest [${last} 0 R /XYZ 0 700 null] >>` : "";
    const box = wide && index === 1 ? "0 0 792 612" : "0 0 612 792";
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [${box}] /Contents ${stream} 0 R /Resources << /Font << /F1 3 0 R >> >> /Annots [${link}${inside}${note && index === texts.length - 1 ? `<< /Type /Annot /Subtype /Text /Rect [72 300 92 320] /Contents (${note}) /T (Ann Bee) /M (D:20260102030405Z) >>` : ""}] >>`);
    kids.push(`${objects.length} 0 R`);
  });
  objects[1] = `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${kids.length} >>`;
  if (about) objects.push("<< /Title (A plain title) /Author (Someone) /ModDate (D:20260102030405Z) >>");
  let body = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const at = body.length;
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return at;
  });
  const start = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  body += offsets.map((at) => `${String(at).padStart(10, "0")} 00000 n \n`).join("");
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R${about ? ` /Info ${objects.length} 0 R` : ""} >>\nstartxref\n${start}\n%%EOF\n`;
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
export function makeLongDocx(paragraphs, rows, lines = 0, { wide = 4000, end = "</w:document>" } = {}) {
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const line = (text) => `<w:p><w:pPr><w:spacing w:before="120" w:after="240"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const list = (make, count) => Array.from({ length: count }, (_, index) => make(index + 1)).join("");
  return zip({
    "[Content_Types].xml": contentTypes([["/word/document.xml", "wordprocessingml.document.main"]]),
    "_rels/.rels": relationships([["rId1", "officeDocument", "word/document.xml"]]),
    "word/document.xml": `${XML}<w:document xmlns:w="${w}"><w:body>${list((n) => line(`Paragraph ${n}.`), paragraphs)}` +
      `<w:tbl><w:tblPr><w:tblW w:w="${wide}" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="${wide}"/></w:tblGrid>${list((n) => `<w:tr><w:tc>${line(`Row ${n}.`)}</w:tc></w:tr>`, rows)}</w:tbl><w:p><w:r>${list((n) => `<w:t>Line ${n}.</w:t><w:br/>`, lines)}<w:t>${"wrapped words ".repeat(lines * 8)}</w:t></w:r></w:p>${line("The end.")}` +
      '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body>' + end,
  });
}

/** `chart` adds a chart with a title without words and a gradient behind it, `drawing` a Windows drawing and an object whose picture only older versions of PowerPoint name. */
export function makePptx(texts, { drawing = false, chart = false } = {}) {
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
  if (chart) {
    const [slide, rels] = ["ppt/slides/slide1.xml", "ppt/slides/_rels/slide1.xml.rels"];
    const list = (kind, value) => `<c:${kind}><c:${kind === "cat" ? "strRef" : "numRef"}><c:f>x</c:f><c:${kind === "cat" ? "str" : "num"}Cache><c:ptCount val="1"/><c:pt idx="0"><c:v>${value}</c:v></c:pt></c:${kind === "cat" ? "str" : "num"}Cache></c:${kind === "cat" ? "strRef" : "numRef"}></c:${kind}>`;
    files[slide] = files[slide].replace("<p:sld ", `<p:sld xmlns:r="${REL}" `).replace("</p:spTree>", '<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="4" name="Chart"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="914400" y="2286000"/><a:ext cx="6096000" cy="3810000"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rId5"/></a:graphicData></a:graphic></p:graphicFrame></p:spTree>');
    files[rels] = files[rels].replace("</Relationships>", `<Relationship Id="rId5" Type="${REL}/chart" Target="../charts/chart1.xml"/></Relationships>`);
    files["ppt/charts/chart1.xml"] = `${XML}<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><c:chart><c:title><c:txPr><a:bodyPr/><a:p><a:pPr><a:defRPr sz="2400" b="1"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></a:defRPr></a:pPr></a:p></c:txPr></c:title><c:autoTitleDeleted val="0"/>` +
      `<c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:order val="0"/><c:tx><c:strRef><c:f>x</c:f><c:strCache><c:pt idx="0"><c:v>Sales</c:v></c:pt></c:strCache></c:strRef></c:tx><c:spPr><a:solidFill><a:srgbClr val="0000FF"/></a:solidFill></c:spPr>${list("cat", "Q1")}${list("val", 5)}</c:ser><c:axId val="1"/><c:axId val="2"/></c:barChart><c:catAx><c:axId val="1"/><c:crossAx val="2"/></c:catAx><c:valAx><c:axId val="2"/><c:crossAx val="1"/></c:valAx></c:plotArea></c:chart>` +
      '<c:spPr><a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="FFFFCC"/></a:gs><a:gs pos="100000"><a:srgbClr val="CCFFCC"/></a:gs></a:gsLst><a:lin ang="5400000"/></a:gradFill></c:spPr></c:chartSpace>';
  }
  if (drawing) {
    const link = (id, kind, target) => `<Relationship Id="${id}" Type="${REL}/${kind}" Target="${target}"/>`;
    const frame = (x) => `<a:off x="${x}" y="2743200"/><a:ext cx="2743200" cy="1828800"/>`;
    const slide = "ppt/slides/slide1.xml";
    files[slide] = files[slide].replace("<p:sld ", `<p:sld xmlns:r="${REL}" `).replace("</p:spTree>",
      `<p:pic><p:nvPicPr><p:cNvPr id="3" name="Drawing"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm>${frame(914400)}</a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>` +
      `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="4" name="Object"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm>${frame(5486400)}</p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/presentationml/2006/ole"><p:oleObj spid="_x0000_s7" name="Slide" r:id="rId4" progId="X"><p:embed/></p:oleObj></a:graphicData></a:graphic></p:graphicFrame></p:spTree>`);
    const rels = "ppt/slides/_rels/slide1.xml.rels";
    files[rels] = files[rels].replace("</Relationships>", `${link("rId2", "image", "../media/image1.emf")}${link("rId3", "vmlDrawing", "../drawings/vmlDrawing1.vml")}${link("rId4", "oleObject", "../embeddings/oleObject1.bin")}</Relationships>`);
    files["ppt/drawings/vmlDrawing1.vml"] = '<xml xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office"><v:shape id="_x0000_s7"><v:imagedata o:relid="rId1"/></v:shape></xml>';
    files["ppt/drawings/_rels/vmlDrawing1.vml.rels"] = relationships([["rId1", "image", "../media/image2.emf"]]);
    files["ppt/embeddings/oleObject1.bin"] = "x";
    files["ppt/media/image1.emf"] = makeEmf();
    files["ppt/media/image2.emf"] = makeEmf();
  }
  return zip(files);
}

let engine = null;
export async function makeHwp(text, { format = "hwp", password, link, memo } = {}) {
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
    if (link) doc.insertHyperlinkEx(JSON.stringify({ target: { section: 0, para: 0, cellPath: [] }, ...link }));
    if (memo) doc.insertMemo(0, 0, 0, 2, JSON.stringify({ author: "Ann Bee", text: memo }));
    const bytes = password ? doc.exportHwpWithPassword(password) : format === "hwpx" ? doc.exportHwpx() : doc.exportHwp();
    return Buffer.from(bytes);
  } finally {
    doc.free();
  }
}

/** `text` paragraphs, then a numbered heading, list, table, note, tab and page break. */
export function makeOdt({ text = 0, encrypted = false, chart = false, cover = false } = {}) {
  const names = { office: "office", style: "style", text: "text", table: "table", draw: "drawing", fo: "xsl-fo-compatible", svg: "svg-compatible" };
  const ns = `${Object.entries(names).map(([key, name]) => `xmlns:${key}="urn:oasis:names:tc:opendocument:xmlns:${name}:1.0"`).join(" ")} xmlns:xlink="http://www.w3.org/1999/xlink"`;
  const level = (name, attributes) => `<text:${name} text:level="1" ${attributes}><style:list-level-properties text:min-label-width="0.5cm"/></text:${name}>`;
  const archive = {
    mimetype: "application/vnd.oasis.opendocument.text",
    "META-INF/manifest.xml": `<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0">${encrypted ? "<manifest:encryption-data/>" : ""}</manifest:manifest>`,
    "styles.xml": `<office:document-styles ${ns}><office:styles>` +
      `<text:outline-style style:name="Outline">${level("outline-level-style", 'style:num-format="1" style:num-suffix="."')}</text:outline-style>` +
      '</office:styles><office:automatic-styles><style:page-layout style:name="L"><style:page-layout-properties fo:page-width="21cm" fo:page-height="29.7cm" fo:margin="2cm"/></style:page-layout></office:automatic-styles>' +
      '<office:master-styles><style:master-page style:name="Standard" style:page-layout-name="L"><style:footer><text:p>Page <text:page-number/> of <text:page-count/></text:p></style:footer>' + (cover ? "<style:footer-first><text:p>Cover</text:p></style:footer-first>" : "") + "</style:master-page></office:master-styles></office:document-styles>",
    "content.xml": `<office:document-content ${ns}><office:automatic-styles>` +
      '<style:style style:name="Break" style:family="paragraph"><style:paragraph-properties fo:break-before="page"><style:tab-stops><style:tab-stop style:position="10cm" style:type="right"/></style:tab-stops></style:paragraph-properties></style:style>' +
      '<style:style style:name="Bold" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style>' +
      `<text:list-style style:name="List">${level("list-level-style-number", 'style:num-format="가, 나, 다, ..." style:num-suffix=")"')}</text:list-style>` +
      "</office:automatic-styles><office:body><office:text>" +
      Array.from({ length: text }, (_, index) => `<text:p>Paragraph ${index + 1}.</text:p>`).join("") +
      '<text:h text:outline-level="1">첫 제목</text:h>' +
      '<text:p>나누어진 <text:span text:style-name="Bold">한글</text:span><text:s/>문장<text:note><text:note-citation>1</text:note-citation><text:note-body><text:p>각주 내용</text:p></text:note-body></text:note></text:p>' +
      '<text:list text:style-name="List"><text:list-item><text:p>하나</text:p></text:list-item><text:list-item><text:p>둘</text:p></text:list-item></text:list>' +
      '<table:table><table:table-column table:number-columns-repeated="2"/><table:table-row><table:table-cell table:number-columns-spanned="2"><text:p>합친 칸</text:p></table:table-cell><table:covered-table-cell/></table:table-row></table:table>' +
      '<text:p><draw:frame text:anchor-type="as-char" svg:width="1cm" svg:height="1cm"><draw:image xlink:href="https://tracker.example/pixel.png"/></draw:frame></text:p>' +
      '<text:p text:style-name="Break">왼쪽<text:tab/>오른쪽</text:p>' +
      '<text:p><text:a xlink:href="https://example.com/odt">example link</text:a></text:p>' +
      (chart ? '<text:p><draw:frame text:anchor-type="as-char" svg:width="10cm" svg:height="5cm"><draw:object xlink:href="./Object 1"/></draw:frame><draw:frame text:anchor-type="as-char" svg:width="10cm" svg:height="5cm"><draw:object xlink:href="./Object 2"/></draw:frame></text:p>' : "") +
      "</office:text></office:body></office:document-content>",
  };
  if (chart) {
    const cell = (value) => (typeof value === "number" ? `<table:table-cell office:value-type="float" office:value="${value}"/>` : `<table:table-cell><text:p>${value}</text:p></table:table-cell>`);
    archive["Object 1/content.xml"] = `<office:document-content ${ns} xmlns:chart="urn:oasis:names:tc:opendocument:xmlns:chart:1.0"><office:automatic-styles>` +
      '<style:style style:name="s" style:family="chart"><style:graphic-properties draw:fill-color="#12ab34"/></style:style></office:automatic-styles><office:body><office:chart><chart:chart chart:class="chart:circle">' +
      '<chart:title><text:p>Fruit</text:p></chart:title><chart:legend chart:legend-position="end"/><chart:plot-area><chart:axis chart:dimension="x"><chart:categories table:cell-range-address="local-table.$A$2:.$A$3"/></chart:axis>' +
      '<chart:series chart:values-cell-range-address="local-table.$B$2:.$B$3" chart:label-cell-address="local-table.$B$1"><chart:data-point chart:style-name="s"/><chart:data-point/></chart:series></chart:plot-area>' +
      `<table:table table:name="local-table">${[["", "Sold"], ["사과", 3], ["배", 1]].map((row) => `<table:table-row>${row.map(cell).join("")}</table:table-row>`).join("")}</table:table></chart:chart></office:chart></office:body></office:document-content>`;
    // Points on y = x² with their trend and error bars of a tenth.
    archive["Object 2/content.xml"] = `<office:document-content ${ns} xmlns:chart="urn:oasis:names:tc:opendocument:xmlns:chart:1.0" xmlns:loext="urn:org:documentfoundation:names:experimental:office:xmlns:loext:1.0"><office:automatic-styles>` +
      '<style:style style:name="t" style:family="chart"><style:chart-properties chart:regression-type="polynomial" loext:regression-max-degree="2" loext:regression-curve-name="Square"/><style:graphic-properties svg:stroke-color="#ab12cd"/></style:style>' +
      '<style:style style:name="e" style:family="chart"><style:chart-properties chart:error-category="percentage" chart:error-percentage="10" chart:error-upper-indicator="true" chart:error-lower-indicator="true"/><style:graphic-properties svg:stroke-color="#0fedcb"/></style:style>' +
      '</office:automatic-styles><office:body><office:chart><chart:chart chart:class="chart:scatter"><chart:legend chart:legend-position="end"/><chart:plot-area><chart:axis chart:dimension="x" chart:name="primary-x"/><chart:axis chart:dimension="y" chart:name="primary-y"/>' +
      '<chart:series chart:values-cell-range-address="local-table.$B$2:.$B$5" chart:label-cell-address="local-table.$B$1"><chart:domain table:cell-range-address="local-table.$A$2:.$A$5"/>' +
      '<chart:regression-curve chart:style-name="t"><chart:equation chart:display-equation="true" chart:display-r-square="true"/></chart:regression-curve><chart:error-indicator chart:dimension="y" chart:style-name="e"/></chart:series></chart:plot-area>' +
      `<table:table table:name="local-table">${[["", "Area"], [1, 1], [2, 4], [3, 9], [5, 25]].map((row) => `<table:table-row>${row.map(cell).join("")}</table:table-row>`).join("")}</table:table></chart:chart></office:chart></office:body></office:document-content>`;
  }
  const file = new JSZip();
  // The type has to be the first entry and stored as it is.
  for (const [name, body] of Object.entries(archive)) file.file(name, body, { compression: name === "mimetype" ? "STORE" : "DEFLATE" });
  return file.generateAsync({ type: "nodebuffer" });
}

/** Two chapters whose styles, ids and scripts try to reach further than they should. */
export async function makeEpub({ encrypted = false, fonts = false } = {}) {
  const chapter = (style, body) => `<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>t</title>
    <meta http-equiv="refresh" content="0;url=https://evil.example/"/><link rel="stylesheet" href="../${style}.css"/></head><body>${body}</body></html>`;
  const id = "urn:uuid:01234567-89ab-cdef-0123-456789abcdef";
  const methods = fonts ? { "one.ttf": "http://www.idpf.org/2008/embedding", "two.ttf": "http://ns.adobe.com/pdf/enc#RC" } : {};
  const font = fonts && await readFile(new URL("../node_modules/pdfjs-dist/standard_fonts/LiberationSans-Bold.ttf", import.meta.url));
  return zip({
    mimetype: "application/epub+zip",
    "META-INF/container.xml": '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>',
    ...(encrypted && { "META-INF/encryption.xml": '<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes256-cbc"/></encryption>' }),
    ...(fonts && { "META-INF/encryption.xml": `<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container">${Object.entries(methods).map(([name, method]) =>
      `<EncryptedData><EncryptionMethod Algorithm="${method}"/><CipherData><CipherReference URI="OPS/${name}"/></CipherData></EncryptedData>`).join("")}</encryption>` }),
    ...Object.fromEntries(Object.entries(methods).map(([name, method]) => [`OPS/${name}`, mix(Buffer.from(font), fontKey(method, [id]))])),
    "OPS/book.opf": `<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="main"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>책 제목</dc:title><dc:identifier id="main">${id}</dc:identifier></metadata>` +
      '<manifest><item id="nav" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/>' +
      '<item id="a" href="text/a.xhtml" media-type="application/xhtml+xml"/><item id="b" href="text/b%20b.xhtml" media-type="application/xhtml+xml"/><item id="p" href="dot.svg" media-type="image/svg+xml"/></manifest>' +
      '<spine><itemref idref="a"/><itemref idref="b"/></spine></package>',
    "OPS/nav.xhtml": '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="text/a.xhtml">첫 장</a></li><li><a href="text/b%20b.xhtml">둘째 장</a><ol><li><a href="text/b%20b.xhtml#same">작은 제목</a></li></ol></li></ol></nav></body></html>',
    "OPS/dot.svg": '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"><rect width="20" height="10"/></svg>',
    "OPS/red.css": 'body { color: rgb(255, 0, 0) } p { background: url("https://tracker.example/a.png") } * { font-size: 20px }',
    "OPS/blue.css": '@import "size.css"; body { color: rgb(0, 0, 255); }',
    "OPS/size.css": `h2 { font-size: 40px } ${fonts ? '@font-face { font-family: One; src: url(one.ttf) } @font-face { font-family: Two; src: url(two.ttf) } h2 { font-family: One } p { font-family: Two }' : ""}`,
    "OPS/text/a.xhtml": chapter("red", '<p id="same">한글 문장</p><a href="b%20b.xhtml#same">다음 장으로</a><img src="../dot.svg"/><img src="https://tracker.example/b.png"/><script>parent.postMessage({ event: "link", value: { url: "https://evil.example" } }, "*")</script>'),
    "OPS/text/b b.xhtml": chapter("blue", `${"<p>긴 글</p>".repeat(60)}<h2 id="same" onclick="alert(1)">도착한 한글 문장</h2>${"<p>긴 글</p>".repeat(60)}<a href="https://example.com/epub">example link</a>`),
  });
}

export const makeZip = zip;

/** `embedded` adds a sheet, seen from its third row, and bent words. Three slides: a background, a master with a page number, a formula-driven triangle, tall text and links. */
export function makeOdp({ embedded = false } = {}) {
  const names = { office: "office", style: "style", text: "text", draw: "drawing", presentation: "presentation", fo: "xsl-fo-compatible", svg: "svg-compatible", table: "table", config: "config" };
  const ns = `${Object.entries(names).map(([key, name]) => `xmlns:${key}="urn:oasis:names:tc:opendocument:xmlns:${name}:1.0"`).join(" ")} xmlns:xlink="http://www.w3.org/1999/xlink"`;
  const box = (body, attributes = "", height = 2, top = 2) =>
    `<draw:frame ${attributes} svg:x="2cm" svg:y="${top}cm" svg:width="12cm" svg:height="${height}cm"><draw:text-box>${body}</draw:text-box></draw:frame>`;
  const link = (href, text) => `<text:p><text:a xlink:href="${href}">${text}</text:a></text:p>`;
  const slide = (name, body) => `<draw:page draw:name="${name}" draw:style-name="Look" draw:master-page-name="Main">${body}</draw:page>`;
  const archive = {
    mimetype: "application/vnd.oasis.opendocument.presentation",
    "styles.xml": `<office:document-styles ${ns}><office:automatic-styles>` +
      '<style:page-layout style:name="L"><style:page-layout-properties fo:page-width="28cm" fo:page-height="15.75cm"/></style:page-layout></office:automatic-styles>' +
      '<office:master-styles><style:master-page style:name="Main" style:page-layout-name="L">' +
      box("<text:p>Click to add a title</text:p>", 'presentation:class="title" presentation:placeholder="true"') +
      box("<text:p>Slide <text:page-number/></text:p>", 'presentation:class="page-number"', 1, 14) +
      "</style:master-page></office:master-styles></office:document-styles>",
    "content.xml": `<office:document-content ${ns}><office:automatic-styles>` +
      '<style:style style:name="Look" style:family="drawing-page"><style:drawing-page-properties draw:fill="solid" draw:fill-color="#003366" presentation:display-page-number="true"/></style:style>' +
      '<style:style style:name="Shape" style:family="graphic"><style:graphic-properties draw:fill="solid" draw:fill-color="#ffcc00" draw:stroke="none"/></style:style>' +
      '<style:style style:name="Shrink" style:family="graphic"><style:graphic-properties draw:fit-to-size="shrink-to-fit" draw:auto-grow-height="false"/></style:style>' +
      "</office:automatic-styles><office:body><office:presentation>" +
      slide("Start", box("<text:p>Opening 발표</text:p>") +
        '<draw:custom-shape draw:style-name="Shape" svg:x="2cm" svg:y="6cm" svg:width="4cm" svg:height="4cm"><text:p/>' +
        '<draw:enhanced-geometry svg:viewBox="0 0 21600 21600" draw:type="non-primitive" draw:modifiers="5400" draw:enhanced-path="M ?f0 0 L 21600 21600 0 21600 Z N"><draw:equation draw:name="f0" draw:formula="$0 "/></draw:enhanced-geometry></draw:custom-shape>' +
        box(link("https://example.com/odp", "example link"), "", 2, 11)) +
      slide("Tall", box(Array.from({ length: 20 }, (_, index) => `<text:p>Line ${index + 1}</text:p>`).join(""), 'draw:style-name="Shrink"', 4)) +
      slide("End", box("<text:p>끝 발표</text:p>") + box(link("#Start", "back to start"), "", 2, 8)) +
      "</office:presentation></office:body></office:document-content>",
  };
  if (embedded) {
    const row = (text, value) => `<table:table-row table:style-name="R"><table:table-cell office:value-type="string"><text:p>${text}</text:p></table:table-cell><table:table-cell office:value-type="float"><text:p>${value}</text:p></table:table-cell></table:table-row>`;
    const setting = (name, value) => `<config:config-item config:name="VisibleArea${name}">${value}</config:config-item>`;
    archive["Object 1/settings.xml"] = `<office:document-settings ${ns}>${setting("Top", 2000)}${setting("Left", 0)}${setting("Width", 6000)}${setting("Height", 2000)}</office:document-settings>`;
    archive["Object 1/styles.xml"] = `<office:document-styles ${ns}/>`;
    archive["Object 1/content.xml"] = `<office:document-content ${ns}><office:automatic-styles><style:style style:name="C" style:family="table-column"><style:table-column-properties style:column-width="3cm"/></style:style><style:style style:name="R" style:family="table-row"><style:table-row-properties style:row-height="1cm"/></style:style></office:automatic-styles>` +
      `<office:body><office:spreadsheet><table:table table:name="A"><table:table-column table:style-name="C" table:number-columns-repeated="2"/>${row("Unseen", 1)}${row("Above", 2)}${row("Pears", 31)}${row("Plums", 42)}${row("Below", 5)}</table:table></office:spreadsheet></office:body></office:document-content>`;
    archive["content.xml"] = archive["content.xml"].replace("</draw:page>", '<draw:frame svg:x="15cm" svg:y="2cm" svg:width="12cm" svg:height="4cm"><draw:object xlink:href="./Object 1"/></draw:frame>' +
      '<draw:custom-shape draw:style-name="Shape" svg:x="16cm" svg:y="8cm" svg:width="8cm" svg:height="4cm"><text:p>Bent words</text:p><draw:enhanced-geometry svg:viewBox="0 0 21600 21600" draw:type="fontwork-slant-up" draw:text-path="true" draw:enhanced-path="M 0 9600 L 21600 0 N M 0 21600 L 21600 12000 N"/></draw:custom-shape></draw:page>');
  }
  const file = new JSZip();
  for (const [name, body] of Object.entries(archive)) file.file(name, body, { compression: name === "mimetype" ? "STORE" : "DEFLATE" });
  return file.generateAsync({ type: "nodebuffer" });
}

/** Korean in code page 949, a list without written labels, merged and nested cells, a note and two pages. */
export function makeRtf() {
  const png = "89504e470d0a1a0a0000000d4948445200000001000000010804000000b51c0c020000000b4944415478da6364f80f00010501012718e3660000000049454e44ae426082";
  const row = (cells, body) => `\\trowd\\trgaph108\\trleft0${cells}\n${body}\\row\n`;
  return Buffer.from([
    "{\\rtf1\\ansi\\ansicpg949\\uc1\\deff0{\\fonttbl{\\f0\\fnil\\fcharset129 Malgun Gothic;}{\\f1\\fswiss\\fcharset0 Arial;}}",
    "{\\colortbl;\\red255\\green0\\blue0;}{\\stylesheet{\\s0 Normal;}{\\s1\\outlinelevel0 heading 1;}}",
    "{\\*\\listtable{\\list{\\listlevel\\levelnfc0\\levelstartat1{\\leveltext\\'02\\'00.;}{\\levelnumbers\\'01;}}\\listid7}}{\\*\\listoverridetable{\\listoverride\\listid7\\listoverridecount0\\ls1}}",
    "{\\*\\unknown hidden}{\\info{\\title hidden}}\\paperw11906\\paperh16838\\margl1440\\margr1440\\margt1440\\margb1440",
    "{\\footer\\pard\\plain\\f1 Page {\\field{\\*\\fldinst PAGE}{\\fldrslt 9}} of {\\field{\\*\\fldinst NUMPAGES}{\\fldrslt 9}}\\par}",
    // One heading in bytes of code page 949, then the same language in Unicode.
    "\\pard\\plain\\s1\\outlinelevel0\\f0\\fs32\\b \\'c3\\'b9 \\'c1\\'a6\\'b8\\'f1\\par",
    "\\pard\\plain\\f0\\fs20 \\u45208?\\u45572?\\u50612?\\u51652? {\\b \\'c7\\'d1\\'b1\\'db} \\u47928?\\u51109?{\\super 1{\\footnote\\pard\\plain\\f1 the note}}{\\v hidden}\\par",
    "\\pard\\plain\\ls1\\ilvl0\\fi-360\\li720\\f1 One\\par Two\\par",
    row("\\clvmgf\\cellx2000\\cellx4000\\cellx6000", "\\pard\\plain\\intbl\\f1 tall\\cell a\\cell b\\cell"),
    row("\\clvmrg\\cellx2000\\cellx6000", "\\pard\\plain\\intbl\\f1\\cell wide\\cell"),
    row("\\cellx6000", "\\pard\\plain\\intbl\\itap2\\f1 inner\\nestcell{\\*\\nesttableprops\\trowd\\cellx2000\\nestrow}{\\nonesttables\\par}\\pard\\plain\\intbl\\itap1\\cell"),
    `\\pard\\plain{\\pict\\pngblip\\picw1\\pich1\\picwgoal300\\pichgoal300 ${png}}\\par`,
    '\\page\\pard\\plain\\f1 {\\field{\\*\\fldinst HYPERLINK "https://example.com/rtf"}{\\fldrslt example link}}\\par}',
  ].join("\n"), "latin1");
}

/** A Windows drawing with a red rectangle and a word, 100 by 50 mm. */
export function makeEmf() {
  const record = (kind, ...values) => {
    const body = Buffer.concat(values.map((value) => (Buffer.isBuffer(value) ? value : Buffer.from(Int32Array.of(value).buffer))));
    const head = Buffer.alloc(8);
    head.writeUInt32LE(kind, 0);
    head.writeUInt32LE(body.length + 8, 4);
    return Buffer.concat([head, body]);
  };
  const text = Buffer.from("Drawn", "utf16le");
  const records = [
    record(39, 1, 0, 0x0000ff, 0), record(37, 1), record(43, 100, 100, 500, 300),
    record(84, 0, 0, 1000, 1000, 1, 0, 0, 600, 200, text.length / 2, 76, 0, 0, 0, 0, 0, 0, Buffer.concat([text, Buffer.alloc(2)])),
    record(14, 0, 0, 20),
  ];
  const header = record(1, 0, 0, 1000, 500, 0, 0, 10000, 5000, 0x464d4520, 0x10000, 0, 0, 0, 0, 0, 0, 1000, 1000, 100, 100);
  return Buffer.concat([header, ...records]);
}

/** A bar chart with two series, a trend and error bars in place of a picture, and a Windows drawing. */
export function makeDrawingDocx() {
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const cache = (kind, values) => `<c:${kind}><c:${kind === "strRef" ? "strCache" : "numCache"}><c:ptCount val="${values.length}"/>${values.map((value, index) => `<c:pt idx="${index}"><c:v>${value}</c:v></c:pt>`).join("")}</c:${kind === "strRef" ? "strCache" : "numCache"}></c:${kind}>`;
  const series = (index, name, values, extra = "") => `<c:ser><c:idx val="${index}"/><c:order val="${index}"/><c:tx>${cache("strRef", [name])}</c:tx>${extra}<c:cat>${cache("strRef", ["봄", "여름"])}</c:cat><c:val>${cache("numRef", values)}</c:val></c:ser>`;
  const frame = (body, uri) => `<w:p><w:r><w:drawing><wp:inline><wp:extent cx="3810000" cy="1905000"/><a:graphic><a:graphicData uri="${uri}">${body}</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
  return zip({
    "[Content_Types].xml": contentTypes([["/word/document.xml", "wordprocessingml.document.main"], ["/word/charts/chart1.xml", "drawingml.chart"]])
      .replace("<Override", '<Default Extension="emf" ContentType="image/x-emf"/><Override'),
    "_rels/.rels": relationships([["rId1", "officeDocument", "word/document.xml"]]),
    "word/_rels/document.xml.rels": relationships([["rId1", "chart", "charts/chart1.xml"], ["rId2", "image", "media/image1.emf"]]),
    "word/media/image1.emf": makeEmf(),
    "word/charts/chart1.xml": `${XML}<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><c:chart>` +
      `<c:title><c:tx><c:rich><a:p><a:r><a:t>계절별 &lt;판매&gt;</a:t></a:r></a:p></c:rich></c:tx></c:title><c:plotArea><c:barChart><c:barDir val="col"/><c:grouping val="clustered"/>${series(0, "작년", [3, 5])}${series(1, "올해", [4, 8], '<c:trendline><c:name>오름세</c:name><c:trendlineType val="linear"/><c:dispRSqr val="0"/><c:dispEq val="1"/></c:trendline><c:errBars><c:errBarType val="both"/><c:errValType val="fixedVal"/><c:noEndCap val="0"/><c:val val="3"/><c:spPr><a:ln w="19050"><a:solidFill><a:srgbClr val="AB12CD"/></a:solidFill></a:ln></c:spPr></c:errBars>')}` +
      '<c:axId val="1"/><c:axId val="2"/></c:barChart><c:catAx><c:axId val="1"/></c:catAx><c:valAx><c:axId val="2"/><c:majorGridlines/></c:valAx></c:plotArea><c:legend><c:legendPos val="r"/></c:legend></c:chart></c:chartSpace>',
    "word/document.xml": `${XML}<w:document xmlns:w="${w}" xmlns:r="${REL}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>` +
      frame('<c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rId1"/>', "http://schemas.openxmlformats.org/drawingml/2006/chart") +
      frame('<pic:pic><pic:blipFill><a:blip r:embed="rId2"/></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="3810000" cy="1905000"/></a:xfrm></pic:spPr></pic:pic>', "http://schemas.openxmlformats.org/drawingml/2006/picture") +
      frame('<pic:pic><pic:nvPicPr/><mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice Requires="ma"><pic:blipFill><a:blip r:embed="rId9"/></pic:blipFill></mc:Choice>' +
        '<mc:Fallback><pic:blipFill><a:blip r:embed="rId2"/></pic:blipFill></mc:Fallback></mc:AlternateContent><pic:spPr/></pic:pic>', "http://schemas.openxmlformats.org/drawingml/2006/picture") +
      frame('<pic:pic><pic:spPr/></pic:pic>', "http://schemas.openxmlformats.org/drawingml/2006/picture") +
      frame('<pic:pic><pic:blipFill><a:blip r:link="rId9"/></pic:blipFill><pic:spPr/></pic:pic>', "http://schemas.openxmlformats.org/drawingml/2006/picture") +
      "</w:body></w:document>",
  });
}

/** A group with a text box and a picture at a fixed place, a rounded box beside the text, and a content control in a table. */
export function makeShapesDocx() {
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const text = (words) => `<w:p><w:r><w:t>${words}</w:t></w:r></w:p>`;
  const frame = (x, y, cx, cy, turn = "") => `<a:xfrm${turn}><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>`;
  const shape = (settings, outline, look, words = "") => `<wps:wsp><wps:cNvSpPr/><wps:spPr>${settings}<a:prstGeom prst="${outline}"><a:avLst/></a:prstGeom>${look}</wps:spPr>${words && `<wps:txbx><w:txbxContent>${words}</w:txbxContent></wps:txbx>`}<wps:bodyPr anchor="ctr"/></wps:wsp>`;
  const anchor = (cx, cy, places, wrap, kind, body) => `<w:p><w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wp:anchor behindDoc="1">${places}<wp:extent cx="${cx}" cy="${cy}"/><wp:${wrap}/><wp:docPr id="1" name="Shape" descr="Drawn ${kind}"/><a:graphic><a:graphicData uri="x">${body}</a:graphicData></a:graphic></wp:anchor></w:drawing></mc:Choice>` +
    "<mc:Fallback><w:pict/></mc:Fallback></mc:AlternateContent></w:r><w:r><w:t>Beside it.</w:t></w:r></w:p>";
  const fill = (color) => `<a:solidFill>${color}</a:solidFill><a:ln><a:noFill/></a:ln>`;
  const place = (name, from, body) => `<wp:${name} relativeFrom="${from}">${body}</wp:${name}>`;
  return zip({
    "[Content_Types].xml": contentTypes([["/word/document.xml", "wordprocessingml.document.main"]]).replace("<Override", '<Default Extension="png" ContentType="image/png"/><Override'),
    "_rels/.rels": relationships([["rId1", "officeDocument", "word/document.xml"]]),
    "word/_rels/document.xml.rels": relationships([["rId1", "theme", "theme/theme1.xml"], ["rId2", "image", "media/dot.png"]]),
    "word/media/dot.png": Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"),
    "word/theme/theme1.xml": `${XML}<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:themeElements><a:clrScheme name="x"><a:accent1><a:srgbClr val="12AB34"/></a:accent1></a:clrScheme></a:themeElements></a:theme>`,
    "word/document.xml": `${XML}<w:document xmlns:w="${w}" xmlns:r="${REL}" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:wpg="http://schemas.microsoft.com/office/word/2010/wordprocessingGroup" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><w:body>` +
      // Twice as large as the space its parts are counted in.
      anchor(3810000, 1905000, place("positionH", "page", "<wp:posOffset>952500</wp:posOffset>") + place("positionV", "page", "<wp:posOffset>4762500</wp:posOffset>"), "wrapNone", "group",
        `<wpg:wgp><wpg:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="3810000" cy="1905000"/><a:chOff x="0" y="0"/><a:chExt cx="1905000" cy="952500"/></a:xfrm></wpg:grpSpPr>${shape(frame(0, 0, 952500, 952500), "rect", fill('<a:schemeClr val="accent1"/>'), text("In the box"))}` +
        `<pic:pic><pic:blipFill><a:blip r:embed="rId2"/></pic:blipFill><pic:spPr>${frame(952500, 0, 952500, 952500)}</pic:spPr></pic:pic></wpg:wgp>`) +
      anchor(1905000, 952500, place("positionH", "column", "<wp:align>right</wp:align>") + place("positionV", "paragraph", "<wp:posOffset>0</wp:posOffset>"), "wrapSquare wrapText=\"bothSides\"", "box",
        shape(frame(0, 0, 1905000, 952500, ' rot="5400000"'), "roundRect", fill('<a:srgbClr val="CD12AB"/>'), text("Round one") + `<w:p><w:r><w:t>Tab</w:t><w:tab/><w:t>after</w:t></w:r></w:p>`)) +
      `<w:tbl><w:tr><w:tc><w:sdt><w:sdtContent>${text("Filled in")}</w:sdtContent></w:sdt></w:tc></w:tr></w:tbl>${text("The end.")}` +
      '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>',
  });
}

/** Words bent in the two forms Word has had, a drawing pasted from PowerPoint and borders of small pictures. */
export function makeWordArtDocx() {
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const names = `xmlns:w="${w}" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" xmlns:v="urn:schemas-microsoft-com:vml"`;
  const size = (wide, high) => `<a:off x="0" y="0"/><a:ext cx="${wide}" cy="${high}"/>`;
  const drawing = (body) => `<w:p><w:r><w:drawing><wp:inline><wp:extent cx="3810000" cy="952500"/><wp:docPr id="1" name="a"/><a:graphic><a:graphicData uri="x">${body}</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
  const border = (side) => `<w:${side} w:val="stars" w:sz="12" w:space="24" w:color="auto"/>`;
  return zip({
    "[Content_Types].xml": contentTypes([["/word/document.xml", "wordprocessingml.document.main"]]),
    "_rels/.rels": relationships([["rId1", "officeDocument", "word/document.xml"]]),
    "word/document.xml": `${XML}<w:document ${names}><w:body>` +
      drawing(`<wps:wsp><wps:spPr><a:xfrm>${size(3810000, 952500)}</a:xfrm><a:prstGeom prst="rect"/></wps:spPr><wps:txbx><w:txbxContent><w:p><w:r><w:rPr><w:color w:val="12AB34"/></w:rPr><w:t>Bent words</w:t></w:r></w:p></w:txbxContent></wps:txbx><wps:bodyPr><a:prstTxWarp prst="textWave1"><a:avLst/></a:prstTxWarp></wps:bodyPr></wps:wsp>`) +
      drawing(`<lc:lockedCanvas xmlns:lc="http://schemas.openxmlformats.org/drawingml/2006/lockedCanvas"><a:grpSpPr><a:xfrm>${size(3810000, 952500)}<a:chOff x="0" y="0"/><a:chExt cx="3810000" cy="952500"/></a:xfrm></a:grpSpPr><a:sp><a:spPr><a:xfrm>${size(1905000, 952500)}</a:xfrm><a:prstGeom prst="ellipse"/><a:solidFill><a:srgbClr val="ABCDEF"/></a:solidFill></a:spPr><a:txSp><a:txBody><a:bodyPr/><a:p><a:pPr algn="ctr"/><a:r><a:rPr sz="2400" b="1"/><a:t>Pasted</a:t></a:r></a:p></a:txBody></a:txSp></a:sp></lc:lockedCanvas>`) +
      '<w:p><w:r><w:pict><v:shapetype id="_x0000_t144" coordsize="21600,21600" path="m,10800c,,21600,,21600,10800e"/><v:shape type="#_x0000_t144" style="width:300pt;height:75pt" fillcolor="#ab12cd" stroked="f"><v:textpath style="font-family:&quot;Arial&quot;" string="Old arch"/></v:shape></w:pict></w:r></w:p>' +
      `<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/><w:pgBorders w:offsetFrom="page">${["top", "left", "bottom", "right"].map(border).join("")}</w:pgBorders></w:sectPr></w:body></w:document>`,
  });
}

/** Drawings as Word 2007 wrote them: a watermark, a box in a group, an embedded object, a cropped picture, and a box to tick. */
export function makeVmlDocx() {
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const run = (body) => `<w:r>${body}</w:r>`;
  const tick = (state) => `${run(`<w:fldChar w:fldCharType="begin"><w:ffData><w:checkBox><w:sizeAuto/><w:default w:val="${state}"/></w:checkBox></w:ffData></w:fldChar>`)}${run("<w:instrText> FORMCHECKBOX </w:instrText>")}${run('<w:fldChar w:fldCharType="end"/>')}`;
  const names = `xmlns:w="${w}" xmlns:r="${REL}" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office"`;
  return zip({
    "[Content_Types].xml": contentTypes([["/word/document.xml", "wordprocessingml.document.main"], ["/word/header1.xml", "wordprocessingml.header"]]).replace("<Override", '<Default Extension="png" ContentType="image/png"/><Override'),
    "_rels/.rels": relationships([["rId1", "officeDocument", "word/document.xml"]]),
    "word/_rels/document.xml.rels": relationships([["rId1", "header", "header1.xml"], ["rId2", "image", "media/dot.png"]]),
    "word/media/dot.png": Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"),
    "word/header1.xml": `${XML}<w:hdr ${names}><w:p>${run('<w:pict><v:shape type="#_x0000_t136" style="position:absolute;margin-left:0;margin-top:0;width:300pt;height:75pt;rotation:315;z-index:-5;mso-position-horizontal:center;mso-position-horizontal-relative:margin;mso-position-vertical:center;mso-position-vertical-relative:margin" fillcolor="silver" stroked="f"><v:fill opacity=".5"/><v:textpath style="font-family:&quot;Calibri&quot;;font-size:1pt" string="DRAFT"/></v:shape></w:pict>')}</w:p></w:hdr>`,
    "word/document.xml": `${XML}<w:document ${names}><w:body>` +
      `<w:p>${run('<w:pict><v:shapetype id="_x0000_t5" coordsize="21600,21600" adj="10800" path="m@0,l,21600r21600,xe"><v:formulas><v:f eqn="val #0"/></v:formulas></v:shapetype><v:group style="position:absolute;margin-left:75pt;margin-top:150pt;width:300pt;height:150pt;z-index:5;mso-position-horizontal-relative:page;mso-position-vertical-relative:page" coordorigin="100,0" coordsize="2000,1000">' +
        '<v:shape type="#_x0000_t5" style="position:absolute;left:100;top:0;width:1000;height:1000" adj="5400" fillcolor="#12ab34 [3204]" stroked="f"/>' +
        '<v:rect style="position:absolute;left:1100;top:0;width:1000;height:1000"><v:textbox><w:txbxContent><w:p><w:r><w:t>Old box</w:t></w:r></w:p></w:txbxContent></v:textbox></v:rect></v:group></w:pict>')}</w:p>` +
      `<w:p>${run('<w:object><v:shape style="width:75pt;height:30pt" alt="Embedded sheet"><v:imagedata r:id="rId2" cropright=".5"/></v:shape></w:object>')}</w:p>` +
      `<w:p>${tick(1)}${run("<w:t>Yes</w:t>")}${tick(0)}${run("<w:t>No</w:t>")}</w:p>` +
      '<w:sectPr><w:headerReference w:type="default" r:id="rId1"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/><w:pgBorders w:offsetFrom="page"><w:top w:val="double" w:sz="24" w:space="24" w:color="auto"/><w:left w:val="double" w:sz="24" w:space="24" w:color="auto"/><w:bottom w:val="double" w:sz="24" w:space="24" w:color="auto"/><w:right w:val="double" w:sz="24" w:space="24" w:color="auto"/></w:pgBorders></w:sectPr></w:body></w:document>',
  });
}

/** An entry of a table of contents with its stops in a style, default stops and a footer with an aligned tab. */
export function makeTabsDocx() {
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const line = (settings, body) => `<w:p><w:pPr>${settings}</w:pPr><w:r>${body}</w:r></w:p>`;
  return zip({
    "[Content_Types].xml": contentTypes([["/word/document.xml", "wordprocessingml.document.main"], ["/word/styles.xml", "wordprocessingml.styles"], ["/word/settings.xml", "wordprocessingml.settings"], ["/word/footer1.xml", "wordprocessingml.footer"]]),
    "_rels/.rels": relationships([["rId1", "officeDocument", "word/document.xml"]]),
    "word/_rels/document.xml.rels": relationships([["rId1", "styles", "styles.xml"], ["rId2", "settings", "settings.xml"], ["rId3", "footer", "footer1.xml"]]),
    "word/settings.xml": `${XML}<w:settings xmlns:w="${w}"><w:defaultTabStop w:val="1500"/></w:settings>`,
    "word/styles.xml": `${XML}<w:styles xmlns:w="${w}"><w:style w:type="paragraph" w:styleId="Base"><w:name w:val="Base"/><w:pPr><w:tabs><w:tab w:val="left" w:pos="3000"/><w:tab w:val="right" w:leader="dot" w:pos="9000"/></w:tabs></w:pPr></w:style>` +
      '<w:style w:type="paragraph" w:styleId="Entry"><w:name w:val="Entry"/><w:basedOn w:val="Base"/><w:pPr><w:tabs><w:tab w:val="clear" w:pos="3000"/></w:tabs></w:pPr></w:style></w:styles>',
    "word/footer1.xml": `${XML}<w:ftr xmlns:w="${w}">${line("", '<w:t>Left</w:t><w:ptab w:relativeTo="margin" w:alignment="right" w:leader="none"/><w:t>Right</w:t>')}</w:ftr>`,
    "word/document.xml": `${XML}<w:document xmlns:w="${w}" xmlns:r="${REL}"><w:body>${line('<w:pStyle w:val="Entry"/>', "<w:t>Chapter</w:t><w:tab/><w:t>12</w:t>")}${line('<w:ind w:left="750"/>', "<w:t>A</w:t><w:tab/><w:t>B</w:t>")}` +
      '<w:sectPr><w:footerReference w:type="default" r:id="rId3"/><w:pgSz w:w="12000" w:h="16838"/><w:pgMar w:top="1440" w:right="1500" w:bottom="1440" w:left="1500" w:header="700" w:footer="700"/></w:sectPr></w:body></w:document>',
  });
}

/** Two sections with numbers of their own: three pages in Roman numbers, then pages from 5, all without saved breaks. */
export function makeNumberedDocx() {
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const run = (body) => `<w:r>${body}</w:r>`;
  const char = (type) => `<w:fldChar w:fldCharType="${type}"/>`;
  const code = (text) => `<w:instrText xml:space="preserve"> ${text} </w:instrText>`;
  const text = (words) => `<w:t xml:space="preserve">${words}</w:t>`;
  const line = (words, settings = "") => `<w:p>${settings && `<w:pPr>${settings}</w:pPr>`}${run(text(words))}</w:p>`;
  const lines = (name, count) => Array.from({ length: count }, (_, index) => line(`${name} ${index + 1}.`)).join("");
  const section = (numbers) => `<w:sectPr><w:footerReference xmlns:r="${REL}" w:type="default" r:id="rId1"/><w:type w:val="nextPage"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="700" w:footer="700"/>${numbers}</w:sectPr>`;
  return zip({
    "[Content_Types].xml": contentTypes([["/word/document.xml", "wordprocessingml.document.main"], ["/word/footer1.xml", "wordprocessingml.footer"]]),
    "_rels/.rels": relationships([["rId1", "officeDocument", "word/document.xml"]]),
    "word/_rels/document.xml.rels": relationships([["rId1", "footer", "footer1.xml"]]),
    // A field over several runs, one in a single run without a result, and a simple one.
    "word/footer1.xml": `${XML}<w:ftr xmlns:w="${w}"><w:p>${run(text("Page "))}${run(char("begin"))}${run(code("PAGE"))}${run(char("separate"))}<w:r><w:rPr><w:b/></w:rPr>${text("99")}</w:r>${run(char("end"))}` +
      `${run(text(" of "))}${run(char("begin") + code("NUMPAGES") + char("end"))}${run(text(", part "))}<w:fldSimple w:instr=" SECTIONPAGES ">${run(text("99"))}</w:fldSimple>${run(text("."))}</w:p></w:ftr>`,
    "word/document.xml": `${XML}<w:document xmlns:w="${w}"><w:body>${lines("First", 100)}<w:p><w:pPr>${section('<w:pgNumType w:fmt="lowerRoman"/>')}</w:pPr></w:p>${lines("Second", 60)}${section('<w:pgNumType w:start="5"/>')}</w:body></w:document>`,
  });
}

/** Equations, footnotes and a stretch in two columns, without saved page breaks. */
export function makeArticleDocx() {
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const run = (text) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
  const line = (text, extra = "") => `<w:p>${run(text)}${extra}</w:p>`;
  const note = (id) => `<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteReference w:id="${id}"/></w:r>`;
  const math = (text) => `<m:r><m:t>${text}</m:t></m:r>`;
  const page = '<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/>';
  const list = (name, count) => Array.from({ length: count }, (_, index) => line(`${name} ${index + 1}.`)).join("");
  return zip({
    "[Content_Types].xml": contentTypes([["/word/document.xml", "wordprocessingml.document.main"], ["/word/footnotes.xml", "wordprocessingml.footnotes"]]),
    "_rels/.rels": relationships([["rId1", "officeDocument", "word/document.xml"]]),
    "word/_rels/document.xml.rels": relationships([["rId1", "footnotes", "footnotes.xml"]]),
    "word/footnotes.xml": `${XML}<w:footnotes xmlns:w="${w}"><w:footnote w:id="1">${line("First note")}</w:footnote><w:footnote w:id="2">${line("Second note")}</w:footnote></w:footnotes>`,
    "word/document.xml": `${XML}<w:document xmlns:w="${w}" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body>` +
      `${line("Before ", `<m:oMath><m:f><m:num>${math("a")}</m:num><m:den>${math("b")}</m:den></m:f></m:oMath>${run(" after")}${note(1)}`)}` +
      `<w:p><m:oMathPara><m:oMath><m:nary><m:naryPr><m:chr m:val="∑"/></m:naryPr><m:sub>${math("i")}</m:sub><m:sup>${math("n")}</m:sup><m:e>${math("i")}</m:e></m:nary></m:oMath></m:oMathPara></w:p>` +
      `<w:p><w:pPr><w:sectPr>${page}</w:sectPr></w:pPr></w:p>${list("Column", 150)}${line("Noted", note(2))}` +
      `<w:p><w:pPr><w:sectPr><w:type w:val="continuous"/>${page}<w:cols w:num="2" w:space="720"/></w:sectPr></w:pPr></w:p>${line("The end.")}` +
      `<w:sectPr><w:type w:val="continuous"/>${page}</w:sectPr></w:body></w:document>`,
  });
}

/**
 * A table with a heading row, lines only below its rows, one row longer than a
 * page and a cell over many rows, then a note longer than a page, and text in
 * two columns of different widths.
 */
export function makeTableDocx() {
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const line = (text, extra = "") => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r>${extra}</w:p>`;
  const list = (name, count) => Array.from({ length: count }, (_, index) => line(`${name} ${index + 1}.`)).join("");
  const border = '<w:tcBorders><w:bottom w:val="single" w:sz="8" w:color="FF0000"/></w:tcBorders>';
  const cell = (body, extra = "") => `<w:tc><w:tcPr>${extra}${border}</w:tcPr>${body}</w:tc>`;
  const row = (cells, extra = "") => `<w:tr>${extra && `<w:trPr>${extra}</w:trPr>`}${cells}</w:tr>`;
  const page = '<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/>';
  const rows = Array.from({ length: 70 }, (_, index) => row(cell(line(`Row ${index + 1}`)) + cell(line("x"))));
  const merged = Array.from({ length: 80 }, (_, index) =>
    row(cell(index ? "<w:p/>" : list("Side", 75), index ? "<w:vMerge/>" : '<w:vMerge w:val="restart"/>') + cell(line(`Part ${index + 1}`))));
  return zip({
    "[Content_Types].xml": contentTypes([["/word/document.xml", "wordprocessingml.document.main"], ["/word/footnotes.xml", "wordprocessingml.footnotes"]]),
    "_rels/.rels": relationships([["rId1", "officeDocument", "word/document.xml"]]),
    "word/_rels/document.xml.rels": relationships([["rId1", "footnotes", "footnotes.xml"]]),
    "word/footnotes.xml": `${XML}<w:footnotes xmlns:w="${w}"><w:footnote w:id="1">${list("Note", 90)}</w:footnote></w:footnotes>`,
    "word/document.xml": `${XML}<w:document xmlns:w="${w}"><w:body><w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="4000"/><w:gridCol w:w="4000"/></w:tblGrid>` +
      `${row(cell(line("Heading")) + cell(line("Second")), "<w:tblHeader/>")}${rows.join("")}${row(cell(list("Long", 100)) + cell(list("Short", 3)))}${merged.join("")}</w:tbl>` +
      `${line("Noted", '<w:r><w:footnoteReference w:id="1"/></w:r>')}${list("After", 5)}<w:p><w:pPr><w:sectPr>${page}</w:sectPr></w:pPr></w:p>` +
      `${line("wide words ".repeat(600))}<w:sectPr>${page}<w:cols w:num="2" w:equalWidth="0"><w:col w:w="2500" w:space="500"/><w:col w:w="6026"/></w:cols></w:sectPr></w:body></w:document>`,
  });
}

/** An OLE file with these streams. Each needs at least 4096 bytes, as shorter ones are stored in another way. */
export function makeOle(streams) {
  const SIZE = 512;
  const names = Object.keys(streams);
  const sectorsOf = (bytes) => Math.ceil(bytes.length / SIZE);
  const used = 1 + names.reduce((sum, name) => sum + sectorsOf(streams[name]), 0);
  let tables = 1;
  // The header has room for the places of 109 tables, lists after the content hold the others.
  const listsFor = (count) => Math.ceil(Math.max(0, count - 109) / 127);
  while (tables * 128 < used + tables + listsFor(tables)) tables += 1;
  const lists = Buffer.alloc(listsFor(tables) * SIZE, 0xff);
  const table = Buffer.alloc(tables * SIZE, 0xff);
  const directory = Buffer.alloc(SIZE);
  const entry = (index, name, kind, start, size) => {
    directory.write(name, index * 128, "utf16le");
    directory.writeUInt16LE(name.length * 2 + 2, index * 128 + 64);
    directory[index * 128 + 66] = kind;
    directory.writeUInt32LE(start, index * 128 + 116);
    directory.writeUInt32LE(size, index * 128 + 120);
  };
  for (let index = 0; index < tables; index += 1) table.writeUInt32LE(0xfffffffd, index * 4);
  table.writeUInt32LE(0xfffffffe, tables * 4);
  entry(0, "Root Entry", 5, 0xfffffffe, 0);
  const bodies = [];
  let at = tables + 1;
  names.forEach((name, index) => {
    const bytes = streams[name];
    entry(index + 1, name, 2, at, bytes.length);
    const count = sectorsOf(bytes);
    for (let step = 0; step < count; step += 1) table.writeUInt32LE(step === count - 1 ? 0xfffffffe : at + step + 1, (at + step) * 4);
    bodies.push(bytes, Buffer.alloc(count * SIZE - bytes.length));
    at += count;
  });
  const header = Buffer.alloc(SIZE, 0xff);
  header.fill(0, 0, 76);
  Buffer.from("d0cf11e0a1b11ae1", "hex").copy(header);
  header.writeUInt16LE(9, 30);
  header.writeUInt32LE(tables, 44);
  header.writeUInt32LE(tables, 48);
  header.writeUInt32LE(4096, 56);
  header.writeUInt32LE(0xfffffffe, 60);
  header.writeUInt32LE(lists.length ? at : 0xfffffffe, 68);
  for (let index = 0; index < tables; index += 1) {
    if (index < 109) header.writeUInt32LE(index, 76 + index * 4);
    else lists.writeUInt32LE(index, Math.floor((index - 109) / 127) * SIZE + ((index - 109) % 127) * 4);
  }
  for (let end = SIZE; end <= lists.length; end += SIZE) lists.writeUInt32LE(end === lists.length ? 0xfffffffe : at + end / SIZE, end - 4);
  return Buffer.concat([header, table, directory, ...bodies, lists]);
}

const hashOf = (name, ...parts) => createHash(name).update(Buffer.concat(parts)).digest();
const encrypt = (algorithm, key, iv, bytes) => {
  const cipher = createCipheriv(algorithm, key, iv).setAutoPadding(false);
  return Buffer.concat([cipher.update(bytes), cipher.final()]);
};
const padded = (bytes, size = 16) => Buffer.concat([bytes, Buffer.alloc((size - (bytes.length % size)) % size)]);
const uint32 = (...values) => {
  const out = Buffer.alloc(values.length * 4);
  values.forEach((value, index) => out.writeUInt32LE(value, index * 4));
  return out;
};
const stretch = (name, salt, password, rounds) => {
  let value = hashOf(name, salt, Buffer.from(password, "utf16le"));
  for (let round = 0; round < rounds; round += 1) value = hashOf(name, uint32(round), value);
  return value;
};

/** A Word or PowerPoint file protected with a password, as Office 2010 and later ("agile") or 2007 write it. */
export function lockOffice(bytes, password, { agile = true } = {}) {
  const size = Buffer.concat([uint32(bytes.length, 0)]);
  const salt = randomBytes(16);
  if (!agile) {
    const base = hashOf("sha1", stretch("sha1", salt, password, 50000), uint32(0));
    const block = Buffer.alloc(64, 0x36);
    base.forEach((byte, index) => { block[index] ^= byte; });
    const key = hashOf("sha1", block).subarray(0, 16);
    const open = (data) => encrypt("aes-128-ecb", key, null, padded(data));
    const verifier = randomBytes(16);
    const name = Buffer.from("Microsoft Enhanced RSA and AES Cryptographic Provider\0", "utf16le");
    const info = Buffer.concat([Buffer.from([3, 0, 2, 0]), uint32(0x24, 32 + name.length, 0x24, 0, 0x660e, 0x8004, 128, 0x18, 0, 0), name,
      uint32(16), salt, open(verifier), uint32(20), open(hashOf("sha1", verifier))]);
    return makeOle({ EncryptionInfo: Buffer.concat([info, Buffer.alloc(4096)]), EncryptedPackage: Buffer.concat([size, open(padded(bytes, 4096))]) });
  }
  const rounds = 1000;
  const base = stretch("sha512", salt, password, rounds);
  const close = (purpose, data) => encrypt("aes-256-cbc", hashOf("sha512", base, Buffer.from(purpose, "hex")).subarray(0, 32), salt, padded(data)).toString("base64");
  const [secret, input, bodySalt] = [randomBytes(32), randomBytes(16), randomBytes(16)];
  const parts = [];
  for (let at = 0; at < bytes.length; at += 4096) {
    parts.push(encrypt("aes-256-cbc", secret, hashOf("sha512", bodySalt, uint32(at / 4096)).subarray(0, 16), padded(bytes.subarray(at, at + 4096))));
  }
  const look = 'blockSize="16" keyBits="256" hashSize="64" cipherAlgorithm="AES" cipherChaining="ChainingModeCBC" hashAlgorithm="SHA512"';
  const xml = `${XML}<encryption xmlns="http://schemas.microsoft.com/office/2006/encryption" xmlns:p="http://schemas.microsoft.com/office/2006/keyEncryptor/password"><keyData saltSize="16" ${look} saltValue="${bodySalt.toString("base64")}"/>` +
    `<keyEncryptors><keyEncryptor uri="http://schemas.microsoft.com/office/2006/keyEncryptor/password"><p:encryptedKey spinCount="${rounds}" saltSize="16" ${look} saltValue="${salt.toString("base64")}" ` +
    `encryptedVerifierHashInput="${close("fea7d2763b4b9e79", input)}" encryptedVerifierHashValue="${close("d7aa0f6d3061344e", hashOf("sha512", input))}" encryptedKeyValue="${close("146e0be7abacd0d6", secret)}"/></keyEncryptor></keyEncryptors></encryption>`;
  return makeOle({ EncryptionInfo: Buffer.concat([Buffer.from([4, 0, 4, 0, 0x40, 0, 0, 0]), Buffer.from(xml.padEnd(4200))]), EncryptedPackage: Buffer.concat([size, ...parts, Buffer.alloc(4096)]) });
}

/** An OpenDocument file protected with a password, part by part (ODF 1.2) or as a `whole` (LibreOffice 24.2). */
export async function lockOdf(bytes, password, { whole = false } = {}) {
  const source = await JSZip.loadAsync(bytes);
  const start = hashOf("sha256", Buffer.from(password));
  const salt = randomBytes(16);
  const type = await source.file("mimetype").async("string");
  const entry = (name, size, data) => `<manifest:file-entry manifest:full-path="${name}" manifest:media-type="text/xml" manifest:size="${size}">${data}</manifest:file-entry>`;
  const target = new JSZip();
  target.file("mimetype", type);
  let entries = "";
  if (whole) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", argon2id(start, salt, { t: 3, m: 64, p: 4, dkLen: 32 }), iv);
    target.file("encrypted-package", Buffer.concat([iv, cipher.update(deflateRawSync(bytes)), cipher.final(), cipher.getAuthTag()]));
    entries = entry("encrypted-package", bytes.length, `<manifest:encryption-data><manifest:algorithm manifest:algorithm-name="http://www.w3.org/2009/xmlenc11#aes256-gcm" manifest:initialisation-vector="${iv.toString("base64")}"/>` +
      '<manifest:start-key-generation manifest:start-key-generation-name="http://www.w3.org/2001/04/xmlenc#sha256" manifest:key-size="32"/><manifest:key-derivation manifest:key-derivation-name="urn:org:documentfoundation:names:experimental:office:manifest:argon2id" ' +
      `loext:argon2-iterations="3" loext:argon2-memory="64" loext:argon2-lanes="4" manifest:salt="${salt.toString("base64")}" manifest:key-size="32"/></manifest:encryption-data>`);
  } else {
    const key = pbkdf2Sync(start, salt, 1024, 32, "sha1");
    for (const file of Object.values(source.files)) {
      if (file.dir || /^(mimetype|META-INF)/.test(file.name)) continue;
      const body = await file.async("nodebuffer");
      const plain = deflateRawSync(body);
      const iv = randomBytes(16);
      const fill = 16 - (plain.length % 16);
      target.file(file.name, encrypt("aes-256-cbc", key, iv, Buffer.concat([plain, Buffer.alloc(fill, fill)])));
      entries += entry(file.name, body.length, `<manifest:encryption-data manifest:checksum-type="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0#sha256-1k" manifest:checksum="${hashOf("sha256", plain.subarray(0, 1024)).toString("base64")}">` +
        `<manifest:algorithm manifest:algorithm-name="http://www.w3.org/2001/04/xmlenc#aes256-cbc" manifest:initialisation-vector="${iv.toString("base64")}"/><manifest:start-key-generation manifest:start-key-generation-name="http://www.w3.org/2000/09/xmldsig#sha256" manifest:key-size="32"/>` +
        `<manifest:key-derivation manifest:key-derivation-name="PBKDF2" manifest:key-size="32" manifest:iteration-count="1024" manifest:salt="${salt.toString("base64")}"/></manifest:encryption-data>`);
    }
  }
  target.file("META-INF/manifest.xml", `<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" xmlns:loext="urn:org:documentfoundation:names:experimental:office:xmlns:loext:1.0"><manifest:file-entry manifest:full-path="/" manifest:media-type="${type}"/>${entries}</manifest:manifest>`);
  return target.generateAsync({ type: "nodebuffer" });
}

/** Two sections on one page: plain text, then two columns of different widths with a break between them. */
export function makeColumnRtf() {
  return Buffer.from(["{\\rtf1\\ansi\\deff0{\\fonttbl{\\f0 Arial;}}\\paperw11906\\paperh16838\\margl1440\\margr1440\\margt1440\\margb1440",
    "\\sectd\\pard\\f0\\fs20 Above\\par\\sect",
    "\\sectd\\sbknone\\cols2\\linebetcol\\colno1\\colw2500\\colsr500\\colno2\\colw6026\\pard Left\\par\\column Right\\par\\sect",
    "\\sectd\\sbknone\\pard Below\\par}"].join("\n"), "latin1");
}

/** Changes parts of a package. `edits` maps names to new content or to a function of the old one. */
async function edited(bytes, edits) {
  const archive = await JSZip.loadAsync(bytes);
  for (const [name, edit] of Object.entries(edits)) archive.file(name, typeof edit === "function" ? edit(await archive.file(name).async("string")) : edit);
  return archive.generateAsync({ type: "nodebuffer" });
}

/** The same comment, and what the speaker wrote, in the way of each format. */
export const makeNoted = {
  async docx() {
    const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
    return edited(await makeDocx(), {
      "word/comments.xml": `${XML}<w:comments xmlns:w="${w}"><w:comment w:id="4" w:author="Ann Bee" w:date="2026-01-02T03:04:05Z"><w:p><w:r><w:t>A comment</w:t></w:r></w:p><w:p><w:r><w:t>in two lines</w:t></w:r></w:p></w:comment></w:comments>`,
      "word/document.xml": (text) => text.replace("</w:p><w:sectPr>", '<w:r><w:commentReference w:id="4"/></w:r></w:p><w:sectPr>'),
    });
  },
  async pptx() {
    const names = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';
    return edited(await makePptx(["One", "Two"]), {
      "ppt/slides/_rels/slide2.xml.rels": (text) => text.replace("</Relationships>", `<Relationship Id="rId8" Type="${REL}/notesSlide" Target="../notesSlides/notesSlide1.xml"/><Relationship Id="rId9" Type="${REL}/comments" Target="../comments/comment1.xml"/></Relationships>`),
      "ppt/notesSlides/notesSlide1.xml": `${XML}<p:notes ${names}><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="sldNum"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>2</a:t></a:r></a:p></p:txBody></p:sp><p:sp><p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Say hello</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>`,
      "ppt/comments/comment1.xml": `${XML}<p:cmLst ${names}><p:cm authorId="3" dt="2026-01-02T03:04:05"><p:text>A comment</p:text></p:cm></p:cmLst>`,
      "ppt/commentAuthors.xml": `${XML}<p:cmAuthorLst ${names}><p:cmAuthor id="3" name="Ann Bee"/></p:cmAuthorLst>`,
    });
  },
  odt: async () => edited(await makeOdt(), {
    "content.xml": (text) => text.replace("왼쪽<", '왼쪽<office:annotation><dc:creator xmlns:dc="http://purl.org/dc/elements/1.1/">Ann Bee</dc:creator><text:p>A comment</text:p></office:annotation><'),
  }),
  odp: async () => edited(await makeOdp(), {
    "content.xml": (text) => text.replace(/<\/draw:page>(?=<draw:page draw:name="End")/, '<office:annotation><text:p>A comment</text:p></office:annotation><presentation:notes><draw:frame presentation:class="notes"><draw:text-box><text:p>Say<text:s/>hello</text:p></draw:text-box></draw:frame></presentation:notes></draw:page>'),
  }),
  rtf: async () => Buffer.from("{\\rtf1\\ansi First\\par\\page Second{\\*\\atnid AB}{\\*\\atnauthor Ann Bee}\\chatn{\\*\\annotation{\\*\\atnref 1}A comment}\\par}", "latin1"),
  hwp: () => makeHwp("메모가 있는 문장", { memo: "A comment" }),
  pdf: async () => makePdf(["One", "Two"], { note: "A comment" }),
};

/** A picture of two by two dots: red, green, blue and white. */
export function makeTiff() {
  const tags = [[256, 3, 1, 2], [257, 3, 1, 2], [258, 3, 1, 8], [259, 3, 1, 1], [262, 3, 1, 2], [273, 4, 1, 122], [277, 3, 1, 3], [278, 3, 1, 2], [279, 4, 1, 12]];
  const file = Buffer.alloc(134);
  file.write("II*\0", "latin1");
  file.writeUInt32LE(8, 4);
  file.writeUInt16LE(tags.length, 8);
  tags.forEach(([tag, type, count, value], index) => {
    const at = 10 + index * 12;
    file.writeUInt16LE(tag, at);
    file.writeUInt16LE(type, at + 2);
    file.writeUInt32LE(count, at + 4);
    file.writeUInt32LE(value, at + 8);
  });
  file.set([255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255], 122);
  return file;
}

/** A drawing of LibreOffice, 100 by 50 mm: a red rectangle and a word. */
export function makeSvm() {
  const int = (...values) => Buffer.from(Int32Array.from(values).buffer);
  const short = (...values) => Buffer.from(Int16Array.from(values).buffer);
  const part = (version, ...values) => {
    const body = Buffer.concat(values);
    return Buffer.concat([short(version), int(body.length), body]);
  };
  const map = part(1, short(0), int(0, 0, 1, 1, 1, 1), Buffer.from([1]));
  const word = Buffer.from("Drawn", "utf16le");
  const actions = [
    [132, part(1, int(0), Buffer.from([0]))], [133, part(1, int(0xff0000), Buffer.from([1]))], [103, part(1, int(1000, 1000, 5000, 3000))],
    [138, part(1, part(1, short(5), Buffer.from("Arial"), short(0), int(0, 500), short(-1, 0, 0, 5, 0, 0, 0, 0, 0, 0)))],
    [112, part(1, int(6000, 2000), int(5), word, short(0, 5))],
  ];
  return Buffer.concat([Buffer.from("VCLMTF"), part(1, int(0), map, int(10000, 5000, actions.length)), ...actions.flatMap(([kind, body]) => [short(kind), body])]);
}

/** Pictures in places browsers do not draw them by themselves, a page colour, a form field and a hidden section. */
export const makeDressedOdt = async () => edited(await makeOdt(), {
  "Pictures/a.tif": makeTiff(),
  "Pictures/b.svm": makeSvm(),
  "styles.xml": (text) => text.replace('fo:margin="2cm"/>', 'fo:margin="2cm" fo:background-color="#ffeedd" fo:border="1pt solid #112233" fo:padding="0.5cm"/>'),
  "content.xml": (text) => text.replace("<office:text>", '<office:text><office:forms xmlns:form="urn:oasis:names:tc:opendocument:xmlns:form:1.0"><form:form><form:text form:id="c1" form:current-value="Written"/></form:form></office:forms>')
    .replace("</office:text>", '<text:p><draw:frame text:anchor-type="as-char" svg:width="2cm" svg:height="2cm"><draw:image xlink:href="Pictures/a.tif"/></draw:frame><draw:frame text:anchor-type="as-char" svg:width="4cm" svg:height="2cm"><draw:image xlink:href="Pictures/b.svm"/></draw:frame>' +
      '<draw:control text:anchor-type="as-char" svg:width="4cm" svg:height="1cm" draw:control="c1"/></text:p><text:section text:is-hidden="true" text:name="x"><text:p>Unseen</text:p></text:section></office:text>'),
});

/** Slides with words between curves, a tiled shape, upright words in a table and bars side by side. */
export const makeDressedPptx = async () => edited(await makePptx(["Bent words"], { chart: true }), {
  "ppt/media/a.tif": makeTiff(),
  "ppt/slides/_rels/slide1.xml.rels": (text) => text.replace("</Relationships>", `<Relationship Id="rId7" Type="${REL}/image" Target="../media/a.tif"/></Relationships>`),
  "ppt/slides/slide1.xml": (text) => text.replace("<a:bodyPr/>", '<a:bodyPr><a:prstTxWarp prst="textWave1"><a:avLst/></a:prstTxWarp></a:bodyPr>')
    .replace("</p:spTree>", '<p:sp><p:nvSpPr><p:cNvPr id="8" name="Tiles"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="8229600" y="914400"/><a:ext cx="1828800" cy="1828800"/></a:xfrm><a:prstGeom prst="rect"/><a:blipFill><a:blip r:embed="rId7"/><a:tile/></a:blipFill></p:spPr></p:sp>' +
      '<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="9" name="Table"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="8229600" y="3657600"/><a:ext cx="1828800" cy="1828800"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr/><a:tblGrid><a:gridCol w="1828800"/></a:tblGrid><a:tr h="1828800"><a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>Upright</a:t></a:r></a:p></a:txBody><a:tcPr vert="vert270"/></a:tc></a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame></p:spTree>'),
});

/** A watermark, a shape with points of its own and one at the right margin. */
export function makeShapesRtf() {
  const shape = (place, props) => `{\\shp{\\*\\shpinst\\shpleft0\\shptop${place}\\shpright3000\\shpbottom${place + 1500}\\shpbxmargin\\shpbymargin\\shpwr3${Object.entries(props).map(([name, value]) => `{\\sp{\\sn ${name}}{\\sv ${value}}}`).join("")}}}`;
  return Buffer.from("{\\rtf1\\ansi\\paperw11906\\paperh16838\\margl1440\\margr1440\\margt1440\\margb1440 Words" +
    shape(0, { shapeType: 136, gtextUNICODE: "DRAFT", gtextFont: "Arial", fillColor: 255, fLine: 0, posh: 2, posv: 2, posrelv: 0 }) +
    shape(2000, { shapeType: 0, geoRight: 100, geoBottom: 100, pVerticies: "8;3;(0,0);(100,0);(50,100)", pSegmentInfo: "2;4;16384;2;24577;32768", fillColor: 65280 }) +
    shape(5000, { shapeType: 5, posh: 3 }) + "\\par}", "latin1");
}
