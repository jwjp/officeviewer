import assert from "node:assert/strict";
import { test } from "node:test";
import { chartToSvg, scaleFor } from "../web/frame/chart.js";
import { bitmapFile, metafileToSvg } from "../web/frame/metafile.js";
import { formatValue } from "../web/frame/number-format.js";
import { readRtf } from "../web/frame/rtf-reader.js";
import { calculator, fitPath, shapeOutline } from "../web/frame/shapes.js";
import { readTiff } from "../web/frame/tiff.js";
import { makeEmf, makeRtf, makeSvm, makeTiff } from "./fixtures.mjs";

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

test("Windows drawings become SVG", () => {
  const svg = metafileToSvg(new Uint8Array(makeEmf()));
  assert.match(svg, /viewBox="0 0 1000 500"/);
  assert.match(svg, /<path d="M100 100L500 100L500 300L100 300Z" fill="#ff0000"/);
  assert.match(svg, />Drawn<\/text>/);

  // An 18-byte header, then one StretchDIB record with a 4 by 4 picture.
  const dib = new Uint8Array(40 + 48);
  const view = new DataView(dib.buffer);
  [[0, 40], [4, 4], [8, 4]].forEach(([at, value]) => view.setUint32(at, value, true));
  view.setUint16(14, 24, true);
  assert.equal(new DataView(bitmapFile(dib).buffer).getUint32(10, true), 54);
  const wmf = new Uint8Array(18 + 28 + dib.length);
  const out = new DataView(wmf.buffer);
  out.setUint16(2, 9, true);
  out.setUint32(18, (28 + dib.length) / 2, true);
  out.setUint16(22, 0x0f43, true);
  out.setUint32(24, 0xcc0020, true);
  [30, 32, 38, 40].forEach((at) => out.setInt16(at, 4, true));
  wmf.set(dib, 46);
  assert.match(metafileToSvg(wmf), /<image width="4" height="4"[^>]*href="data:image\/bmp;base64,Qk/);
});

test("damaged drawings are left out", () => {
  const emf = new Uint8Array(makeEmf());
  for (let length = 0; length < emf.length; length += 7) assert.doesNotThrow(() => metafileToSvg(emf.subarray(0, length)));
  for (let at = 88; at < emf.length; at += 3) assert.doesNotThrow(() => metafileToSvg(emf.with(at, 255)));
  assert.equal(metafileToSvg(new Uint8Array(3)), null);
});

test("chart axes use round numbers", () => {
  assert.deepEqual(scaleFor([2, 9.6], {}, 300).ticks, [0, 2, 4, 6, 8, 10, 12]);
  assert.equal(scaleFor([95, 100], {}, 300).min > 0, true);
  assert.deepEqual(scaleFor([1, 1000], { log: 10 }).ticks, [1, 10, 100, 1000]);
  for (const values of [[], [0], [-5, -5], [NaN, 1e300], [1e-300, 2e-300]]) assert.ok(scaleFor(values).ticks.length < 260);
});

test("charts show names and values, and escape them", () => {
  const series = [{ name: "<b>", values: [1, null, -3], categories: ["a", "b", "c"], labels: { value: true } }];
  for (const kind of ["bar", "line", "area", "pie", "radar", "scatter", "bubble", "stock"]) {
    const svg = chartToSvg({ title: { text: "A & B" }, legend: { side: "b" }, groups: [{ kind, series: structuredClone(series) }], y: { grid: {} } }, 400, 300);
    assert.match(svg, /A &#38; B/);
    assert.doesNotMatch(svg, /<b>|NaN|Infinity|undefined/, kind);
  }
});

test("number formats", () => {
  const cases = [[0.256, "0%", "26%"], [1234567.891, "#,##0.00", "1,234,567.89"], [-3, "0.0;(0.0)", "(3.0)"], [1.5, "0.0##", "1.5"], [44197, "yyyy-mm-dd", "2021-01-01"], [0.75, "h:mm AM/PM", "6:00 PM"], [2500000, '0.0,,"M"', "2.5M"], [7, '[$₩-412]#,##0', "₩7"], [0.1 + 0.2, "General", "0.3"]];
  for (const [value, code, text] of cases) assert.equal(formatValue(value, code), text, code);
});

test("drawings of LibreOffice become SVG", () => {
  const svg = metafileToSvg(new Uint8Array(makeSvm()));
  assert.match(svg, /<path d="M37\.8 37\.8L188\.98 37\.8L188\.98 113\.39L37\.8 113\.39Z" fill="#ff0000"/);
  assert.match(svg, />Drawn<\/text>/);
  // Damaged ones end.
  for (let length = 0; length < makeSvm().length; length += 7) metafileToSvg(new Uint8Array(makeSvm().subarray(0, length)));
});

test("TIFF pictures are read", async () => {
  const { width, height, dots } = await readTiff(new Uint8Array(makeTiff()));
  assert.deepEqual([width, height], [2, 2]);
  assert.deepEqual([...dots], [255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255]);
});
