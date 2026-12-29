// Fonts in books are often mixed with the id of the book. That is no copy
// protection: the recipe is public and the id is in the file.
import { sha1 } from "@noble/hashes/legacy.js";

const IDPF = "http://www.idpf.org/2008/embedding";
const ADOBE = "http://ns.adobe.com/pdf/enc#RC";
const UUID = /^(?:urn:uuid:)?([\da-f]{8}-?(?:[\da-f]{4}-?){3}[\da-f]{12})$/i;

export const isFontMethod = (method) => method === IDPF || method === ADOBE;

/** What the start of a font is mixed with: { key, length }, or null without a usable id. `ids` starts with the main one. */
export function fontKey(method, ids) {
  if (method === IDPF) return ids.length ? { key: sha1(new TextEncoder().encode(ids[0].replace(/[ \t\r\n]/g, ""))), length: 1040 } : null;
  const digits = ids.map((id) => UUID.exec(id.trim())?.[1]).find(Boolean)?.replaceAll("-", "");
  return digits ? { key: Uint8Array.from(digits.match(/../g), (pair) => Number.parseInt(pair, 16)), length: 1024 } : null;
}

/** Mixing twice gives the first bytes again. Changes `bytes`. */
export function mix(bytes, { key, length }) {
  for (let at = 0; at < Math.min(length, bytes.length); at += 1) bytes[at] ^= key[at % key.length];
  return bytes;
}
