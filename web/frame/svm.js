// Turns the drawings of LibreOffice and OpenOffice (StarView metafiles) into
// SVG. Documents keep them as pictures of embedded objects and of tables.
// Each action has a number, a version and a length, so unknown ones are skipped.
import { Surface, rgb } from "./gdi.js";

const MAX_ACTIONS = 200_000;
const INCH = 96;
const UNITS = [INCH / 2540, INCH / 254, INCH / 25.4, INCH / 2.54, INCH / 1000, INCH / 100, INCH / 10, INCH, INCH / 72, INCH / 1440, 1];
const RELATIVE = 13;
const NONE = { none: true };

export const isSvm = (bytes) => String.fromCharCode(...bytes.subarray(0, 6)) === "VCLMTF";

class Reader {
  constructor(bytes) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.at = 0;
  }

  step(size) { this.at += size; return this.at - size; }
  u8() { return this.view.getUint8(this.step(1)); }
  u16() { return this.view.getUint16(this.step(2), true); }
  i16() { return this.view.getInt16(this.step(2), true); }
  u32() { return this.view.getUint32(this.step(4), true); }
  i32() { return this.view.getInt32(this.step(4), true); }
  point() { return [this.i32(), this.i32()]; }
  rect() { return [this.i32(), this.i32(), this.i32(), this.i32()]; }
  /** Red and blue are the other way round than on Windows. */
  color() { const value = this.u32(); return rgb(((value & 255) << 16) | (value & 0xff00) | ((value >> 16) & 255)); }
  bytesText() { const from = this.step(this.u16()); return String.fromCharCode(...this.bytes.subarray(from, this.at)); }
  text(length = this.u16()) { return String.fromCharCode(...Array.from({ length }, () => this.u16())); }

  /** A part with a version and a length of its own. */
  part(read) {
    const [version, length] = [this.u16(), this.u32()];
    const end = this.at + length;
    const value = read(version, end);
    this.at = end;
    return value;
  }

  points() { return Array.from({ length: this.u16() }, () => this.point()); }

  /** Points of which some only pull the line towards them. */
  curve() {
    return this.part(() => {
      const points = this.points();
      return { points, flags: this.u8() ? points.map(() => this.u8()) : [] };
    });
  }
}

class Svm {
  constructor(bytes) {
    this.in = new Reader(bytes);
    this.surface = new Surface();
    this.dc.mode = 8;
    this.dc.opaque = false;
  }

  get dc() { return this.surface.dc; }

  draw(bitmap) {
    const { in: file, surface } = this;
    this.bitmap = bitmap;
    file.at = 6;
    const [width, height, count] = file.part(() => {
      file.u32();
      this.map();
      return [file.i32(), file.i32(), file.u32()];
    });
    const { matrix } = surface;
    const [origin, corner] = [[0, 0], [width, height]].map(([x, y]) => [x * matrix[0] + matrix[4], y * matrix[3] + matrix[5]]);
    for (let index = 0; index < Math.min(count, MAX_ACTIONS) && file.at + 8 <= file.bytes.length; index += 1) {
      const kind = file.u16();
      file.part((version, end) => {
        try {
          this[`a${kind}`]?.(version, end);
        } catch (error) {
          if (!(error instanceof RangeError)) throw error;
        }
      });
    }
    return surface.svg([...origin, ...corner]);
  }

  /** Units and origin. */
  map() {
    const { in: file, dc } = this;
    file.part(() => {
      const [unit, [x, y]] = [file.u16(), file.point()];
      const [across, down] = [0, 1].map(() => file.i32() / (file.i32() || 1));
      const isRelative = unit === RELATIVE;
      const scale = isRelative ? 1 : UNITS[unit] ?? UNITS[0];
      dc.windowAt = isRelative ? [dc.windowAt[0] / across - x, dc.windowAt[1] / down - y] : [-x, -y];
      dc.viewport = isRelative ? [dc.viewport[0] * across, dc.viewport[1] * down] : [scale * across, scale * down];
    });
  }

  pen(line) {
    const { dc } = this;
    if (dc.pen.none) return;
    dc.pen = { color: dc.pen.color, width: line?.width ?? 0, style: 0, cap: line?.cap ?? "butt", dashes: line?.dashes };
  }

  /** The look of a line: its width and dashes. */
  line() {
    const { in: file } = this;
    return file.part((version) => {
      const look = { style: file.u16(), width: file.i32() };
      if (version >= 2 && look.style === 2) {
        const [dashes, dash, dots, dot, gap] = [file.u16(), file.i32(), file.u16(), file.i32(), file.i32()];
        const list = [...Array(Math.min(dashes, 8)).fill(dash), ...Array(Math.min(dots, 8)).fill(dot)].flatMap((size) => [size, gap]);
        if (list.some(Boolean)) look.dashes = list;
      }
      return look;
    });
  }

  outline({ points, flags = [] }, close) {
    if (!flags.includes(2)) return this.surface.lines(points, close);
    let d = `M${this.surface.point(...points[0])}`;
    for (let index = 1; index < points.length; index += 1) {
      if (flags[index] === 2 && index + 2 < points.length) {
        d += `C${points.slice(index, index + 3).map((point) => this.surface.point(...point)).join(" ")}`;
        index += 2;
      } else d += `L${this.surface.point(...points[index])}`;
    }
    return close ? `${d}Z` : d;
  }

  a102(version) {
    const points = [this.in.point(), this.in.point()];
    this.pen(version >= 2 ? this.line() : null);
    this.surface.shape(this.surface.lines(points), { fill: false });
  }

  a103() { this.closed(this.surface.rect(...this.in.rect())); }
  a104() { this.closed(this.surface.roundRect(this.in.rect(), this.in.u32() * 2, this.in.u32() * 2)); }
  a105() { this.closed(this.surface.ellipse(this.in.rect())); }
  a106() { this.surface.shape(this.arc().d, { fill: false }); }
  a107() { const { d, middle } = this.arc(); this.closed(`${d}L${this.surface.point(...middle)}Z`); }
  a108() { this.closed(`${this.arc().d}Z`); }
  arc() { return this.surface.arcBetween(this.in.rect(), this.in.point(), this.in.point()); }

  closed(d) {
    this.pen();
    this.surface.shape(d);
  }

  a109(version) {
    let shape = { points: this.in.points() };
    this.pen(version >= 2 ? this.line() : null);
    if (version >= 3 && this.in.u8()) shape = this.in.curve();
    this.surface.shape(this.outline(shape, false), { fill: false });
  }

  a110(version) {
    let shape = { points: this.in.points() };
    if (version >= 2 && this.in.u8()) shape = this.in.curve();
    this.closed(this.outline(shape, true));
  }

  shapes() {
    return Array.from({ length: this.in.u16() }, () => ({ points: this.in.points() }));
  }

  a111(version) {
    const list = this.shapes();
    if (version >= 2) for (let left = this.in.u16(); left > 0; left -= 1) list[this.in.u16()] = this.in.curve();
    this.closed(list.map((shape) => this.outline(shape, true)).join(""));
  }

  a142() {
    const list = this.shapes();
    const { brush } = this.dc;
    const seen = 100 - this.in.u16();
    if (brush.none) return;
    this.dc.brush = { color: `rgb(from ${brush.color} r g b / ${seen}%)` };
    this.closed(list.map((shape) => this.outline(shape, true)).join(""));
    this.dc.brush = brush;
  }

  a112(version) {
    const { in: file } = this;
    const [spot, plain, index, length] = [file.point(), this.oldText(), file.u16(), file.u16()];
    this.words(version >= 2 ? file.text() : plain, spot, index, length);
  }

  a113(version) {
    const { in: file } = this;
    const [spot, plain, index, length, count] = [file.point(), this.oldText(), file.u16(), file.u16(), file.u32()];
    // Where each letter ends.
    const ends = Array.from({ length: count }, () => file.i32());
    const widths = count && count === length ? ends.map((end, at) => end - (ends[at - 1] ?? 0)) : undefined;
    this.words(version >= 2 ? file.text() : plain, spot, index, length, widths);
  }

  a114(version) {
    const { in: file } = this;
    const [spot, plain, , index, length] = [file.point(), this.oldText(), file.u32(), file.u16(), file.u16()];
    this.words(version >= 2 ? file.text() : plain, spot, index, length);
  }

  /** The text as older programs know it. The font says how its letters are written. */
  oldText() { return this.isWide ? this.in.text(this.in.u32()) : this.in.bytesText(); }

  words(text, [x, y], index, length, widths) {
    const part = text.slice(index, index + length);
    this.surface.text(part, x, y, { widths: widths?.length === part.length ? widths : undefined });
  }

  /** A bitmap is a whole BMP file, and the places are at the end. The size in the file can be wrong. */
  image(end, places, isMasked) {
    const { in: file } = this;
    const start = file.at;
    const last = end - places * 16;
    const size = file.view.getUint32(start + 2, true);
    const bytes = file.bytes.subarray(start, isMasked ? Math.min(last, start + size) : last);
    const [width, height] = [file.view.getInt32(start + 18, true), Math.abs(file.view.getInt32(start + 22, true))];
    file.at = last;
    const [place, source] = Array.from({ length: places }, () => [...file.point(), ...file.point()]);
    this.surface.picture({ url: this.bitmap(bytes), width, height }, place, source);
  }

  a117(version, end) { this.image(end, 1); }
  a118(version, end) { this.image(end, 2); }
  a120(version, end) { this.image(end, 1, true); }
  a121(version, end) { this.image(end, 2, true); }

  a125() {
    const { in: file, surface } = this;
    const area = file.rect();
    const [style, from, to, angle] = file.part(() => [file.u16(), file.color(), file.color(), file.u16()]);
    const id = surface.define((name) => (style < 2
      ? `<linearGradient id="${name}" gradientTransform="rotate(${90 - angle / 10} 0.5 0.5)"><stop stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient>`
      : `<radialGradient id="${name}"><stop stop-color="${to}"/><stop offset="1" stop-color="${from}"/></radialGradient>`));
    surface.emit(`<path d="${surface.rect(...area)}" fill="url(#${id})"/>`);
  }

  a129() { this.surface.clipTo(this.surface.rect(...this.in.rect())); }

  a132() { const color = this.in.color(); this.dc.pen = this.in.u8() ? { color, width: 0, style: 0 } : NONE; }
  a133() { const color = this.in.color(); this.dc.brush = this.in.u8() ? { color } : NONE; }
  a134() { this.dc.color = this.in.color(); }
  a136() { this.dc.align = { 1: 24, 2: 8 }[this.in.u16()] ?? 0; }
  a137() { this.map(); }

  a138() {
    const { in: file } = this;
    this.dc.font = file.part(() => {
      const [face] = [file.bytesText(), file.bytesText()];
      const [, height] = file.point();
      const [charset, , , weight, underline, strike, italic, , , turn] = Array.from({ length: 10 }, () => file.i16());
      this.isWide = charset === -1;
      return { face: face.split(";")[0], height: -Math.abs(height), weight: weight > 0 ? weight * 100 - 100 : 400, underline: underline > 0 && underline < 4, strike: strike > 0 && strike < 3, italic: italic === 1 || italic === 2, turn };
    });
  }

  a139() { this.surface.save(); this.in.u16(); }
  a140() { this.surface.restore(-1); }
}

/** `bitmap` gives the address of a BMP file. */
export const svmToSvg = (bytes, bitmap) => new Svm(bytes).draw(bitmap);
