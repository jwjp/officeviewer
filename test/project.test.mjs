import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

const read = (name) => readFile(join(import.meta.dirname, "..", name), "utf8");

test("both languages have the same texts and the page uses only known ones", async () => {
  globalThis.localStorage ??= { getItem: () => null, setItem() {} };
  const { textsOf } = await import("../web/i18n.js");
  const keys = Object.keys(textsOf("ko")).sort();
  assert.deepEqual(Object.keys(textsOf("en")).sort(), keys);
  for (const [, key] of (await read("web/index.html")).matchAll(/data-t(?:-title|-placeholder)?="(\w+)"/g)) {
    assert.ok(keys.includes(key), key);
  }
});

test("versions and file types agree everywhere", async () => {
  const { version } = JSON.parse(await read("package.json"));
  assert.equal(JSON.parse(await read("src-tauri/tauri.conf.json")).version, version);
  assert.match(await read("src-tauri/Cargo.toml"), new RegExp(`^version = "${version}"`, "m"));

  const list = (text, pattern) => [...text.matchAll(pattern)].map((match) => match[1]).sort();
  const rust = (await read("src-tauri/src/lib.rs")).match(/EXTENSIONS: &\[&str\] = &\[([^\]]+)\]/)[1];
  const expected = list(rust, /"(\w+)"/g);
  const page = (await read("web/index.html")).match(/accept="([^"]+)"/)[1];
  const hooks = await read("src-tauri/windows/installer-hooks.nsh");
  assert.deepEqual(list(page, /\.(\w+)/g), expected);
  assert.deepEqual(list(hooks, /OFFICEVIEW_REGISTER "(\w+)"/g), expected);
  assert.deepEqual(list(hooks, /OFFICEVIEW_UNREGISTER "(\w+)"/g), expected);
  assert.deepEqual(list(await read("packaging/windows/AppxManifest.xml"), /<uap:FileType>\.(\w+)</g), expected);
});
