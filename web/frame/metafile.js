// Turns Windows metafiles (WMF and EMF) into SVG; svm.js does those of
// LibreOffice. EMF+ files usually carry the same drawing as plain EMF, which is
// what is read here.
import { CHARSETS, decoderFor } from "./codepages.js";
import { STOCK, Surface, multiply, rgb } from "./gdi.js";
import { isSvm, svmToSvg } from "./svm.js";

const MAX_RECORDS = 1_000_000;

/** A device-independent bitmap needs a file header to be a BMP. */
export function bitmapFile(dib, bitsAt) {
  if (dib.length < 16) return null;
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
  out.setUint32(10, 14 + (bitsAt ?? header + palette + masks), true);
  file.set(dib, 14);
  return file;
}

function base64(bytes) {
  let text = "";
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(text);
}

/** Bitmaps with alpha have their colours multiplied by it; BMP files do not. */
function withAlpha(info, bits, width, height) {
  const count = Math.abs(width * height) * 4;
  if (bits.length < count) return null;
  const file = new Uint8Array(14 + 108 + count);
  const view = new DataView(file.buffer);
  file.set([0x42, 0x4d]);
  [[2, file.length], [10, 122], [14, 108], [18, width], [22, height], [30, 3], [34, count], [54, 0xff0000], [58, 0xff00], [62, 0xff], [66, 0xff000000], [70, 0x57696e20]]
    .forEach(([at, value]) => view.setUint32(at, value, true));
  view.setUint16(26, 1, true);
  view.setUint16(28, 32, true);
  for (let at = 0; at < count; at += 4) {
    const alpha = bits[at + 3];
    for (let part = 0; part < 3; part += 1) file[122 + at + part] = alpha ? Math.min(255, (bits[at + part] * 255) / alpha) : 0;
    file[122 + at + 3] = alpha;
  }
  return file;
}

function image(info, bits, alpha = false) {
  if (!info || info.length < 12) return null;
  const view = new DataView(info.buffer, info.byteOffset, info.byteLength);
  const old = view.getUint32(0, true) === 12;
  const [width, height] = old ? [view.getUint16(4, true), view.getUint16(6, true)] : [view.getInt32(4, true), view.getInt32(8, true)];
  if (!width || !height) return null;
  const kind = old ? 0 : view.getUint32(16, true);
  let [file, type] = [null, "bmp"];
  // Printers take whole JPEG and PNG files as bitmaps.
  if (kind === 4 || kind === 5) [file, type] = [bits, kind === 4 ? "jpeg" : "png"];
  else if (alpha && !old && view.getUint16(14, true) === 32) file = withAlpha(info, bits, width, height);
  if (!file) {
    const dib = new Uint8Array(info.length + bits.length);
    dib.set(info);
    dib.set(bits, info.length);
    file = bitmapFile(dib, info.length);
  }
  return file && { width: Math.abs(width), height: Math.abs(height), url: `data:image/${type};base64,${base64(file)}` };
}

/** Splits a bitmap that has its header and pixels in one piece. */
function packedImage(dib) {
  const file = bitmapFile(dib);
  if (!file) return null;
  const at = new DataView(file.buffer).getUint32(10, true) - 14;
  return image(dib.subarray(0, at), dib.subarray(at));
}

function penOf(style, width, color, more) {
  const kind = style & 15;
  if (kind === 5) return { none: true };
  const wide = (style & 0xf0000) === 0x10000;
  return {
    color: rgb(color), width, style: kind,
    cap: more ? ["round", "square", "butt"][(style >> 8) & 15] : "round", join: more ? ["round", "bevel", "miter"][(style >> 12) & 15] : "round",
    cosmetic: Boolean(more) && !wide, dashes: kind === 7 && more?.length ? more : undefined,
  };
}
const brushOf = (style, color, hatch) => (style === 1 ? { none: true } : style === 2 ? { color: rgb(color), hatch } : { color: rgb(color) });

/** Copies of black-and-white masks and then colours make see-through icons. */
const blendOf = (rop) => ({ 0x88: "multiply", 0xee: "screen", 0x66: "difference" })[rop >>> 16];

class Reader {
  constructor(bytes) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  u16(at) { return this.view.getUint16(at, true); }
  i16(at) { return this.view.getInt16(at, true); }
  u32(at) { return this.view.getUint32(at, true); }
  i32(at) { return this.view.getInt32(at, true); }
  f32(at) { return this.view.getFloat32(at, true); }
  part(at, length) { return this.bytes.subarray(at, at + length); }
  longs(at, count) { return Array.from({ length: count }, (_, index) => this.i32(at + index * 4)); }
  floats(at, count) { return Array.from({ length: count }, (_, index) => this.f32(at + index * 4)); }

  points(at, count, small) {
    const step = small ? 4 : 8;
    count = Math.min(count, Math.floor((this.bytes.length - at) / step));
    return Array.from({ length: Math.max(0, count) }, (_, index) => (small
      ? [this.i16(at + index * 4), this.i16(at + index * 4 + 2)] : [this.i32(at + index * 8), this.i32(at + index * 8 + 4)]));
  }
}

const wide = new TextDecoder("utf-16le");
const upTo = (text) => text.split("\0")[0];

// EMF

class Emf extends Reader {
  draw() {
    const { bytes } = this;
    const [pixels, size] = [this.longs(72, 2), this.longs(80, 2)];
    this.dc = new Surface(pixels[0] / (size[0] || 1));
    this.objects = new Map();
    const frame = this.longs(24, 4).map((value, index) => (value / 100) * (pixels[index % 2] / (size[index % 2] || 1)));
    for (let at = this.u32(4), count = 0; at + 8 <= bytes.length && count < MAX_RECORDS; count += 1) {
      const length = this.u32(at + 4);
      const kind = this.u32(at);
      if (kind === 14 || length < 8 || at + length > bytes.length) break;
      try {
        this.record(kind, at + 8, at, length);
      } catch (error) {
        // A record that is cut short is skipped, a drawing without end is not.
        if (!(error instanceof RangeError)) throw error;
      }
      at += length;
    }
    return this.dc.svg(frame[2] > frame[0] && frame[3] > frame[1] ? frame : null);
  }

  image(record, at, alpha) {
    const [info, infoSize, bits, bitsSize] = [0, 4, 8, 12].map((offset) => this.u32(at + offset));
    return infoSize && bitsSize ? image(this.part(record + info, infoSize), this.part(record + bits, bitsSize), alpha) : null;
  }

  rects(at) {
    const count = Math.min(this.u32(at + 8), 100_000);
    return Array.from({ length: count }, (_, index) => this.longs(at + this.u32(at) + index * 16, 4));
  }

  record(kind, at, start, length) {
    const { dc: surface, objects } = this;
    const { dc } = surface;
    const two = () => this.longs(at, 2);
    const box = () => this.longs(at, 4);
    // The 16-bit forms of the point records follow in the same order.
    const small = kind >= 85 && kind <= 92;
    const drawing = small ? { 85: 2, 86: 3, 87: 4, 88: 5, 89: 6, 90: 7, 91: 8, 92: 56 }[kind] : kind;
    const points = () => this.points(at + 20, this.u32(at + 16), small);
    const last = (list) => { if (list.length) dc.at = list.at(-1); };
    /** Inside a path, a line joins the one before it. */
    const from = () => (surface.path && this.joined ? "" : `M${surface.point(...dc.at)}`);
    const many = () => {
      const [groups, total] = [this.u32(at + 16), this.u32(at + 20)];
      const all = this.points(at + 24 + groups * 4, total, small);
      let first = 0;
      return Array.from({ length: Math.min(groups, 100_000) }, (_, index) => all.slice(first, first += this.u32(at + 24 + index * 4)));
    };
    const line = (d) => surface.shape(d, { fill: false });
    if (![5, 6, 54, 55, 56].includes(drawing) && (drawing < 9 || (drawing > 40 && drawing < 57) || drawing === 27)) this.joined = false;

    switch (drawing) {
      case 2: line(surface.curves(points())); break;
      case 3: surface.shape(surface.lines(points(), true)); break;
      case 4: line(surface.lines(points())); break;
      case 5: {
        const list = points();
        line(from() + surface.curves(list, ""));
        last(list);
        this.joined = true;
        break;
      }
      case 6: {
        const list = points();
        line(from() + surface.lines(list, false, "L"));
        last(list);
        this.joined = true;
        break;
      }
      case 7: line(many().map((list) => surface.lines(list)).join("")); break;
      case 8: surface.shape(many().map((list) => surface.lines(list, true)).join("")); break;
      case 9: dc.window = two(); break;
      case 10: dc.windowAt = two(); break;
      case 11: dc.viewport = two(); break;
      case 12: dc.viewportAt = two(); break;
      case 15: surface.emit(`<path d="${surface.rect(...two(), this.i32(at) + 1, this.i32(at + 4) + 1)}" fill="${rgb(this.u32(at + 8))}"/>`); break;
      case 17: dc.mode = this.u32(at); break;
      case 18: dc.opaque = this.u32(at) === 2; break;
      case 19: dc.winding = this.u32(at) === 2; break;
      case 20: dc.rop = this.u32(at); break;
      case 22: dc.align = this.u32(at); break;
      case 24: dc.color = rgb(this.u32(at)); break;
      case 25: dc.back = rgb(this.u32(at)); break;
      case 27: dc.at = two(); break;
      case 28: dc.clip = null; break;
      case 29: surface.exclude(surface.rect(...box())); break;
      case 30: surface.clipTo(surface.rect(...box())); break;
      case 31: case 32: {
        const [a, b, c, d] = box();
        const name = kind === 31 ? "viewport" : "window";
        dc[name] = [(dc[name][0] * a) / (b || 1), (dc[name][1] * c) / (d || 1)];
        break;
      }
      case 33: surface.save(); break;
      case 34: surface.restore(this.i32(at)); break;
      case 35: dc.world = this.floats(at, 6); break;
      case 36: {
        const mode = this.u32(at + 24);
        const matrix = this.floats(at, 6);
        dc.world = mode === 1 ? [1, 0, 0, 1, 0, 0] : mode === 2 ? multiply(matrix, dc.world) : mode === 3 ? multiply(dc.world, matrix) : matrix;
        break;
      }
      case 37: {
        const id = this.u32(at);
        surface.select(id & 0x80000000 ? STOCK[id & 0xff] : objects.get(id));
        break;
      }
      case 38: objects.set(this.u32(at), { pen: penOf(this.u32(at + 4), this.i32(at + 8), this.u32(at + 16)) }); break;
      case 39: objects.set(this.u32(at), { brush: brushOf(this.u32(at + 4), this.u32(at + 8), this.u32(at + 12)) }); break;
      case 40: objects.delete(this.u32(at)); break;
      case 41: {
        const [x, y, radius] = this.longs(at, 3);
        const [begin, sweep] = this.floats(at + 12, 2).map((degrees) => (-degrees * Math.PI) / 180);
        const list = surface.arcPoints([x - radius, y - radius, x + radius, y + radius], begin, sweep);
        line(`${from()}L${surface.point(...list[0])}${surface.curves(list.slice(1), "")}`);
        last(list);
        break;
      }
      case 42: surface.shape(surface.ellipse(box())); break;
      case 43: surface.shape(surface.rect(...box())); break;
      case 44: surface.shape(surface.roundRect(box(), ...this.longs(at + 16, 2))); break;
      case 45: case 46: case 47: case 55: {
        const [a, b, c, d] = this.longs(at + 16, 4);
        const arc = surface.arcBetween(box(), [a, b], [c, d], kind === 55 ? "L" : "M");
        if (kind === 45) line(arc.d);
        else if (kind === 46) surface.shape(`${arc.d}Z`);
        else if (kind === 47) surface.shape(`${arc.d}L${surface.point(...arc.middle)}Z`);
        else {
          line(from() + arc.d);
          last(arc.points);
          this.joined = true;
        }
        break;
      }
      case 54: {
        const to = two();
        line(`${from()}L${surface.point(...to)}`);
        dc.at = to;
        this.joined = true;
        break;
      }
      case 56: this.polyDraw(points(), at + 20, small); break;
      case 57: dc.clockwise = this.u32(at) === 2; break;
      case 58: dc.miter = this.u32(at); break;
      case 59: surface.path = ""; this.joined = false; break;
      case 60: this.finished = surface.path; surface.path = null; break;
      case 61: if (surface.path) surface.path += "Z"; this.joined = false; break;
      case 62: surface.shape(this.finished, { stroke: false }); this.finished = null; break;
      case 63: surface.shape(this.finished); this.finished = null; break;
      case 64: line(this.finished); this.finished = null; break;
      case 67: {
        // 1 narrows, 4 takes away and 5 replaces the area.
        const mode = this.u32(at);
        if (mode === 4) surface.exclude(this.finished ?? "");
        else surface.clipTo(this.finished, mode !== 1, dc.winding ? "nonzero" : "evenodd");
        this.finished = null;
        break;
      }
      case 68: surface.path = null; this.finished = null; break;
      case 71: case 74: {
        const { brush } = dc;
        if (kind === 71) surface.select(objects.get(this.u32(at + 20)));
        surface.shape(surface.rectsPath(this.rects(at + (kind === 71 ? 24 : 20))), { stroke: false });
        dc.brush = brush;
        break;
      }
      case 75: {
        const mode = this.u32(at + 4);
        if (!this.u32(at)) {
          if (mode === 5) dc.clip = null;
          break;
        }
        // Regions are in device units already.
        const d = this.rects(at + 8).map(([left, top, right, bottom]) => `M${left} ${top}H${right}V${bottom}H${left}Z`).join("");
        if (mode === 4) surface.exclude(d);
        else if (mode === 1 || mode === 5) surface.clipTo(d || "M0 0Z", mode === 5);
        break;
      }
      case 76: case 77: case 78: case 114: case 116: {
        const target = this.longs(at + 16, 4);
        const rop = this.u32(at + 32);
        const mask = kind === 114;
        const picture = this.image(start, at + 76, mask);
        const source = this.longs(at + 36, 2);
        const area = kind === 76 || kind === 78 ? target.slice(2).map(Math.abs) : this.longs(at + 92, 2);
        if (picture) {
          // Rows are kept from the bottom up, but places count from the top.
          surface.picture(picture, target, [...source, ...area], { blend: mask || kind === 116 ? undefined : blendOf(rop), opacity: mask ? ((rop >> 16) & 255) / 255 : 1 });
        } else if (kind < 100) surface.paint(rop, ...target);
        break;
      }
      case 79: {
        const [a, b, c] = this.points(at + 16, 3);
        const [x, y, width, height] = this.longs(at + 40, 4);
        const picture = this.image(start, at + 84);
        const matrix = multiply([(b[0] - a[0]) / (width || 1), (b[1] - a[1]) / (width || 1), (c[0] - a[0]) / (height || 1), (c[1] - a[1]) / (height || 1), ...a], surface.matrix);
        surface.picture(picture, [0, 0, width, height], [x, y, width, height], { matrix });
        break;
      }
      case 80: case 81: {
        const [x, y, sourceX, sourceY, across, down] = this.longs(at + 16, 6);
        const picture = this.image(start, at + 40);
        const target = kind === 81 ? [x, y, ...this.longs(at + 64, 2)] : [x, y, across, down];
        const rop = kind === 81 ? this.u32(at + 60) : 0xcc0020;
        // Here places in the picture count from the bottom.
        if (picture) surface.picture(picture, target, [sourceX, picture.height - sourceY - Math.abs(down), across, down], { blend: blendOf(rop) });
        else if (kind === 81) surface.paint(rop, ...target);
        break;
      }
      case 82: objects.set(this.u32(at), { font: this.font(at + 4) }); break;
      case 83: case 84: this.textOut(this.textAt(start, at + 28, kind === 84), this.u32(at + 16) === 1 ? this.f32(at + 20) : 0); break;
      case 93: case 94: objects.set(this.u32(at), { brush: { color: "#808080", image: this.image(start, at + 8) } }); break;
      case 95: {
        const count = this.u32(at + 44);
        const pen = penOf(this.u32(at + 20), this.u32(at + 24), this.u32(at + 32), this.longs(at + 48, Math.min(count, 16)));
        if (this.u32(at + 28) === 1) pen.none = true;
        objects.set(this.u32(at), { pen });
        break;
      }
      case 96: case 97: {
        const count = Math.min(this.u32(at + 28), 10_000);
        for (let index = 0; index < count; index += 1) this.textOut(this.textAt(start, at + 32 + index * 40, kind === 97), 0);
        break;
      }
      case 108: this.smallText(at); break;
      case 118: this.gradient(at); break;
      default:
    }
  }

  polyDraw(list, at, small) {
    const { dc: surface } = this;
    const types = at + list.length * (small ? 4 : 8);
    let d = this.joined ? "" : `M${surface.point(...surface.dc.at)}`;
    for (let index = 0; index < list.length; index += 1) {
      const type = this.bytes[types + index];
      if ((type & 6) === 6) d += `M${surface.point(...list[index])}`;
      else if ((type & 6) === 2) d += `L${surface.point(...list[index])}`;
      else if (index + 2 < list.length) {
        d += surface.curves(list.slice(index, index + 3), "");
        index += 2;
      }
      if (this.bytes[types + index] & 1) d += "Z";
    }
    surface.shape(d, { fill: false });
    if (list.length) surface.dc.at = list.at(-1);
  }

  font(at) {
    const [height, , turn, , weight] = this.longs(at, 5);
    const [italic, underline, strike, charset] = this.part(at + 20, 4);
    const face = upTo(wide.decode(this.part(at + 28, 64)));
    return { height, turn, weight, italic, underline, strike, face, page: CHARSETS[charset], symbol: charset === 2 };
  }

  textAt(record, at, isWide) {
    const [x, y, count, offset, options, ...area] = this.longs(at, 9);
    const widthsAt = this.u32(at + 36);
    const raw = this.part(record + offset, count * (isWide ? 2 : 1));
    let text = isWide ? wide.decode(raw) : decoderFor(this.dc.dc.font.page ?? 1252).decode(raw);
    // Glyph numbers: the usual fonts keep the Latin letters in the order of ASCII.
    if (options & 0x10) text = [...text].map((sign) => String.fromCharCode(sign.charCodeAt(0) + 29)).join("");
    const step = options & 0x2000 ? 8 : 4;
    const widths = widthsAt && record + widthsAt + count * step <= this.bytes.length ? Array.from({ length: count }, (_, index) => this.i32(record + widthsAt + index * step)) : undefined;
    const drops = widths && step === 8 ? widths.map((_, index) => this.i32(record + widthsAt + index * 8 + 4)) : undefined;
    return { text, x, y, options, area, widths, drops };
  }

  textOut({ text, x, y, options, area, widths, drops }) {
    const boxed = options & 6 && area[2] !== area[0];
    this.dc.text(text, x, y, { widths: widths?.length === text.length ? widths : undefined, drops, area: boxed ? area : undefined, opaque: Boolean(options & 2), clipped: Boolean(options & 4) });
  }

  smallText(at) {
    const [x, y, count, options] = this.longs(at, 4);
    const start = at + 28 + (options & 0x100 ? 0 : 16);
    const text = options & 0x200 ? decoderFor(this.dc.dc.font.page ?? 1252).decode(this.part(start, count)) : wide.decode(this.part(start, count * 2));
    this.dc.text(text, x, y);
  }

  gradient(at) {
    const { dc: surface } = this;
    const [count, total, mode] = [this.u32(at + 16), this.u32(at + 20), this.u32(at + 24)];
    const corner = (index) => {
      const place = at + 28 + index * 16;
      return { point: this.longs(place, 2), color: [8, 10, 12].map((offset) => this.u16(place + offset) >> 8) };
    };
    const css = (color) => `rgb(${color.map(Math.round).join(",")})`;
    const shapes = at + 28 + count * 16;
    for (let index = 0; index < Math.min(total, 100_000); index += 1) {
      if (mode === 2) {
        const parts = [0, 4, 8].map((offset) => corner(this.u32(shapes + index * 12 + offset)));
        const color = [0, 1, 2].map((channel) => parts.reduce((sum, part) => sum + part.color[channel], 0) / 3);
        surface.emit(`<path d="${surface.lines(parts.map((part) => part.point), true)}" fill="${css(color)}"/>`);
        continue;
      }
      const [a, b] = [corner(this.u32(shapes + index * 8)), corner(this.u32(shapes + index * 8 + 4))];
      const [from, to] = [surface.point(...a.point).split(" "), surface.point(...b.point).split(" ")];
      const id = surface.define((name) => `<linearGradient id="${name}" gradientUnits="userSpaceOnUse" x1="${from[0]}" y1="${from[1]}" x2="${mode ? from[0] : to[0]}" y2="${mode ? to[1] : from[1]}">` +
        `<stop stop-color="${css(a.color)}"/><stop offset="1" stop-color="${css(b.color)}"/></linearGradient>`);
      surface.emit(`<path d="${surface.rect(...a.point, ...b.point)}" fill="url(#${id})"/>`);
    }
  }
}

// WMF

class Wmf extends Reader {
  draw() {
    const { bytes } = this;
    const placeable = this.u32(0) === 0x9ac6cdd7;
    this.dc = new Surface();
    this.objects = [];
    let frame = null;
    if (placeable) {
      const [left, top, right, bottom] = [6, 8, 10, 12].map((at) => this.i16(at));
      const [width, height] = [Math.abs(right - left), Math.abs(bottom - top)];
      const inch = this.u16(14) || 1440;
      this.dc.pixels = inch / 25.4;
      if (width && height) frame = [0, 0, width, height];
      Object.assign(this.dc.dc, { mode: 8, window: [width || 1, height || 1], windowAt: [left, top], viewport: [width || 1, height || 1] });
    }
    this.frame = frame;
    let at = placeable ? 22 : 0;
    at += this.u16(at + 2) * 2;
    for (let count = 0; at + 6 <= bytes.length && count < MAX_RECORDS; count += 1) {
      const length = this.u32(at) * 2;
      const kind = this.u16(at + 4);
      if (kind === 0 || length < 6 || at + length > bytes.length) break;
      try {
        this.record(kind, at + 6, length - 6);
      } catch (error) {
        if (!(error instanceof RangeError)) throw error;
      }
      at += length;
    }
    return this.dc.svg(this.frame);
  }

  /** Colours can be numbers in a palette, which is chosen after they are used. */
  color(at) {
    const value = this.u32(at);
    const palette = this.palette ?? this.objects.findLast((entry) => entry?.palette)?.palette;
    return value >>> 24 === 1 ? palette?.[value & 0xffff] ?? 0 : value;
  }

  /** New objects take the first free number. */
  add(object) {
    const free = this.objects.findIndex((entry) => entry === undefined);
    this.objects[free < 0 ? this.objects.length : free] = object;
  }

  record(kind, at, length) {
    const { dc: surface } = this;
    const { dc } = surface;
    // Arguments are in reverse order.
    const words = (count) => Array.from({ length: count }, (_, index) => this.i16(at + index * 2)).reverse();
    const line = (d) => surface.shape(d, { fill: false });

    switch (kind) {
      case 0x0103: if (this.u16(at) !== 1 || !this.frame) dc.mode = this.u16(at); break;
      case 0x0102: dc.opaque = this.u16(at) === 2; break;
      case 0x0106: dc.winding = this.u16(at) === 2; break;
      case 0x0104: dc.rop = this.u16(at); break;
      case 0x012e: dc.align = this.u16(at); break;
      case 0x0201: dc.back = rgb(this.color(at)); break;
      case 0x0209: dc.color = rgb(this.color(at)); break;
      case 0x020b: dc.windowAt = words(2); break;
      case 0x020c: {
        dc.window = words(2);
        // Without a frame of its own, the first window is the picture.
        if (!this.frame && dc.window[0] && dc.window[1]) {
          this.frame = [0, 0, ...dc.window.map(Math.abs)];
          dc.viewport = this.frame.slice(2);
          if (dc.mode === 1) dc.mode = 8;
        }
        break;
      }
      case 0x020f: dc.windowAt = words(2).map((value, index) => value + dc.windowAt[index]); break;
      case 0x0410: {
        const [a, b, c, d] = words(4);
        dc.window = [(dc.window[0] * a) / (b || 1), (dc.window[1] * c) / (d || 1)];
        break;
      }
      case 0x001e: surface.save(); break;
      case 0x0127: surface.restore(this.i16(at)); break;
      case 0x012d: case 0x012c: surface.select(this.objects[this.u16(at)]); break;
      case 0x01f0: this.objects[this.u16(at)] = undefined; break;
      case 0x02fa: this.add({ pen: penOf(this.u16(at), this.i16(at + 2), this.color(at + 6)) }); break;
      case 0x02fc: this.add({ brush: brushOf(this.u16(at), this.color(at + 2), this.u16(at + 6)) }); break;
      case 0x02fb: this.add({ font: this.font(at, length) }); break;
      case 0x0142: this.add({ brush: { color: "#808080", image: packedImage(this.part(at + 4, length - 4)) } }); break;
      case 0x00f7:
        this.add({ palette: Array.from({ length: Math.min(256, this.u16(at + 2)) }, (_, index) => this.u32(at + 4 + index * 4) & 0xffffff) });
        break;
      case 0x0234: this.palette = this.objects[this.u16(at)]?.palette; break;
      case 0x01f9: this.add({}); break;
      case 0x06ff: this.add({}); break;
      case 0x0214: dc.at = words(2); break;
      case 0x0213: {
        const to = words(2);
        line(surface.lines([dc.at, to]));
        dc.at = to;
        break;
      }
      case 0x0325: line(surface.lines(this.points(at + 2, this.u16(at), true))); break;
      case 0x0324: surface.shape(surface.lines(this.points(at + 2, this.u16(at), true), true)); break;
      case 0x0538: {
        const groups = this.u16(at);
        let first = at + 2 + groups * 2;
        let d = "";
        for (let index = 0; index < groups; index += 1) {
          const count = this.u16(at + 2 + index * 2);
          d += surface.lines(this.points(first, count, true), true);
          first += count * 4;
        }
        surface.shape(d);
        break;
      }
      case 0x041b: surface.shape(surface.rect(...words(4))); break;
      case 0x0418: surface.shape(surface.ellipse(words(4))); break;
      case 0x061c: {
        const [left, top, right, bottom, width, height] = words(6);
        surface.shape(surface.roundRect([left, top, right, bottom], width, height));
        break;
      }
      case 0x0817: case 0x081a: case 0x0830: {
        const [left, top, right, bottom, x1, y1, x2, y2] = words(8);
        const arc = surface.arcBetween([left, top, right, bottom], [x1, y1], [x2, y2]);
        if (kind === 0x0817) line(arc.d);
        else surface.shape(kind === 0x0830 ? `${arc.d}Z` : `${arc.d}L${surface.point(...arc.middle)}Z`);
        break;
      }
      case 0x0416: surface.clipTo(surface.rect(...words(4))); break;
      case 0x0415: surface.exclude(surface.rect(...words(4))); break;
      case 0x041f: {
        const [x, y] = [this.i16(at + 6), this.i16(at + 4)];
        surface.emit(`<path d="${surface.rect(x, y, x + 1, y + 1)}" fill="${rgb(this.u32(at))}"/>`);
        break;
      }
      case 0x0521: {
        const count = this.u16(at);
        const after = at + 2 + count + (count & 1);
        surface.text(this.decode(this.part(at + 2, count)), this.i16(after + 2), this.i16(after));
        break;
      }
      case 0x0a32: this.extText(at, length); break;
      case 0x0f43: this.copy(at, 22, length, () => ({ rop: this.u32(at), source: [this.i16(at + 12), this.i16(at + 10), this.i16(at + 8), this.i16(at + 6)], target: [this.i16(at + 20), this.i16(at + 18), this.i16(at + 16), this.i16(at + 14)] })); break;
      case 0x0b41: this.copy(at, 20, length, () => ({ rop: this.u32(at), source: [this.i16(at + 10), this.i16(at + 8), this.i16(at + 6), this.i16(at + 4)], target: [this.i16(at + 18), this.i16(at + 16), this.i16(at + 14), this.i16(at + 12)]})); break;
      case 0x0940: {
        const size = () => [this.i16(at + 10), this.i16(at + 8)];
        if (length <= 24) surface.paint(this.u32(at), this.i16(at + 16), this.i16(at + 14), this.i16(at + 12), this.i16(at + 10));
        else this.copy(at, 16, length, () => ({ rop: this.u32(at), source: [this.i16(at + 6), this.i16(at + 4), ...size()], target: [this.i16(at + 14), this.i16(at + 12), ...size()]}));
        break;
      }
      case 0x0d33: this.copy(at, 18, length, () => ({ rop: 0xcc0020, source: [this.i16(at + 8), this.i16(at + 6), this.i16(at + 12), this.i16(at + 10)], target: [this.i16(at + 16), this.i16(at + 14), this.i16(at + 12), this.i16(at + 10)] })); break;
      case 0x061d: {
        const [x, y, width, height] = words(6);
        surface.paint(this.u32(at), x, y, width, height);
        break;
      }
      default:
    }
  }

  copy(at, header, length, places) {
    const { rop, source, target } = places();
    const picture = length > header + 16 ? packedImage(this.part(at + header, length - header)) : null;
    if (!picture) {
      this.dc.paint(rop, ...target);
      return;
    }
    // Places in the picture count from the bottom.
    source[1] = picture.height - source[1] - Math.abs(source[3]);
    this.dc.picture(picture, target, source, { blend: blendOf(rop) });
  }

  font(at, length) {
    const [height, , turn, , weight] = Array.from({ length: 5 }, (_, index) => this.i16(at + index * 2));
    const [italic, underline, strike, charset] = this.part(at + 10, 4);
    const page = CHARSETS[charset];
    return { height, turn, weight, italic, underline, strike, page, symbol: charset === 2, face: upTo(decoderFor(page ?? 1252).decode(this.part(at + 18, Math.min(32, length - 18)))) };
  }

  decode(bytes) { return decoderFor(this.dc.dc.font.page ?? 1252).decode(bytes); }

  extText(at, length) {
    const [y, x, count, options] = [this.i16(at), this.i16(at + 2), this.u16(at + 4), this.u16(at + 6)];
    const boxed = options & 6;
    const start = at + 8 + (boxed ? 8 : 0);
    const area = boxed ? [0, 2, 4, 6].map((offset) => this.i16(at + 8 + offset)) : undefined;
    const raw = this.part(start, count);
    const text = this.decode(raw);
    const after = start + count + (count & 1);
    let widths;
    let drops;
    if (options & 0x2000 && after + count * 4 <= at + length) {
      widths = Array.from({ length: count }, (_, index) => this.i16(after + index * 4));
      drops = widths.map((_, index) => this.i16(after + index * 4 + 2));
    } else if (after + count * 2 <= at + length) {
      const steps = Array.from({ length: count }, (_, index) => this.i16(after + index * 2));
      // Letters of two bytes have two distances.
      if (text.length === count) widths = steps;
      else {
        let index = 0;
        widths = [...text].map((sign) => (sign.charCodeAt(0) > 0x7f && raw[index] > 0x7f ? steps[index++] + (steps[index++] ?? 0) : steps[index++]));
        if (index !== count) widths = undefined;
      }
    }
    this.dc.text(text, x, y, { widths, drops, area, opaque: Boolean(options & 2), clipped: Boolean(options & 4) });
  }
}

export const isMetafile = (bytes) => bytes.length > 44 && (isSvm(bytes) || String.fromCharCode(...bytes.subarray(40, 44)) === " EMF" ||
  (bytes[0] === 0xd7 && bytes[1] === 0xcd && bytes[2] === 0xc6 && bytes[3] === 0x9a) || ((bytes[0] === 1 || bytes[0] === 2) && bytes[1] === 0 && bytes[2] === 9 && bytes[3] === 0));

/** An address for a picture browsers cannot show themselves, or null. */
export function metafileUrl(bytes) {
  const svg = metafileToSvg(bytes);
  return svg && URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
}

/** The drawing as SVG text, or null when it holds nothing that can be drawn. */
export function metafileToSvg(bytes) {
  try {
    if (isSvm(bytes)) return svmToSvg(bytes, (file) => `data:image/bmp;base64,${base64(file)}`);
    const isEmf = bytes.length > 88 && String.fromCharCode(...bytes.subarray(40, 44)) === " EMF";
    return isEmf ? new Emf(bytes).draw() : new Wmf(bytes).draw();
  } catch { /* Damaged, or far larger than a picture should be. */
    return null;
  }
}
