// Opens Word and PowerPoint files that are protected with a password: [MS-OFFCRYPTO],
// "agile" (Office 2010 and later) and "standard" (Office 2007) encryption with AES.
import { ecb } from "@noble/ciphers/aes.js";
import { sha1 } from "@noble/hashes/legacy.js";
import { sha256, sha384, sha512 } from "@noble/hashes/sha2.js";
import { openOle } from "../ole.js";
import { attributesOf, concat, decryptCbc, failure, fromBase64, same } from "./shared.js";

const HASHES = { SHA1: sha1, "SHA-1": sha1, SHA256: sha256, SHA384: sha384, SHA512: sha512 };
const MAX_ROUNDS = 10_000_000;
const SEGMENT = 4096;

const number = (value) => {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value, true);
  return out;
};
const wide = (text) => {
  const out = new Uint8Array(text.length * 2);
  const view = new DataView(out.buffer);
  for (let index = 0; index < text.length; index += 1) view.setUint16(index * 2, text.charCodeAt(index), true);
  return out;
};
const fit = (bytes, length) => {
  const out = new Uint8Array(length).fill(0x36);
  out.set(bytes.subarray(0, length));
  return out;
};

/** Hashes the password many times over, so that guessing is slow. */
function stretch(hash, salt, password, rounds) {
  let value = hash(concat(salt, wide(password)));
  const input = new Uint8Array(4 + value.length);
  const view = new DataView(input.buffer);
  for (let round = 0; round < rounds; round += 1) {
    view.setUint32(0, round, true);
    input.set(value, 4);
    value = hash(input);
  }
  return value;
}

function openAgile(xml, data, password) {
  const key = attributesOf(xml, "encryptedKey");
  const content = attributesOf(xml, "keyData");
  const settings = [key, content].map((part) => {
    const hash = HASHES[part?.hashAlgorithm];
    const [bits, block, rounds] = [Number(part?.keyBits), Number(part?.blockSize), Number(part?.spinCount ?? 0)];
    if (!hash || part.cipherAlgorithm !== "AES" || part.cipherChaining !== "ChainingModeCBC" || ![128, 192, 256].includes(bits) || block !== 16 || !(rounds <= MAX_ROUNDS)) throw failure("unsupported");
    return { hash, length: bits / 8, block, rounds, salt: fromBase64(part.saltValue) };
  });
  const [lock, body] = settings;
  const stretched = stretch(lock.hash, lock.salt, password, lock.rounds);
  const open = (name, ...purpose) => decryptCbc(
    fit(lock.hash(concat(stretched, Uint8Array.from(purpose))), lock.length), fit(lock.salt, lock.block), fromBase64(key[name]));
  const input = open("encryptedVerifierHashInput", 0xfe, 0xa7, 0xd2, 0x76, 0x3b, 0x4b, 0x9e, 0x79);
  const expected = open("encryptedVerifierHashValue", 0xd7, 0xaa, 0x0f, 0x6d, 0x30, 0x61, 0x34, 0x4e);
  const found = lock.hash(input.subarray(0, Number(key.saltSize)));
  if (!same(found, expected.subarray(0, found.length))) throw failure("wrong");
  const secret = open("encryptedKeyValue", 0x14, 0x6e, 0x0b, 0xe7, 0xab, 0xac, 0xd0, 0xd6).subarray(0, body.length);
  const out = new Uint8Array(data.length);
  for (let at = 0; at < data.length; at += SEGMENT) {
    const iv = fit(body.hash(concat(body.salt, number(at / SEGMENT))), body.block);
    out.set(decryptCbc(secret, iv, data.subarray(at, at + SEGMENT)), at);
  }
  return out;
}

function openStandard(info, data, password) {
  const view = new DataView(info.buffer, info.byteOffset, info.byteLength);
  const header = 12;
  const verifier = header + view.getUint32(8, true);
  const length = view.getUint32(header + 16, true) / 8;
  const isAes = [0x660e, 0x660f, 0x6610].includes(view.getUint32(header + 8, true));
  if (!isAes || ![16, 24, 32].includes(length)) throw failure("unsupported");
  const part = (at, size) => info.slice(verifier + at, verifier + at + size);
  const base = sha1(concat(stretch(sha1, part(4, 16), password, 50000), number(0)));
  const pad = (sign) => {
    const block = new Uint8Array(64).fill(sign);
    base.forEach((byte, index) => { block[index] ^= byte; });
    return sha1(block);
  };
  const key = concat(pad(0x36), pad(0x5c)).slice(0, length);
  const open = (bytes) => ecb(key, { disablePadding: true }).decrypt(bytes);
  if (!same(sha1(open(part(20, 16))), open(part(40, 32)).subarray(0, 20))) throw failure("wrong");
  return open(data);
}

/** The document inside, as the bytes of an ordinary file. */
export function unlockOffice(bytes, password) {
  const file = openOle(bytes);
  const info = file?.read("EncryptionInfo");
  const pack = file?.read("EncryptedPackage");
  // Documents under rights management have no such part.
  if (!info || info.length < 16 || !pack || pack.length < 8) throw failure("unsupported");
  const view = new DataView(info.buffer, info.byteOffset, info.byteLength);
  const [major, minor] = [view.getUint16(0, true), view.getUint16(2, true)];
  const size = new DataView(pack.buffer, pack.byteOffset).getUint32(0, true);
  const data = pack.subarray(8, 8 + Math.floor((pack.length - 8) / 16) * 16);
  let out;
  if (major === 4 && minor === 4) out = openAgile(new TextDecoder().decode(info.subarray(8)), data, password);
  else if (minor === 2 && major >= 2 && major <= 4) out = openStandard(info, data, password);
  else throw failure("unsupported");
  return out.slice(0, size);
}
