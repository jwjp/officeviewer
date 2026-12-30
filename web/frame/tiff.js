// Reads TIFF pictures, which browsers cannot show: grey, colour and palette
// pictures, plain or packed with LZW, PackBits or Deflate.

const SIZES = { 1: 1, 2: 1, 3: 2, 4: 4, 6: 1, 7: 1, 13: 4 };
const MOST = 50_000_000;

export const isTiff = (bytes) => /^(II\*\0|MM\0\*)$/.test(String.fromCharCode(...bytes.subarray(0, 4)));

function tagsOf(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const little = bytes[0] === 0x49;
  const start = view.getUint32(4, little);
  const tags = new Map();
  for (let index = 0; index < view.getUint16(start, little); index += 1) {
    const at = start + 2 + index * 12;
    const [tag, type, count] = [view.getUint16(at, little), view.getUint16(at + 2, little), view.getUint32(at + 4, little)];
    const size = SIZES[type];
    if (!size || count > bytes.length) continue;
    const from = size * count > 4 ? view.getUint32(at + 8, little) : at + 8;
    const read = { 1: "getUint8", 2: "getUint16", 4: "getUint32" }[size];
    tags.set(tag, Array.from({ length: count }, (_, item) => view[read](from + item * size, little)));
  }
  return { tags, little };
}

function unpackBits(from, to) {
  let [at, out] = [0, 0];
  while (at < from.length && out < to.length) {
    const code = from[at++];
    if (code < 128) {
      for (let left = code + 1; left > 0; left -= 1) to[out++] = from[at++];
    } else if (code > 128) {
      to.fill(from[at++], out, out += 257 - code);
    }
  }
}

function unpackLzw(from, to) {
  const before = new Uint16Array(4097);
  const last = new Uint8Array(4097);
  const sizes = new Uint16Array(4097);
  for (let code = 0; code < 256; code += 1) [last[code], sizes[code]] = [code, 1];
  let [next, width, held, bits, out, old] = [258, 9, 0, 0, 0, -1];
  // Writes the bytes of a code and gives the first of them.
  const write = (code) => {
    const end = out + sizes[code];
    let entry = code;
    for (let at = end - 1; at >= out; at -= 1) {
      to[at] = last[entry];
      if (at > out) entry = before[entry];
    }
    out = end;
    return last[entry];
  };
  for (const byte of from) {
    held = ((held << 8) | byte) & 0xffffff;
    bits += 8;
    if (bits < width) continue;
    bits -= width;
    const code = (held >> bits) & ((1 << width) - 1);
    if (code === 257 || out >= to.length) return;
    if (code === 256) {
      [next, width, old] = [258, 9, -1];
      continue;
    }
    if (old < 0) write(code);
    else {
      if (code > next || next > 4095) return;
      [before[next], sizes[next]] = [old, sizes[old] + 1];
      if (code === next) {
        const from = out;
        write(old);
        last[next] = to[from];
        to[out++] = to[from];
      } else last[next] = write(code);
      next += 1;
    }
    old = code;
    if (next + 1 >= 1 << width && width < 12) width += 1;
  }
}

async function inflate(from, to) {
  const stream = new Blob([from]).stream().pipeThrough(new DecompressionStream("deflate"));
  to.set(new Uint8Array(await new Response(stream).arrayBuffer()).subarray(0, to.length));
}

/** The dots of the first picture as red, green, blue and alpha, or null for kinds that are not known. */
export async function readTiff(bytes) {
  const { tags, little } = tagsOf(bytes);
  const one = (tag, usual) => tags.get(tag)?.[0] ?? usual;
  const [width, height, kind, samples] = [one(256, 0), one(257, 0), one(262, 1), one(277, 1)];
  const depths = tags.get(258) ?? [1];
  const depth = depths[0];
  const packing = one(259, 1);
  const known = { 1: (from, to) => to.set(from.subarray(0, to.length)), 5: unpackLzw, 8: inflate, 32773: unpackBits, 32946: inflate }[packing];
  if (!known || !(width > 0 && height > 0 && width * height <= MOST) || depths.some((value) => value !== depth)
    || !(depth === 8 || depth === 16 || (samples === 1 && [1, 2, 4].includes(depth))) || ![0, 1, 2, 3, 5].includes(kind)
    || (kind === 2 && samples < 3) || (kind === 5 && samples < 4)) return null;
  const isApart = one(284, 1) === 2;
  const tiles = tags.get(324);
  const across = tiles ? one(322) : width;
  const down = tiles ? one(323) : Math.min(one(278, height), height);
  if (!(across > 0 && down > 0 && across * down <= MOST)) return null;
  const channels = isApart ? 1 : samples;
  const line = Math.ceil((across * channels * depth) / 8);
  const values = Array.from({ length: samples }, () => new Uint8Array(width * height));
  const [starts, lengths] = tiles ? [tiles, tags.get(325) ?? []] : [tags.get(273) ?? [], tags.get(279) ?? []];
  const perRow = Math.ceil(width / across);
  const perPlane = perRow * Math.ceil(height / down);
  const step = depth === 16 ? 2 : 1;
  for (let index = 0; index < starts.length; index += 1) {
    const plane = isApart ? Math.floor(index / perPlane) : 0;
    const spot = isApart ? index % perPlane : index;
    const [left, top] = [(spot % perRow) * across, Math.floor(spot / perRow) * down];
    if (plane >= samples || top >= height) break;
    const block = new Uint8Array(line * (tiles ? down : Math.min(down, height - top)));
    await known(bytes.subarray(starts[index], starts[index] + (lengths[index] ?? bytes.length)), block);
    for (let y = 0; y * line < block.length && top + y < height; y += 1) {
      const row = block.subarray(y * line, (y + 1) * line);
      if (one(317, 1) === 2 && depth === 8) for (let at = channels; at < row.length; at += 1) row[at] += row[at - channels];
      if (one(317, 1) === 2 && depth === 16) {
        const [high, low] = little ? [1, 0] : [0, 1];
        for (let at = channels * 2; at < row.length; at += 2) {
          const sum = (row[at + high] << 8) + row[at + low] + (row[at - channels * 2 + high] << 8) + row[at - channels * 2 + low];
          [row[at + high], row[at + low]] = [sum >> 8, sum];
        }
      }
      for (let x = 0; x < across && left + x < width; x += 1) {
        const to = (top + y) * width + left + x;
        if (depth < 8) values[0][to] = (row[(x * depth) >> 3] >> (8 - depth - ((x * depth) & 7))) & ((1 << depth) - 1);
        else for (let channel = 0; channel < channels; channel += 1) values[plane + channel][to] = row[(x * channels + channel) * step + (depth === 16 && little ? 1 : 0)];
      }
    }
  }
  const dots = new Uint8ClampedArray(width * height * 4);
  const palette = tags.get(320);
  const scale = depth < 8 ? 255 / ((1 << depth) - 1) : 1;
  const colors = kind === 2 ? 3 : kind === 5 ? 4 : 1;
  // 0 says that the extra channel is no transparency; 1 that the colours were multiplied by it.
  const seen = samples > colors && one(338, 0) ? values[colors] : null;
  for (let at = 0; at < width * height; at += 1) {
    const value = values[0][at];
    let color;
    if (kind === 3) color = [0, 1, 2].map((part) => (palette?.[(part << depth) + value] ?? 0) >> 8);
    else if (kind === 5) color = [0, 1, 2].map((part) => ((255 - values[part][at]) * (255 - values[3][at])) / 255);
    else if (kind === 2) color = [value, values[1][at], values[2][at]];
    else color = Array(3).fill(kind ? value * scale : 255 - value * scale);
    const alpha = seen ? seen[at] : 255;
    if (seen && one(338) === 1 && alpha) color = color.map((part) => (part * 255) / alpha);
    dots.set([...color, alpha], at * 4);
  }
  return { width, height, dots };
}

/** The picture as a PNG file, or null. */
export async function tiffToPng(bytes) {
  const picture = await readTiff(bytes).catch(() => null);
  if (!picture) return null;
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [picture.width, picture.height];
  canvas.getContext("2d").putImageData(new ImageData(picture.dots, picture.width, picture.height), 0, 0);
  const file = await new Promise((done) => { canvas.toBlob(done); });
  return file && new Uint8Array(await file.arrayBuffer());
}
