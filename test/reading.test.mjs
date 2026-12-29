import assert from "node:assert/strict";
import { test } from "node:test";
import { dateOf } from "../web/about.js";
import { fontKey, mix } from "../web/frame/epub-fonts.js";
import { paperFor } from "../web/paper.js";
import { reloadOf, shortcutOf } from "../web/shortcuts.js";
import { Trail } from "../web/trail.js";
import { wheelFactor } from "../web/zoom.js";

test("the way back is kept in order and has an end", () => {
  const view = { at: 0, place() { return this.at; }, setPlace(at) { this.at = at; } };
  const reports = [];
  const trail = new Trail(view, ({ possible }) => reports.push(possible));
  trail.back();
  for (const next of [5, 9]) {
    trail.mark();
    view.at = next;
  }
  trail.back();
  assert.equal(view.at, 5);
  trail.back();
  assert.equal(view.at, 0);
  assert.deepEqual(reports, [true, true, true, false]);
  for (let index = 0; index < 80; index += 1) trail.mark();
  assert.equal(trail.places.length, 50);
});

test("every paper size is named once", () => {
  const { css, names } = paperFor([{ width: 600, height: 800 }, { width: 800, height: 600 }, { width: 600.001, height: 800 }]);
  assert.deepEqual(names, ["sheet-0", "sheet-1", "sheet-0"]);
  assert.equal(css.match(/@page/g).length, 3);
  assert.match(css, /^@page \{ size: 600px 800px;/);
});

test("dates of PDF files and XML are read", () => {
  assert.equal(dateOf("D:20260102030405+09'00'").toISOString(), "2026-01-01T18:04:05.000Z");
  assert.equal(dateOf("D:20260102030405Z").toISOString(), "2026-01-02T03:04:05.000Z");
  assert.equal(dateOf("D:2026").getFullYear(), 2026);
  assert.equal(dateOf("2026-01-02T03:04:05Z").toISOString(), "2026-01-02T03:04:05.000Z");
  assert.equal(dateOf("yesterday"), undefined);
  assert.equal(dateOf(undefined), undefined);
});

test("a wheel zooms in steps and a trackpad smoothly", () => {
  assert.equal(wheelFactor({ deltaY: -100 }), 1.1);
  assert.equal(wheelFactor({ deltaY: 3, deltaMode: 1 }), 1 / 1.1);
  assert.ok(wheelFactor({ deltaY: -2 }) > 1 && wheelFactor({ deltaY: -2 }) < 1.03);
});

test("fonts of books are mixed with the right id", () => {
  const ids = ["isbn 123", "urn:uuid:01234567-89ab-cdef-0123-456789abcdef"];
  const adobe = fontKey("http://ns.adobe.com/pdf/enc#RC", ids);
  assert.deepEqual([...adobe.key.slice(0, 3), adobe.key.length, adobe.length], [0x01, 0x23, 0x45, 16, 1024]);
  assert.equal(fontKey("http://ns.adobe.com/pdf/enc#RC", ["isbn 123"]), null);
  const idpf = fontKey("http://www.idpf.org/2008/embedding", ids);
  assert.deepEqual([idpf.key.length, idpf.length], [20, 1040]);
  const font = Uint8Array.from({ length: 2000 }, (_, index) => index % 251);
  const mixed = mix(font.slice(), idpf);
  assert.notDeepEqual(mixed.slice(0, 1040), font.slice(0, 1040));
  assert.deepEqual(mixed.slice(1040), font.slice(1040));
  assert.deepEqual(mix(mixed, idpf), font);
});

test("keys", () => {
  const key = (name, more = {}) => ({ key: name, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...more });
  assert.equal(shortcutOf(key("ArrowLeft", { altKey: true })), "back");
  assert.equal(shortcutOf(key("f", { altKey: true })), null);
  assert.equal(shortcutOf(key("ArrowLeft")), null);
  assert.equal(reloadOf(key("F5")), "present");
  assert.equal(reloadOf(key("r", { ctrlKey: true })), "stay");
  assert.equal(reloadOf(key("r")), null);
});
