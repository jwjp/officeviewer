import assert from "node:assert/strict";
import { test } from "node:test";
import { formatNumber } from "../web/frame/numbering.js";

test("numbers follow the format of the document", () => {
  const row = (format, ...numbers) => numbers.map((number) => formatNumber(number, format)).join(" ");
  assert.equal(row("1", 1, 12), "1 12");
  assert.equal(row("01", 7, 12), "07 12");
  assert.equal(row("a", 1, 26, 27, 52, 53), "a z aa az ba");
  assert.equal(row("I", 4, 9, 14, 2026), "IV IX XIV MMXXVI");
  assert.equal(row("가, 나, 다, ...", 1, 3, 14, 15), "가 다 하 15");
  assert.equal(row("①, ②, ③, ...", 2, 21), "② 21");
  assert.equal(row("", 3), "");
});
