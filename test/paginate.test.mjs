import assert from "node:assert/strict";
import { test } from "node:test";
import { pageStarts } from "../web/frame/paginate.js";

const stack = (...items) => {
  let top = 0;
  return items.map((item) => {
    const [height, glued = false] = [item].flat();
    const block = { top, bottom: top + height, glued };
    top += height;
    return block;
  });
};

test("blocks fill a page before the next one starts", () => {
  assert.deepEqual(pageStarts([], 100), []);
  assert.deepEqual(pageStarts(stack(50, 50), 100), [0]);
  assert.deepEqual(pageStarts(stack(50, 50, 50, 50, 50), 100), [0, 2, 4]);
});

test("a heading moves to the page of its text", () => {
  assert.deepEqual(pageStarts(stack(60, [20, true], 50, 30), 100), [0, 1]);
  assert.deepEqual(pageStarts(stack(60, [10, true], [10, true], 50), 100), [0, 1]);
});

test("blocks taller than a page get their own page and always end", () => {
  assert.deepEqual(pageStarts(stack(300, 50, 300, 300), 100), [0, 1, 2, 3]);
  assert.deepEqual(pageStarts(stack([60, true], [60, true], [60, true]), 100), [0, 1, 2]);
});
