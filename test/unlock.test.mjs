import assert from "node:assert/strict";
import { test } from "node:test";
import { detectFormat } from "../web/formats.js";
import { openOle } from "../web/ole.js";
import { unlockOdf } from "../web/unlock/odf.js";
import { unlockOffice } from "../web/unlock/office.js";
import { lockOdf, lockOffice, makeHwp, makeLongDocx, makeOdt, makeOle, makePptx } from "./fixtures.mjs";

const bytesOf = (buffer) => new Uint8Array(buffer);

test("streams of an OLE file are read, small ones too", async () => {
  const hwp = openOle(bytesOf(await makeHwp("가")));
  assert.match(new TextDecoder("latin1").decode(hwp.read("FileHeader")), /^HWP Document File/);
  // Large enough to need more places for its table than the header holds.
  const large = new Uint8Array(8 * 1024 * 1024).map((_, index) => index % 251);
  const file = openOle(bytesOf(makeOle({ Large: Buffer.from(large.subarray(0, 7_000_000)) })));
  assert.deepEqual(Buffer.compare(Buffer.from(file.read("Large")), Buffer.from(large.subarray(0, 7_000_000))), 0);
  assert.equal(file.read("Other"), null);
  assert.equal(openOle(new Uint8Array(600)), null);
});

test("damaged OLE files end", () => {
  const file = makeOle({ EncryptionInfo: Buffer.alloc(5000), EncryptedPackage: Buffer.alloc(5000) });
  for (let seed = 1; seed < 200; seed += 1) {
    const broken = bytesOf(file);
    for (let step = 0; step < 12; step += 1) broken[8 + ((seed * 7919 + step * 104729) % 2000)] = (seed * 31 + step * 17) & 255;
    try {
      unlockOffice(broken, "a");
    } catch (error) {
      assert.ok(error instanceof Error);
    }
  }
});

test("Word and PowerPoint files open with their password only", async () => {
  const plain = await makeLongDocx(300, 20, 40);
  for (const agile of [true, false]) {
    const locked = bytesOf(lockOffice(plain, "비밀 Pass1!", { agile }));
    assert.deepEqual(await detectFormat(locked), { locked: "office" });
    assert.throws(() => unlockOffice(locked, "비밀 pass1!"), { code: "wrong" });
    assert.deepEqual(Buffer.from(unlockOffice(locked, "비밀 Pass1!")), plain);
  }
  const slides = lockOffice(await makePptx(["a"]), "x");
  assert.deepEqual(await detectFormat(unlockOffice(bytesOf(slides), "x")), { format: "pptx" });
  assert.throws(() => unlockOffice(bytesOf(makeOle({ EncryptedPackage: Buffer.alloc(5000) })), "x"), { code: "unsupported" });
});

test("OpenDocument files open with their password only", async () => {
  const plain = await makeOdt();
  for (const whole of [true, false]) {
    const locked = bytesOf(await lockOdf(plain, "비밀", { whole }));
    assert.deepEqual(await detectFormat(locked), { locked: "odf" });
    await assert.rejects(unlockOdf(locked, "wrong"), { code: "wrong" });
    assert.deepEqual(await detectFormat(await unlockOdf(locked, "비밀")), { format: "odt" });
  }
  await assert.rejects(unlockOdf(bytesOf(await makeOdt({ encrypted: true })), "x"), { code: "unsupported" });
});
