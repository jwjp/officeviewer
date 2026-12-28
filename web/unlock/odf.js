// Opens ODT and ODP files that are protected with a password: AES as in ODF 1.2, and the
// form LibreOffice has used since version 24.2, where the whole file is one encrypted part.
import { gcm } from "@noble/ciphers/aes.js";
import { argon2id } from "@noble/hashes/argon2.js";
import { sha1 } from "@noble/hashes/legacy.js";
import { sha256 } from "@noble/hashes/sha2.js";
import JSZip from "jszip";
import { attributesOf, decryptCbc, failure, fromBase64, same } from "./shared.js";

const MAX_UNPACKED = 1024 * 1024 * 1024;
// Settings, macros and previews are not shown, and every part takes time to open.
const UNUSED = /^(Thumbnails|Configurations2|Basic|META-INF)\/|^(settings|meta|layout-cache|manifest)\.?(xml|rdf)?$/;

async function inflate(bytes, limit) {
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  const parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel();
      throw failure("unsupported");
    }
    parts.push(value);
  }
  return new Uint8Array(await new Blob(parts).arrayBuffer());
}

/** Turns the password into the key of one part. Parts with the same salt share it. */
async function keyOf(entry, password, known) {
  const start = attributesOf(entry, "start-key-generation")?.["start-key-generation-name"] ?? "SHA1";
  const from = attributesOf(entry, "key-derivation") ?? {};
  const length = Number(from["key-size"] ?? 16);
  const salt = fromBase64(from.salt);
  const id = JSON.stringify([start, from]);
  if (known.has(id)) return known.get(id);
  const hashed = (/sha256$/i.test(start) ? sha256 : sha1)(new TextEncoder().encode(password));
  let key;
  if (/argon2id$/i.test(from["key-derivation-name"] ?? "")) {
    const [t, m, p] = ["iterations", "memory", "lanes"].map((name) => Number(from[`argon2-${name}`]));
    if (!(t >= 1 && t <= 20 && m >= 8 && m <= 2 ** 20 && p >= 1 && p <= 16)) throw failure("unsupported");
    key = argon2id(hashed, salt, { t, m, p, dkLen: length });
  } else {
    const rounds = Number(from["iteration-count"]);
    if (!/pbkdf2/i.test(from["key-derivation-name"] ?? "") || !(rounds >= 1 && rounds <= 10_000_000)) throw failure("unsupported");
    const base = await crypto.subtle.importKey("raw", hashed, "PBKDF2", false, ["deriveBits"]);
    key = new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-1", salt, iterations: rounds }, base, length * 8));
  }
  known.set(id, key);
  return key;
}

async function openPart(entry, data, password, known, limit) {
  const { "algorithm-name": algorithm = "", "initialisation-vector": vector } = attributesOf(entry, "algorithm") ?? {};
  const iv = fromBase64(vector);
  if (/#aes\d+-gcm$/.test(algorithm)) {
    const key = await keyOf(entry, password, known);
    let plain;
    try {
      // The vector is also the start of the data.
      plain = gcm(key, iv).decrypt(data.subarray(iv.length));
    } catch {
      throw failure("wrong");
    }
    return inflate(plain, limit);
  }
  // Files from before 2010 use Blowfish.
  if (!/#aes\d+-cbc$/.test(algorithm) || !data.length || data.length % 16) throw failure("unsupported");
  let plain = decryptCbc(await keyOf(entry, password, known), iv, data);
  const padding = plain.at(-1);
  if (padding < 1 || padding > 16) throw failure("wrong");
  plain = plain.subarray(0, plain.length - padding);
  const { "checksum-type": kind = "", checksum } = attributesOf(entry, "encryption-data") ?? {};
  if (/1k$/i.test(kind)) {
    const hash = /sha256/i.test(kind) ? sha256 : sha1;
    if (!same(hash(plain.subarray(0, 1024)), fromBase64(checksum))) throw failure("wrong");
  }
  return inflate(plain, limit);
}

export async function unlockOdf(bytes, password) {
  const source = await JSZip.loadAsync(bytes);
  const manifest = await source.file("META-INF/manifest.xml")?.async("string") ?? "";
  const locked = new Map();
  for (const [entry] of manifest.matchAll(/<(?:[\w.-]+:)?file-entry\b(?:[^>]*[^/])?>[\s\S]*?<\/(?:[\w.-]+:)?file-entry>/g)) {
    if (/encryption-data/.test(entry)) locked.set(attributesOf(entry, "file-entry")?.["full-path"], entry);
  }
  const known = new Map();
  let left = MAX_UNPACKED;
  const open = async (name) => {
    const out = await openPart(locked.get(name), await source.file(name).async("uint8array"), password, known, left);
    left -= out.length;
    return out;
  };
  if (locked.has("encrypted-package") && source.file("encrypted-package")) return open("encrypted-package");

  const target = new JSZip();
  for (const { name, dir } of Object.values(source.files)) {
    if (dir || UNUSED.test(name)) continue;
    target.file(name, locked.has(name) ? await open(name) : await source.file(name).async("uint8array"));
  }
  if (!locked.size) throw failure("unsupported");
  return target.generateAsync({ type: "uint8array", compression: "STORE" });
}
