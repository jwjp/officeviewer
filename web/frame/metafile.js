// Windows metafiles are drawings, but many hold nothing except one picture.
// This takes that picture out; real drawings are not supported.

/** A device-independent bitmap needs a file header to be a BMP. */
export function bitmapFile(dib) {
  if (dib.length < 40) return null;
  const view = new DataView(dib.buffer, dib.byteOffset, dib.byteLength);
  const header = view.getUint32(0, true);
  if (header < 12 || header > dib.length) return null;
  const depth = header === 12 ? view.getUint16(10, true) : view.getUint16(14, true);
  const used = header === 12 ? 0 : view.getUint32(32, true);
  const palette = depth <= 8 ? (used || 1 << depth) * (header === 12 ? 3 : 4) : used * 4;
  const masks = header === 40 && view.getUint32(16, true) === 3 ? 12 : 0;
  const file = new Uint8Array(14 + dib.length);
  const out = new DataView(file.buffer);
  file.set([0x42, 0x4d]);
  out.setUint32(2, file.length, true);
  out.setUint32(10, 14 + header + palette + masks, true);
  file.set(dib, 14);
  return file;
}

// Records that draw something other than a bitmap.
const WMF_DRAWS = new Set([0x0324, 0x0325, 0x0538, 0x041b, 0x0418, 0x0817, 0x081a, 0x0830, 0x0a32, 0x0521, 0x0213, 0x061c]);
const MAX_OTHER = 3;

function fromWmf(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = view.getUint32(0, true) === 0x9ac6cdd7 ? 22 : 0;
  at += view.getUint16(at + 2, true) * 2;
  let best = null;
  let others = 0;
  while (at + 6 <= bytes.length) {
    const size = view.getUint32(at, true) * 2;
    const kind = view.getUint16(at + 4, true);
    if (size < 6 || at + size > bytes.length) break;
    const skip = { 0x0f43: 22, 0x0b41: 20, 0x0940: 16 }[kind];
    if (skip && size > skip + 46) {
      const dib = bytes.subarray(at + 6 + skip, at + size);
      if (!best || dib.length > best.length) best = dib;
    } else if (WMF_DRAWS.has(kind)) others += 1;
    at += size;
  }
  return best && others <= MAX_OTHER ? bitmapFile(best) : null;
}

function fromEmf(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let best = null;
  let others = 0;
  for (let at = 0; at + 8 <= bytes.length;) {
    const kind = view.getUint32(at, true);
    const size = view.getUint32(at + 4, true);
    if (size < 8 || at + size > bytes.length) break;
    // StretchDIBits, then BitBlt and StretchBlt, keep their picture in different places.
    const places = { 81: 48, 76: 84, 77: 84 }[kind];
    if (places && size > places + 16) {
      const [info, infoSize, bits, bitsSize] = [0, 4, 8, 12].map((offset) => view.getUint32(at + places + offset, true));
      if (infoSize && bitsSize && info + infoSize <= size && bits + bitsSize <= size && bitsSize > (best?.length ?? 0)) {
        best = new Uint8Array(infoSize + bitsSize);
        best.set(bytes.subarray(at + info, at + info + infoSize));
        best.set(bytes.subarray(at + bits, at + bits + bitsSize), infoSize);
      }
    } else if ((kind >= 2 && kind <= 8) || (kind >= 41 && kind <= 56) || (kind >= 83 && kind <= 91)) others += 1;
    at += size;
  }
  return best && others <= MAX_OTHER ? bitmapFile(best) : null;
}

export function pictureInMetafile(bytes) {
  try {
    const isEmf = bytes.length > 44 && String.fromCharCode(...bytes.subarray(40, 44)) === " EMF";
    return isEmf ? fromEmf(bytes) : fromWmf(bytes);
  } catch { /* Cut short: there is nothing to show. */
    return null;
  }
}
