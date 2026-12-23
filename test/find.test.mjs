import assert from "node:assert/strict";
import { test } from "node:test";
import { buildIndex, findMatches } from "../web/find.js";

const items = (...texts) => texts.map((str) => ({ str }));

test("matches cross runs and ignore case and white space", () => {
  const index = buildIndex(items("국 민 권", "익 위원회 Hello", " World"));
  assert.deepEqual(findMatches(index, "국민권익"), [{ from: { item: 0, offset: 0 }, to: { item: 1, offset: 1 } }]);
  assert.deepEqual(findMatches(index, "hello world"), [{ from: { item: 1, offset: 6 }, to: { item: 2, offset: 6 } }]);
});

test("control characters between words count as white space", () => {
  assert.equal(findMatches(buildIndex(items("Technology\u0002Acceptance")), "technology acceptance").length, 1);
});

test("matches do not cross separate blocks", () => {
  assert.equal(findMatches(buildIndex(items("ab", "cd"), true), "bc").length, 0);
  assert.equal(findMatches(buildIndex([{ str: "ab", breakAfter: true }, { str: "cd" }]), "bc").length, 0);
  assert.equal(findMatches(buildIndex(items("ab", "cd")), "bc").length, 1);
});

test("empty queries find nothing and the limit is kept", () => {
  const index = buildIndex(items("aaaa"));
  assert.equal(findMatches(index, " \u0000 ").length, 0);
  assert.equal(findMatches(index, "aa").length, 2);
  assert.equal(findMatches(index, "a", 3).length, 3);
});

test("offsets stay right when lower case is longer", () => {
  assert.deepEqual(findMatches(buildIndex(items("İx")), "x"), [{ from: { item: 0, offset: 1 }, to: { item: 0, offset: 2 } }]);
});
