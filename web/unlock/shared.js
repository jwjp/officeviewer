// What both kinds of protected documents need.
import { cbc } from "@noble/ciphers/aes.js";

/** `code` is "wrong" for a password that does not fit, "unsupported" for other kinds of protection. */
export const failure = (code) => Object.assign(new Error(code), { code });

export function concat(...parts) {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

export const same = (left, right) => left.length === right.length && left.every((byte, index) => byte === right[index]);

export function fromBase64(text) {
  return Uint8Array.from(atob(text ?? ""), (sign) => sign.charCodeAt(0));
}

export const decryptCbc = (key, iv, data) => cbc(key, iv, { disablePadding: true }).decrypt(data);

/** The attributes of the first element with this name, without its prefix. Workers have no XML parser. */
export function attributesOf(xml, name) {
  const tag = new RegExp(`<(?:[\\w.-]+:)?${name}\\s([^>]*)>`).exec(xml)?.[1];
  if (tag === undefined) return null;
  return Object.fromEntries([...tag.matchAll(/([\w.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map(([, key, double, single]) => [key, unescape(double ?? single)]));
}

const NAMED = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const unescape = (text) => text.replace(/&(?:(\w+)|#(\d+)|#x([\da-f]+));/gi, (all, name, number, hex) =>
  (name ? NAMED[name] ?? all : String.fromCodePoint(Math.min(0x10ffff, number ? Number(number) : Number.parseInt(hex, 16)))));
