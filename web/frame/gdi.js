// A small copy of the Windows drawing surface that writes SVG. Metafiles are
// lists of calls to it. Points go through the same steps as on Windows:
// logical units, the world matrix, then the window and viewport.

const MM = { 2: 0.1, 3: 0.01, 4: 0.254, 5: 0.0254, 6: 25.4 / 1440 };
const DASHES = { 1: [18, 6], 2: [3, 3], 3: [9, 6, 3, 6], 4: [9, 3, 3, 3, 3, 3] };
const WIDE_DASHES = { 1: [3, 1], 2: [1, 1], 3: [3, 1, 1, 1], 4: [3, 1, 1, 1, 1, 1] };
const HATCHES = ["M0 4H8", "M4 0V8", "M0 0L8 8", "M8 0L0 8", "M0 4H8M4 0V8", "M0 0L8 8M8 0L0 8"];
const MAX_OUTPUT = 20_000_000;
const CURVE = 0.5522847498;

export const multiply = (a, b) => [
  a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3],
  a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5],
];
const IDENTITY = [1, 0, 0, 1, 0, 0];
const short = (value) => String(Math.round(value * 100) / 100);
const escape = (text) => text.replace(/[\0-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, "").replace(/[&<>"]/g, (sign) => `&#${sign.charCodeAt(0)};`);
export const rgb = (value) => `#${[value & 255, (value >> 8) & 255, (value >> 16) & 255].map((part) => part.toString(16).padStart(2, "0")).join("")}`;

export const STOCK = {
  0: { brush: { color: "#ffffff" } }, 1: { brush: { color: "#c0c0c0" } }, 2: { brush: { color: "#808080" } }, 3: { brush: { color: "#404040" } },
  4: { brush: { color: "#000000" } }, 5: { brush: { none: true } }, 6: { pen: { color: "#ffffff", width: 0, style: 0 } },
  7: { pen: { color: "#000000", width: 0, style: 0 } }, 8: { pen: { none: true } },
  ...Object.fromEntries([10, 11, 12, 13, 14, 16, 17].map((id) => [id, { font: { height: -12, face: id < 13 ? "Courier New" : "Arial" } }])),
};

export class Surface {
  /** `pixels` is the number of device units in a millimetre. */
  constructor(pixels = 96 / 25.4) {
    this.pixels = pixels;
    this.out = [];
    this.defs = [];
    this.size = 0;
    this.ids = 0;
    this.saved = [];
    this.path = null;
    this.bounds = [Infinity, Infinity, -Infinity, -Infinity];
    this.dc = {
      world: IDENTITY, mode: 1, windowAt: [0, 0], window: [1, 1], viewportAt: [0, 0], viewport: [1, 1], at: [0, 0],
      pen: STOCK[7].pen, brush: STOCK[0].brush, font: STOCK[13].font, color: "#000000", back: "#ffffff", opaque: true,
      align: 0, winding: false, clip: null, clockwise: false, miter: 10, rop: 13,
    };
  }

  save() { this.saved.push({ ...this.dc }); }

  /** Negative counts are relative to now, positive ones to the start. */
  restore(count) {
    const at = count < 0 ? this.saved.length + count : count - 1;
    if (at < 0 || at >= this.saved.length) return;
    this.dc = this.saved[at];
    this.saved.length = at;
  }

  select(object) {
    if (object?.pen) this.dc.pen = object.pen;
    if (object?.brush) this.dc.brush = object.brush;
    if (object?.font) this.dc.font = object.font;
    if (object?.region) this.clipTo(this.rectsPath(object.region), true);
  }

  // Coordinates

  /** From logical units to device units. */
  get matrix() {
    const { world, mode, windowAt, window, viewportAt, viewport } = this.dc;
    let [scaleX, scaleY] = [1, 1];
    if (MM[mode]) {
      scaleX = MM[mode] * this.pixels;
      scaleY = -scaleX;
    } else if (mode >= 7) {
      [scaleX, scaleY] = [viewport[0] / (window[0] || 1), viewport[1] / (window[1] || 1)];
      if (mode === 7) {
        const least = Math.min(Math.abs(scaleX), Math.abs(scaleY));
        [scaleX, scaleY] = [Math.sign(scaleX) * least, Math.sign(scaleY) * least];
      }
    }
    return multiply(world, [scaleX, 0, 0, scaleY, viewportAt[0] - windowAt[0] * scaleX, viewportAt[1] - windowAt[1] * scaleY]);
  }

  get scale() {
    const [a, b, c, d] = this.matrix;
    return Math.sqrt(Math.abs(a * d - b * c)) || 1;
  }

  point(x, y, matrix = this.matrix) {
    const at = [x * matrix[0] + y * matrix[2] + matrix[4], x * matrix[1] + y * matrix[3] + matrix[5]];
    this.see(at);
    return `${short(at[0])} ${short(at[1])}`;
  }

  see([x, y]) {
    const { bounds } = this;
    if (!Number.isFinite(x + y)) return;
    bounds[0] = Math.min(bounds[0], x);
    bounds[1] = Math.min(bounds[1], y);
    bounds[2] = Math.max(bounds[2], x);
    bounds[3] = Math.max(bounds[3], y);
  }

  // Outlines. Each returns path data in device units.

  lines(points, close = false, start = "M") {
    const { matrix } = this;
    return points.length ? `${start}${points.map(([x, y]) => this.point(x, y, matrix)).join("L")}${close ? "Z" : ""}` : "";
  }

  curves(points, start = "M") {
    const { matrix } = this;
    const all = points.map(([x, y]) => this.point(x, y, matrix));
    let d = start === "M" ? `M${all.shift()}` : "";
    for (let at = 0; at + 3 <= all.length; at += 3) d += `C${all.slice(at, at + 3).join(" ")}`;
    return d;
  }

  rect(left, top, right, bottom) { return this.lines([[left, top], [right, top], [right, bottom], [left, bottom]], true); }
  rectsPath(rects) { return rects.map((rect) => this.rect(...rect)).join(""); }

  /** Part of an ellipse in logical units, as curves of at most a quarter turn. */
  arcPoints([left, top, right, bottom], from, sweep) {
    const [cx, cy, rx, ry] = [(left + right) / 2, (top + bottom) / 2, (right - left) / 2, (bottom - top) / 2];
    const count = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-9));
    const step = sweep / count;
    const k = (4 / 3) * Math.tan(step / 4);
    const points = [[cx + rx * Math.cos(from), cy + ry * Math.sin(from)]];
    for (let index = 0; index < count; index += 1) {
      const [a, b] = [from + index * step, from + (index + 1) * step];
      points.push([cx + rx * (Math.cos(a) - k * Math.sin(a)), cy + ry * (Math.sin(a) + k * Math.cos(a))]);
      points.push([cx + rx * (Math.cos(b) + k * Math.sin(b)), cy + ry * (Math.sin(b) - k * Math.cos(b))]);
      points.push([cx + rx * Math.cos(b), cy + ry * Math.sin(b)]);
    }
    return points;
  }

  /** The curve between two rays from the middle of the box. */
  arcBetween([x3, y3, x4, y4], [x1, y1], [x2, y2], start) {
    const box = [Math.min(x3, x4), Math.min(y3, y4), Math.max(x3, x4), Math.max(y3, y4)];
    const [cx, cy, rx, ry] = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2, (box[2] - box[0]) / 2 || 1, (box[3] - box[1]) / 2 || 1];
    const from = Math.atan2((y1 - cy) / ry, (x1 - cx) / rx);
    let sweep = Math.atan2((y2 - cy) / ry, (x2 - cx) / rx) - from;
    // Counterclockwise on the screen is towards smaller angles.
    if (this.dc.clockwise) while (sweep <= 0) sweep += 2 * Math.PI;
    else while (sweep >= 0) sweep -= 2 * Math.PI;
    const points = this.arcPoints(box, from, sweep);
    return { points, d: start === "L" ? `L${this.point(...points[0])}${this.curves(points.slice(1), "")}` : this.curves(points), middle: [cx, cy] };
  }

  ellipse(box) { return `${this.curves(this.arcPoints(box, 0, 2 * Math.PI))}Z`; }

  roundRect([left, top, right, bottom], width, height) {
    const [rx, ry] = [Math.min(Math.abs(width), Math.abs(right - left)) / 2 * Math.sign(right - left), Math.min(Math.abs(height), Math.abs(bottom - top)) / 2 * Math.sign(bottom - top)];
    const [kx, ky] = [rx * (1 - CURVE), ry * (1 - CURVE)];
    const p = (x, y) => this.point(x, y);
    return `M${p(left + rx, top)}L${p(right - rx, top)}C${p(right - kx, top)} ${p(right, top + ky)} ${p(right, top + ry)}L${p(right, bottom - ry)}` +
      `C${p(right, bottom - ky)} ${p(right - kx, bottom)} ${p(right - rx, bottom)}L${p(left + rx, bottom)}C${p(left + kx, bottom)} ${p(left, bottom - ky)} ${p(left, bottom - ry)}` +
      `L${p(left, top + ry)}C${p(left, top + ky)} ${p(left + kx, top)} ${p(left + rx, top)}Z`;
  }

  // Drawing

  emit(text, blend) {
    if (blend && !this.blends) {
      // Mixing needs something to mix with: paper is white.
      this.blends = true;
      this.out.unshift('<path d="M-1e6 -1e6H1e6V1e6H-1e6Z" fill="#ffffff"/>');
    }
    this.size += text.length;
    if (this.size > MAX_OUTPUT) throw new Error("The drawing is too large");
    const look = `${this.dc.clip ? ` clip-path="url(#${this.dc.clip})"` : ""}${blend ? ` style="mix-blend-mode:${blend}"` : ""}`;
    this.out.push(look ? `<g${look}>${text}</g>` : text);
  }

  define(make) {
    const id = `i${this.ids += 1}`;
    const text = make(id);
    this.size += text.length;
    this.defs.push(text);
    return id;
  }

  /** Draws path data, or keeps it when a path is being recorded. */
  shape(d, { fill = true, stroke = true } = {}) {
    if (!d) return;
    if (this.path !== null) {
      this.path += d;
      return;
    }
    const paint = [fill ? this.fillOf(this.dc.brush) : 'fill="none"', stroke ? this.strokeOf(this.dc.pen) : ""];
    if (paint[0] === 'fill="none"' && !paint[1]) return;
    this.emit(`<path d="${d}" ${paint.join(" ")}/>`);
  }

  fillOf(brush) {
    if (brush.none || this.dc.rop === 11) return 'fill="none"';
    const rule = this.dc.winding ? "" : ' fill-rule="evenodd"';
    if (brush.hatch === undefined && !brush.image) return `fill="${brush.color}"${rule}`;
    brush.id ??= this.define((id) => {
      if (brush.image) return `<pattern id="${id}" patternUnits="userSpaceOnUse" width="${brush.image.width}" height="${brush.image.height}"><image width="${brush.image.width}" height="${brush.image.height}" href="${brush.image.url}"/></pattern>`;
      const ground = this.dc.opaque ? `<path d="M0 0H8V8H0Z" fill="${this.dc.back}"/>` : "";
      return `<pattern id="${id}" patternUnits="userSpaceOnUse" width="8" height="8">${ground}<path d="${HATCHES[brush.hatch] ?? HATCHES[0]}" stroke="${brush.color}" fill="none"/></pattern>`;
    });
    return `fill="url(#${brush.id})"${rule}`;
  }

  strokeOf(pen) {
    if (pen.none || this.dc.rop === 11) return "";
    const width = pen.cosmetic ? pen.width : pen.width * this.scale;
    // Thin lines are one pixel wide on Windows, at any size.
    const thin = !(width > 1);
    const dash = pen.dashes?.map((part) => part * (pen.cosmetic ? 1 : this.scale)) ?? (thin ? DASHES : WIDE_DASHES)[pen.style]?.map((part) => part * (thin ? 1 : width));
    return `stroke="${pen.color}" stroke-width="${thin ? 1 : short(width)}"${thin ? ' vector-effect="non-scaling-stroke"' : ""}` +
      `${dash?.length ? ` stroke-dasharray="${dash.map(short).join(" ")}"` : ""}` +
      ` stroke-linecap="${pen.cap ?? "round"}" stroke-linejoin="${pen.join ?? "round"}"${pen.join === "miter" ? ` stroke-miterlimit="${short(Math.max(1, this.dc.miter))}"` : ""}`;
  }

  // Clipping. Each area points at the one it narrows.

  clipTo(d, replace = false, rule = "nonzero") {
    if (!d) {
      if (replace) this.dc.clip = null;
      return;
    }
    const before = replace ? null : this.dc.clip;
    this.dc.clip = this.define((id) => `<clipPath id="${id}"${before ? ` clip-path="url(#${before})"` : ""}><path d="${d}" clip-rule="${rule}"/></clipPath>`);
  }

  exclude(d) { this.clipTo(`M-1e6 -1e6H1e6V1e6H-1e6Z${d}`, false, "evenodd"); }

  // Text and pictures

  /** `widths` holds the distance from each character to the next one. */
  text(text, x, y, { widths, drops, area, opaque = false, clipped = false } = {}) {
    const { dc } = this;
    const { font } = dc;
    const { clip } = dc;
    if (opaque && area) this.emit(`<path d="${this.rect(...area)}" fill="${dc.back}"/>`);
    if (clipped && area) this.clipTo(this.rect(...area));
    if (dc.align & 1) [x, y] = dc.at;
    const size = (font.height < 0 ? -font.height : font.height / 1.15) || 12;
    const plain = text.replace(/[\0-\x1f]/g, " ");
    const length = widths ? widths.reduce((sum, width) => sum + width, 0) : 0;
    if (plain.trim() && this.path === null) {
      const matrix = this.matrix;
      const anchor = dc.align & 6;
      const turn = -((font.turn ?? 0) / 10) * (Math.PI / 180);
      const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
      // Text stands upright even when the y axis points up.
      const flipY = matrix[0] * matrix[3] - matrix[1] * matrix[2] < 0 ? -1 : 1;
      const own = multiply([cos, sin, -sin, cos, 0, 0], [1, 0, 0, flipY, x, y]);
      const place = multiply(own, matrix);
      const [ascent, descent] = [size * 0.905, size * 0.212];
      const down = (dc.align & 24) === 24 ? 0 : dc.align & 8 ? -descent : ascent;
      const known = length || size * 0.5 * plain.length;
      const left = anchor === 6 ? -length / 2 : anchor === 2 ? -length : 0;
      for (const corner of [[left, down - ascent], [left + known, down - ascent], [left, down + descent], [left + known, down + descent]]) this.point(...corner, place);
      const box = `M${this.point(left, down - ascent, place)}L${this.point(left + known, down - ascent, place)}L${this.point(left + known, down + descent, place)}L${this.point(left, down + descent, place)}Z`;
      if (dc.opaque && !area && length) this.emit(`<path d="${box}" fill="${dc.back}"/>`);
      let position = `x="${short(left)}"`;
      // Scripts that join their letters keep them together.
      if (widths && !/[\u0590-\u109f\u1780-\u17ff\ud800-\udfff\ufb1d-\ufeff]/.test(plain)) {
        let at = left;
        position = `x="${widths.map((width) => {
          const here = short(at);
          at += width;
          return here;
        }).join(" ")}"`;
      } else if (length > 0) position += ` textLength="${short(length)}"`;
      let sink = short(down);
      if (drops) {
        // Each character can also move up from the one before it.
        let at = down;
        sink = drops.map((drop) => {
          const here = short(at);
          at -= drop;
          return here;
        }).join(" ");
      }
      const face = escape((font.face ?? "Arial").replace(/^@/, "").replace(/['\\]/g, ""));
      const lines = [font.underline && "underline", font.strike && "line-through"].filter(Boolean).join(" ");
      const shown = font.symbol ? plain.replace(/[\x20-\xff]/g, (sign) => String.fromCharCode(0xf000 + sign.charCodeAt(0))) : plain;
      this.emit(`<text xml:space="preserve" transform="matrix(${place.map((part) => Number(part.toPrecision(7))).join(" ")})" ${position} y="${sink}" font-family="'${face}', sans-serif" font-size="${short(size)}"` +
        `${font.weight > 400 ? ` font-weight="${Math.min(900, font.weight)}"` : ""}${font.italic ? ' font-style="italic"' : ""}${lines ? ` text-decoration="${lines}"` : ""}` +
        `${!length && anchor ? ` text-anchor="${anchor === 6 ? "middle" : "end"}"` : ""} fill="${dc.color}">${escape(shown)}</text>`);
    }
    if (dc.align & 1) dc.at = [x + length, y];
    dc.clip = clip;
  }

  /** `source` is the part of the picture to show. The target may be mirrored. */
  picture(image, [x, y, width, height], source, { blend, opacity, matrix = this.matrix } = {}) {
    if (!image || !width || !height) return;
    const [left, top, across, down] = source ?? [0, 0, image.width, image.height];
    if (!across || !down) return;
    const place = multiply([width / across, 0, 0, height / down, x, y], matrix);
    for (const corner of [[0, 0], [across, 0], [0, down], [across, down]]) this.point(...corner, place);
    this.emit(`<g transform="matrix(${place.map((part) => Number(part.toPrecision(7))).join(" ")})"${opacity < 1 ? ` opacity="${opacity}"` : ""}>` +
      `<svg width="${Math.abs(across)}" height="${Math.abs(down)}" viewBox="${left} ${top} ${Math.abs(across)} ${Math.abs(down)}" preserveAspectRatio="none">` +
      `<image width="${image.width}" height="${image.height}" preserveAspectRatio="none" href="${image.url}"/></svg></g>`, blend);
  }

  /** What a copy without a picture does: paint with the brush, black or white. */
  paint(rop, left, top, width, height) {
    const kind = rop >>> 16;
    const fill = { 0x42: 'fill="#000000"', 0xff: 'fill="#ffffff"', 0xf0: this.fillOf(this.dc.brush) }[kind];
    if (fill && width && height) this.emit(`<path d="${this.rect(left, top, left + width, top + height)}" ${fill}/>`);
  }

  /** The finished picture. `box` is its frame in device units; without one, all that was drawn. */
  svg(box) {
    if (!this.out.length) return null;
    const [left, top, right, bottom] = box ?? this.bounds;
    const [width, height] = [right - left, bottom - top];
    if (!(width > 0 && height > 0 && Number.isFinite(width + height))) return null;
    const scale = 800 / Math.max(width, height);
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${short(Math.max(1, width * scale))}" height="${short(Math.max(1, height * scale))}" viewBox="${short(left)} ${short(top)} ${short(width)} ${short(height)}" preserveAspectRatio="none">` +
      `<defs>${this.defs.join("")}</defs>${this.out.join("")}</svg>`;
  }
}
