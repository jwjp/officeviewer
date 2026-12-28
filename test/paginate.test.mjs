import assert from "node:assert/strict";
import { test } from "node:test";
import { layoutPages, pageStarts } from "../web/frame/paginate.js";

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

const parts = (pages) => pages.map((page) => page.parts.map(({ band, columns }) => [band, ...columns.map((column) => column.join("-"))].join(" ")));

test("notes take room on the page of their mark", () => {
  const blocks = stack(30, 30, 30, 30);
  assert.deepEqual(parts(layoutPages([{ blocks }], 100)), [["0 0-3"], ["0 3-4"]]);
  blocks[1].notes = 20;
  assert.deepEqual(parts(layoutPages([{ blocks }], 100, 10)), [["0 0-2"], ["0 2-4"]]);
  // The mark moves with its note when both do not fit.
  blocks[1].notes = 60;
  assert.deepEqual(parts(layoutPages([{ blocks }], 100, 10)), [["0 0-1"], ["0 1-2"], ["0 2-4"]]);
});

test("columns fill one after the other and go on on the next page", () => {
  const blocks = stack(...Array(9).fill(25));
  assert.deepEqual(parts(layoutPages([{ blocks, columns: 2 }], 100)), [["0 0-4 4-8"], ["0 8-9"]]);
  assert.deepEqual(parts(layoutPages([{ blocks: stack(50, 25), columns: 1 }, { blocks, columns: 2 }], 100)),
    [["0 0-2", "1 0-1 1-2"], ["1 2-6 6-9"]]);
  const broken = stack(10, 10, 10);
  broken[1].breaks = true;
  assert.deepEqual(parts(layoutPages([{ blocks: broken, columns: 2 }], 100)), [["0 0-1 1-3"]]);
});

test("the columns of a section end together", () => {
  const blocks = stack(...Array(6).fill(10));
  assert.deepEqual(parts(layoutPages([{ blocks, columns: 2, balanced: true }, { blocks: stack(60) }], 100)), [["0 0-3 3-6", "1 0-1"]]);
});

test("a layout always ends and keeps every block once", () => {
  for (const available of [1, 40, 95]) for (const columns of [1, 2, 3]) for (const balanced of [false, true]) {
    const bands = [stack(30, [20, true], 120, 10), stack(...Array(13).fill([35, true])), stack(5, 300, 5)]
      .map((blocks) => ({ blocks: blocks.map((block, index) => ({ ...block, notes: index % 3 ? 0 : 25 })), columns, balanced, lead: 7 }));
    const seen = [[], [], []];
    for (const page of layoutPages(bands, available, 9)) for (const part of page.parts) for (const [from, to] of part.columns) {
      assert.ok(to > from);
      seen[part.band].push([from, to]);
    }
    seen.forEach((all, band) => {
      assert.equal(all[0][0], 0);
      assert.equal(all.at(-1)[1], bands[band].blocks.length);
      all.slice(1).forEach(([from], index) => assert.equal(from, all[index][1]));
    });
  }
});

test("a repeated heading takes room on every page", () => {
  const blocks = stack(20, 30, 30, 30, 30).map((block, index) => (index ? { ...block, head: 20 } : block));
  assert.deepEqual(parts(layoutPages([{ blocks }], 100)), [["0 0-3"], ["0 3-5"]]);
  assert.deepEqual(pageStarts(blocks, 75), [0, 2, 3, 4]);
});

test("a long note starts on the page of its mark and goes on on the next ones", () => {
  const blocks = stack(30, 30, 30);
  Object.assign(blocks[0], { notes: 200, least: 20, marks: [{ id: "a", units: Array(20).fill(10) }] });
  const pages = layoutPages([{ blocks }], 100, 10);
  assert.deepEqual(pages[0], { parts: [{ band: 0, columns: [[0, 1]] }], notes: [{ id: "a", from: 0, to: 6 }] });
  // Later pages keep room for text.
  assert.deepEqual(pages[1].notes, [{ id: "a", from: 6, to: 12 }]);
  assert.deepEqual(pages.flatMap((page) => page.notes).at(-1).to, 20);
  assert.deepEqual(pages.flatMap((page) => page.parts).at(-1).columns, [[2, 3]]);
});

test("columns of different widths go on at the same word", () => {
  // The same 12 words: two in a line of the first column, four in one of the second.
  const lines = (count, words) => stack(...Array(count).fill(10)).map((block, index) => ({ ...block, order: 1, offset: index * words }));
  const sets = [lines(6, 2), lines(3, 4)];
  assert.deepEqual(parts(layoutPages([{ blocks: sets[0], sets, columns: 2 }], 20)), [["0 0-2 1-3"]]);
  assert.deepEqual(parts(layoutPages([{ blocks: sets[0], sets, columns: 2 }], 10)), [["0 0-1 0-1"], ["0 2-3 1-2"], ["0 4-5 2-3"]]);
});
