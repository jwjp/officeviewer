import assert from "node:assert/strict";
import { test } from "node:test";
import { pages, shared } from "../site/pages.mjs";

test("every page has its own title, description and texts in both languages", () => {
  const seen = new Set();
  assert.deepEqual(Object.keys(shared.ko).sort(), Object.keys(shared.en).sort());
  for (const page of pages) {
    assert.deepEqual(Object.keys(page.ko).sort(), Object.keys(page.en).sort(), page.path);
    for (const { title, description, can, know } of [page.en, page.ko]) {
      assert.ok(!seen.has(title) && !seen.has(description), title);
      seen.add(title).add(description);
      assert.ok(title.length <= 70 && description.length <= 160, title);
      assert.ok(can.length && know.length);
    }
    assert.equal(page.en.can.length, page.ko.can.length);
    assert.equal(page.en.know.length, page.ko.know.length);
  }
});
