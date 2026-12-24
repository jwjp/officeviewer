import assert from "node:assert/strict";
import { test } from "node:test";
import { detectFormat } from "../web/formats.js";
import { makeDocx, makeEpub, makeHwp, makeOdp, makeOdt, makePdf, makePptx, makeRtf, makeZip } from "./fixtures.mjs";

const ascii = (text) => new Uint8Array(Buffer.from(text, "latin1"));

/** A compound file whose directory holds only the given stream names. */
function ole(names) {
  const bytes = new Uint8Array(512 * 6);
  const view = new DataView(bytes.buffer);
  bytes.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  view.setUint16(30, 9, true);
  view.setUint32(48, 1, true);
  view.setUint32(76, 0, true);
  // The table in sector 0 chains directory sectors 1 and 2.
  view.setUint32(512 + 4, 2, true);
  view.setUint32(512 + 8, 0xfffffffe, true);
  names.forEach((name, index) => {
    const at = 512 * 2 + index * 128;
    [...name].forEach((char, offset) => view.setUint16(at + offset * 2, char.charCodeAt(0), true));
    view.setUint16(at + 64, (name.length + 1) * 2, true);
  });
  return bytes;
}

test("documents are recognized from their content", async () => {
  assert.deepEqual(await detectFormat(makePdf(["a"])), { format: "pdf" });
  assert.deepEqual(await detectFormat(ascii(`junk\n%PDF-1.7${" ".repeat(20)}`)), { format: "pdf" });
  assert.deepEqual(await detectFormat(await makeDocx()), { format: "docx" });
  assert.deepEqual(await detectFormat(await makeOdt()), { format: "odt" });
  assert.deepEqual(await detectFormat(await makeEpub()), { format: "epub" });
  assert.deepEqual(await detectFormat(await makeOdp()), { format: "odp" });
  assert.deepEqual(await detectFormat(makeRtf()), { format: "rtf" });
  // Some files have the entry with their type further back.
  const drawing = "application/vnd.oasis.opendocument.";
  assert.deepEqual(await detectFormat(await makeZip({ "content.xml": "a", mimetype: `${drawing}presentation-template` }, "STORE")), { format: "odp" });
  assert.deepEqual(await detectFormat(await makeZip({ mimetype: `${drawing}graphics` }, "STORE")), { problem: "notYet" });
  // Others were packed again, which compressed that entry.
  for (const [type, found] of [["text", { format: "odt" }], ["presentation", { format: "odp" }], ["spreadsheet", { problem: "spreadsheet" }]]) {
    assert.deepEqual(await detectFormat(await makeZip({ "content.xml": "a", mimetype: drawing + type }, "DEFLATE")), found);
  }
  const broken = Buffer.from(await makeZip({ mimetype: `${drawing}text` }, "DEFLATE"));
  broken.fill(0xff, 38, 60);
  assert.deepEqual(await detectFormat(broken), { problem: "unknown" });
  assert.deepEqual(await detectFormat(await makePptx(["a"])), { format: "pptx" });
  assert.deepEqual(await detectFormat(await makeHwp("가")), { format: "hwp" });
  assert.deepEqual(await detectFormat(await makeHwp("가", { format: "hwpx" })), { format: "hwpx" });
  assert.deepEqual(await detectFormat(ascii("HWP Document File V3.00 \x1a")), { format: "hwp" });
});

test("older and protected Office files get their own explanation", async () => {
  assert.deepEqual(await detectFormat(ole(["Root Entry", "WordDocument"])), { problem: "legacyDoc" });
  assert.deepEqual(await detectFormat(ole(["Root Entry", "a", "b", "c", "PowerPoint Document"])), { problem: "legacyPpt" });
  assert.deepEqual(await detectFormat(ole(["Root Entry", "EncryptionInfo", "EncryptedPackage"])), { problem: "encryptedOffice" });
  assert.deepEqual(await detectFormat(ole(["Root Entry", "Workbook"])), { problem: "spreadsheet" });
  assert.deepEqual(await detectFormat(ole(["Root Entry"])), { problem: "unknown" });
});

test("other, damaged and oversized archives are refused", async () => {
  assert.deepEqual(await detectFormat(await makeZip({ "xl/workbook.xml": "" })), { problem: "spreadsheet" });
  assert.deepEqual(await detectFormat(await makeZip({ "META-INF/container.xml": "" })), { format: "epub" });
  assert.deepEqual(await detectFormat(await makeZip({ "readme.txt": "" })), { problem: "unknown" });
  const docx = await makeDocx();
  assert.deepEqual(await detectFormat(docx.subarray(0, docx.length - 200)), { problem: "damaged" });
  const claimed = Buffer.from(await makeZip({ "word/document.xml": "a" }));
  claimed.writeUInt32LE(0xfffffff0, claimed.indexOf(Buffer.from([0x50, 0x4b, 1, 2])) + 24);
  assert.deepEqual(await detectFormat(claimed), { problem: "tooLargeUnpacked" });
  for (const bytes of ["", "P", "PK", "%PD", "hello"]) {
    assert.ok((await detectFormat(ascii(bytes))).problem, JSON.stringify(bytes));
  }
});
