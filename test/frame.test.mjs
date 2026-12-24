import assert from "node:assert/strict";
import { test } from "node:test";
import { bitmapFile, pictureInMetafile } from "../web/frame/metafile.js";
import { readRtf } from "../web/frame/rtf-reader.js";
import { calculator, fitPath, shapeOutline } from "../web/frame/shapes.js";
import { makeRtf } from "./fixtures.mjs";

const rtf = (body) => readRtf(Buffer.from(`{\\rtf1\\ansi\\uc1 ${body}}`, "latin1"));
const textOf = (blocks) => blocks.flatMap((block) => block.runs ?? []).map((run) => run.text ?? "").join("");

test("RTF text is read in the encoding of its font", () => {
  const [section] = readRtf(makeRtf()).sections;
  const [heading, sentence] = section.blocks;
  assert.equal(textOf([heading]), "첫 제목");
  assert.equal(heading.props.outline, 0);
  assert.match(textOf([sentence]), /^나누어진 한글 문장/);
  assert.equal(section.blocks.filter((block) => block.rows).length, 1);
  assert.equal(section.page.width, 11906);
});

test("RTF skips what it does not know, and only when the file says so", () => {
  assert.equal(textOf(rtf("a{\\*\\nothing hidden}b\\par").sections[0].blocks), "ab");
  // The mark only counts at the start of a group.
  assert.equal(textOf(rtf("{a\\*\\cs7 b}\\par").sections[0].blocks), "ab");
  assert.equal(textOf(rtf("\\u8364?\\'80\\par").sections[0].blocks), "€€");
});

test("broken RTF still gives the text before the damage", () => {
  assert.equal(textOf(rtf("one {\\b two").sections[0].blocks), "one two");
  assert.ok(readRtf(Buffer.from("{\\rtf1 }}}} \\'zz \\u99999999 \\bin999999 x")).sections);
  // Refused instead of running out of memory.
  assert.throws(() => readRtf(Buffer.from(`{\\rtf1 ${"{".repeat(100000)}x`)), /nested/);
});

test("shape formulas are worked out, and loops end", () => {
  const equations = new Map([["f0", "$0 *2"], ["f1", "if(?f0 -10,max(?f0 ,3),-1)"], ["loop", "?loop +1"]]);
  const calculate = calculator(equations, [8], { width: 100 });
  assert.equal(calculate("?f1"), 16);
  assert.equal(calculate("width"), 100);
  assert.doesNotThrow(() => calculate("?loop"));
});

test("outlines are scaled to the size of the shape", () => {
  const { parts } = shapeOutline({ path: "M 0 0 L 100 0 100 100 Z N", viewBox: [0, 0, 100, 100] }, 50, 20);
  assert.equal(parts.length, 1);
  assert.match(parts[0].d, /^M0 0L50 0L50 20Z$/);
  assert.match(fitPath("M10 10L20 20", [10, 10, 10, 10], 100, 50), /^M0 0 L100 50 $/);
});

test("a picture inside a metafile becomes a BMP", () => {
  const dib = new Uint8Array(40 + 64);
  const view = new DataView(dib.buffer);
  view.setUint32(0, 40, true);
  view.setUint16(14, 24, true);
  const file = bitmapFile(dib);
  assert.equal(String.fromCharCode(file[0], file[1]), "BM");
  assert.equal(new DataView(file.buffer).getUint32(10, true), 54);

  // An 18-byte header, then one StretchDIB record.
  const wmf = new Uint8Array(18 + 28 + dib.length);
  const out = new DataView(wmf.buffer);
  out.setUint16(2, 9, true);
  out.setUint32(18, (28 + dib.length) / 2, true);
  out.setUint16(22, 0x0f43, true);
  wmf.set(dib, 46);
  assert.deepEqual(pictureInMetafile(wmf), file);
  assert.equal(pictureInMetafile(wmf.subarray(0, 60)), null);
  assert.equal(pictureInMetafile(new Uint8Array(3)), null);
});
