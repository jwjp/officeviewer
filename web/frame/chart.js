// Draws charts as SVG text. The readers for each file format make the model:
//
// { title, legend, back, border, plotBack, size, color, groups, x, y, y2 }
//   title, legend: { text or side, size, color, bold, at: [x, y] in parts of the chart }
//   groups: { kind, horizontal, stacked, percent, gap, overlap, hole, turn, second, vary, series }
//   series: { name, color, line, marker, values, categories, xs, sizes, points, labels, smooth }
//     trends: { type, order, period, intercept, forward, backward, name, line, equation, square }, see trend.js
//     errors: { axis: "x" or "y", line, cap } and what errorRange() in trend.js takes
//   axes: { title, min, max, step, hidden, reverse, format, grid, log, low, size, color, between }
//
// Three-dimensional charts are drawn flat.
import { formatValue } from "./number-format.js";
import { errorRange, trendOf } from "./trend.js";

const PT = 96 / 72;
const PALETTE = ["#4472c4", "#ed7d31", "#a5a5a5", "#ffc000", "#5b9bd5", "#70ad47"];
const MAX_POINTS = 20_000;
const MARKERS = ["diamond", "square", "triangle", "x", "star", "circle", "plus", "dash"];

const n = (value) => String(Math.round(value * 100) / 100);
const escape = (text) => String(text).replace(/[\0-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, "").replace(/[&<>"]/g, (sign) => `&#${sign.charCodeAt(0)};`);
const widthOf = (text, size) => [...String(text)].reduce((sum, sign) => sum + (sign.charCodeAt(0) >= 0x1100 ? 1 : /[iljtfr.,:;'!| ]/.test(sign) ? 0.3 : /[A-ZMWmw%]/.test(sign) ? 0.68 : 0.53), 0) * size;
const known = (values) => values.filter((value) => Number.isFinite(value));

/** Breaks text into lines that fit, or cuts it short. */
function wrap(text, room, size, most) {
  const lines = [];
  for (const paragraph of String(text).split("\n")) {
    let line = "";
    for (const word of paragraph.split(/(?<=\s)|(?<=[\u1100-\uffff])/)) {
      if (line && widthOf(line + word.trimEnd(), size) > room) {
        lines.push(line.trimEnd());
        line = "";
      }
      line += word;
    }
    lines.push(line.trimEnd());
  }
  if (lines.length > most) {
    lines.length = most;
    lines[most - 1] += "…";
  }
  return lines;
}

/** Round limits and steps that hold all values, as spreadsheets choose them. */
export function scaleFor(values, axis = {}, room = 300, { percent = false } = {}) {
  const all = known(values);
  let low = Math.min(...all);
  let high = Math.max(...all);
  if (!all.length) [low, high] = [0, 1];
  if (axis.log) {
    const base = axis.log;
    // Zero has no place on this axis; piles start there all the same.
    low = Math.min(...all.filter((value) => value > 0));
    if (!Number.isFinite(low)) low = 1;
    const from = axis.min > 0 ? Math.log(axis.min) / Math.log(base) : Math.floor(Math.log(Math.max(low, 1e-12)) / Math.log(base) + 1e-9);
    const to = axis.max > 0 ? Math.log(axis.max) / Math.log(base) : Math.max(from + 1, Math.ceil(Math.log(Math.max(high, 1e-12)) / Math.log(base) - 1e-9));
    const ticks = [];
    for (let power = Math.ceil(from); power <= to + 1e-9 && ticks.length < 100; power += 1) ticks.push(base ** power);
    return { min: base ** from, max: base ** to, ticks, at: (value) => (Math.log(Math.max(value, 1e-300)) / Math.log(base) - from) / (to - from || 1) };
  }
  // The axis starts at zero unless all values are far from it.
  if (low > 0 && (high - low) / high > 1 / 6) low = 0;
  else if (low > 0 && high === low) low = 0;
  if (high < 0 && (high - low) / -low > 1 / 6) high = 0;
  else if (high < 0 && high === low) high = 0;
  if (low === high) high = low + 1;
  low = axis.min ?? low;
  high = axis.max ?? high;
  if (!(high > low)) high = low + 1;
  let { step } = axis;
  if (!(step > 0) || (high - low) / step > 200) {
    const rough = (high - low) / Math.max(2, Math.min(10, Math.floor(room / 32)));
    const power = 10 ** Math.floor(Math.log10(rough));
    step = [1, 2, 5, 10].find((part) => part * power >= rough * 0.999) * power;
  }
  const spare = percent ? 0 : (high - low) * 0.05;
  const min = axis.min ?? (low === 0 ? 0 : Math.floor((low - (low < 0 || low !== 0 ? spare : 0)) / step + 1e-9) * step);
  const max = axis.max ?? (high === 0 ? 0 : Math.ceil((high + spare) / step - 1e-9) * step);
  const ticks = [];
  for (let index = 0; ticks.length < 250; index += 1) {
    const value = min + index * step;
    if (value > max + step * 1e-6) break;
    ticks.push(Number(value.toPrecision(12)));
  }
  return { min, max, ticks, step, at: (value) => (value - min) / (max - min) };
}

const TRENDS = { linear: "Linear", exp: "Expon.", log: "Log.", power: "Power", poly: "Poly.", movingAvg: "Moving average" };
const allowsTrends = (group) => !group.stacked && !group.percent && ["bar", "line", "scatter", "bubble", "area"].includes(group.kind);
const xsOf = (series, free) => (free && series.xs ? series.xs : series.values.map((_, at) => at + 1));

class Chart {
  constructor(model, width, height) {
    Object.assign(this, { model, width, height });
    this.out = [];
    this.size = (model.size ?? 10) * PT;
    this.color = model.color ?? "#595959";
    // Room that is still free: left, top, right, bottom.
    this.free = [8, 8, width - 8, height - 8];
  }

  text(text, x, y, { size = this.size, color = this.color, anchor = "middle", bold, italic, turn } = {}) {
    if (text === "" || text === undefined || text === null) return;
    this.out.push(`<text x="${n(x)}" y="${n(y)}" font-size="${n(size)}" fill="${escape(color)}"${anchor === "start" ? "" : ` text-anchor="${anchor}"`}${bold ? ' font-weight="bold"' : ""}${italic ? ' font-style="italic"' : ""}${turn ? ` transform="rotate(${turn} ${n(x)} ${n(y)})"` : ""}>${escape(text)}</text>`);
  }

  path(d, { fill = "none", stroke, width = 1, dash, extra = "" } = {}) {
    if (!d || (fill === "none" && !stroke)) return;
    this.out.push(`<path d="${d}" fill="${escape(fill)}"${stroke ? ` stroke="${escape(stroke)}" stroke-width="${n(width)}"${dash ? ` stroke-dasharray="${dash.map((part) => n(part * Math.max(1, width))).join(" ")}"` : ""}` : ""}${extra}/>`);
  }

  box([left, top, right, bottom], look) { this.path(`M${n(left)} ${n(top)}H${n(right)}V${n(bottom)}H${n(left)}Z`, look); }

  draw() {
    const { model, width, height } = this;
    if (model.back) this.box([0, 0, width, height], { fill: model.back });
    if (model.border) this.box([0.5, 0.5, width - 0.5, height - 0.5], { stroke: model.border.color, width: model.border.width });
    this.assignColors();
    this.drawTitle();
    this.drawLegend();
    const round = model.groups.filter((group) => group.kind === "pie");
    const radar = model.groups.filter((group) => group.kind === "radar");
    if (round.length) this.pie(round[0]);
    else if (radar.length) this.radar(radar);
    else if (model.groups.length) this.plot();
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${n(width)}" height="${n(height)}" viewBox="0 0 ${n(width)} ${n(height)}" font-family="${escape(model.font ? `'${model.font.replace(/['\\]/g, "")}', ` : "")}Calibri, 'Malgun Gothic', sans-serif">${this.out.join("")}</svg>`;
  }

  assignColors() {
    const palette = this.model.palette ?? PALETTE;
    let index = 0;
    for (const group of this.model.groups) {
      for (const series of group.series) {
        const own = palette[(series.index ?? index) % palette.length];
        series.color ??= series.line?.color ?? own;
        series.symbol = series.marker === true ? MARKERS[(series.index ?? index) % MARKERS.length] : series.marker?.symbol;
        series.pointColor = (at) => series.points?.get(at)?.color ?? (group.vary && !series.ownColor ? palette[at % palette.length] : series.color);
        index += 1;
      }
    }
  }

  drawTitle() {
    const { title } = this.model;
    if (!title?.text) return;
    const size = (title.size ?? 14) * PT;
    const lines = wrap(title.text, this.width * 0.9, size, 4);
    const x = title.at ? title.at[0] * this.width : this.width / 2;
    let y = (title.at ? title.at[1] * this.height : this.free[1]) + size;
    for (const line of lines) {
      this.text(line, x, y, { size, color: title.color, bold: title.bold, anchor: title.at ? "start" : "middle" });
      y += size * 1.25;
    }
    if (!title.over) this.free[1] = Math.max(this.free[1], y - size * 0.6);
  }

  legendEntries() {
    const { groups } = this.model;
    const [first] = groups;
    if (!first) return [];
    if (first.kind === "pie" || (first.vary && groups.length === 1 && first.series.length === 1 && first.kind !== "scatter" && first.kind !== "line")) {
      const [series] = first.series;
      if (!series) return [];
      return series.values.slice(0, 200).map((_, at) => ({ name: series.categories?.[at] ?? String(at + 1), color: series.pointColor(at), id: at }));
    }
    const entries = groups.flatMap((group) => group.series.map((series) => ({
      name: series.name ?? "", color: series.color, series, id: series.index,
      line: ["line", "scatter", "radar"].includes(group.kind) && !group.filled, bubble: group.kind === "bubble",
    })));
    // Trends come after all series, also in the numbers of the entries.
    const trends = groups.flatMap((group) => (allowsTrends(group) ? group.series : []).flatMap((series) => (series.trends ?? []).map((trend) => [series, trend])));
    return [...entries, ...trends.map(([series, trend], at) => ({
      name: trend.name ?? `${TRENDS[trend.type] ?? "Trend"} (${series.name ?? ""})`, color: series.color, id: entries.length + at, line: true,
      series: { line: { color: series.color, width: 1.5, dash: [1, 2], ...trend.line } },
    }))];
  }

  drawLegend() {
    const { legend } = this.model;
    if (!legend) return;
    const size = (legend.size ?? this.model.size ?? 10) * PT;
    const entries = this.legendEntries().filter((entry) => !legend.deleted?.has(entry.id));
    if (!entries.length) return;
    const row = size * 1.5;
    const key = (entry) => (entry.line ? size * 2.2 : size * 0.8);
    const [left, top, right, bottom] = this.free;
    const side = legend.side ?? "r";
    const place = (entry, x, y) => {
      const middle = y + row / 2;
      const wide = key(entry);
      if (entry.line) {
        if (entry.series.line !== null) this.path(`M${n(x)} ${n(middle)}h${n(wide)}`, { stroke: entry.series.line?.color ?? entry.color, width: Math.min(4, entry.series.line?.width ?? 2.5), dash: entry.series.line?.dash });
        this.mark(entry.series, x + wide / 2, middle);
      } else this.box([x, middle - size * 0.4, x + wide, middle + size * 0.4], { fill: entry.color, ...this.outline(entry.series) });
      this.text(entry.text, x + wide + size * 0.4, middle + size * 0.35, { size, anchor: "start", color: legend.color });
    };
    if ((side === "t" || side === "b") && !(legend.box && legend.box[2] < 0.35)) {
      const lines = [[]];
      let used = 0;
      for (const entry of entries) {
        entry.text = wrap(entry.name, (right - left) * 0.8, size, 1)[0];
        entry.wide = key(entry) + widthOf(entry.text, size) + size * 1.4;
        if (used && used + entry.wide > right - left) {
          lines.push([]);
          used = 0;
        }
        lines.at(-1).push(entry);
        used += entry.wide;
      }
      const shown = lines.slice(0, Math.max(1, Math.floor((bottom - top) * 0.4 / row)));
      let y = legend.at ? legend.at[1] * this.height : side === "t" ? top : bottom - shown.length * row;
      for (const line of shown) {
        let x = (left + right - line.reduce((sum, entry) => sum + entry.wide, 0)) / 2;
        for (const entry of line) {
          place(entry, x, y);
          x += entry.wide;
        }
        y += row;
      }
      if (!legend.over) {
        if (side === "t") this.free[1] = Math.max(top, y + 4);
        else this.free[3] = bottom - shown.length * row - 4;
      }
      return;
    }
    const most = legend.box ? legend.box[2] * this.width : (right - left) * 0.4;
    for (const entry of entries) {
      entry.lines = wrap(entry.name, most - key(entry) - size, size, 3);
      entry.wide = key(entry) + Math.max(...entry.lines.map((line) => widthOf(line, size))) + size;
    }
    const wide = Math.min(most, Math.max(...entries.map((entry) => entry.wide)));
    const tall = entries.map((entry) => row + (entry.lines.length - 1) * size * 1.15);
    const total = tall.reduce((sum, value) => sum + value, 0);
    const x = legend.at ? legend.at[0] * this.width : side === "l" ? left : right - wide;
    let y = legend.at ? legend.at[1] * this.height : side === "tr" ? top : Math.max(top, (top + bottom - total) / 2);
    entries.forEach((entry, index) => {
      if (y + row > this.height) return;
      entry.text = entry.lines[0];
      place(entry, x, y);
      entry.lines.slice(1).forEach((line, at) => this.text(line, x + key(entry) + size * 0.4, y + row / 2 + size * 0.35 + (at + 1) * size * 1.15, { size, anchor: "start", color: legend.color }));
      y += tall[index];
    });
    if (!legend.over) {
      if (side === "l") this.free[0] = left + wide + 8;
      else this.free[2] = Math.min(right, x - 8);
    }
  }

  outline(series, at) {
    const border = series?.points?.get(at)?.border ?? series?.border;
    return border ? { stroke: border.color, width: border.width } : {};
  }

  mark(series, x, y, color) {
    const { symbol } = series;
    if (!symbol || symbol === "none") return;
    const r = ((series.marker?.size ?? 6) * PT) / 2;
    const fill = color ?? series.marker?.color ?? series.line?.color ?? series.color;
    const at = `${n(x)} ${n(y)}`;
    const shapes = {
      circle: `M${n(x - r)} ${n(y)}a${n(r)} ${n(r)} 0 1 0 ${n(r * 2)} 0a${n(r)} ${n(r)} 0 1 0 ${n(-r * 2)} 0Z`,
      square: `M${n(x - r)} ${n(y - r)}h${n(r * 2)}v${n(r * 2)}h${n(-r * 2)}Z`,
      diamond: `M${n(x)} ${n(y - r)}l${n(r)} ${n(r)}l${n(-r)} ${n(r)}l${n(-r)} ${n(-r)}Z`,
      triangle: `M${n(x)} ${n(y - r)}l${n(r)} ${n(r * 2)}h${n(-r * 2)}Z`,
    };
    const strokes = {
      x: `M${n(x - r)} ${n(y - r)}l${n(r * 2)} ${n(r * 2)}m0 ${n(-r * 2)}l${n(-r * 2)} ${n(r * 2)}`,
      plus: `M${n(x - r)} ${n(y)}h${n(r * 2)}M${n(x)} ${n(y - r)}v${n(r * 2)}`,
      dash: `M${n(x - r)} ${n(y)}h${n(r * 2)}`, dot: `M${at}h${n(r)}`,
      star: `M${n(x - r)} ${n(y - r)}l${n(r * 2)} ${n(r * 2)}m0 ${n(-r * 2)}l${n(-r * 2)} ${n(r * 2)}M${n(x)} ${n(y - r)}v${n(r * 2)}`,
    };
    if (strokes[symbol]) this.path(strokes[symbol], { stroke: fill, width: 1.5 });
    else this.path(shapes[symbol] ?? shapes.circle, { fill, ...(series.marker?.border ? { stroke: series.marker.border } : {}) });
  }

  /** What a label next to a point says, or nothing. */
  labelOf(series, at, share) {
    const labels = series.points?.get(at)?.labels ?? series.labels;
    if (!labels || labels.hidden) return null;
    if (labels.text) return { ...labels };
    const value = series.values[at];
    const parts = [];
    if (labels.series) parts.push(series.name);
    if (labels.category) parts.push(series.categories?.[at] ?? (series.xs ? formatValue(series.xs[at]) : String(at + 1)));
    if (labels.value && value !== null) parts.push(formatValue(value, labels.format && !(labels.percent && /%/.test(labels.format)) ? labels.format : series.format));
    if (labels.percent && share !== undefined) parts.push(formatValue(share, labels.format && /%/.test(labels.format) ? labels.format : "0%"));
    const text = parts.filter((part) => part !== undefined && part !== "").join(labels.separator ?? (parts.length > 1 && share !== undefined ? "\n" : ", "));
    return text ? { ...labels, text } : null;
  }

  label(label, x, y, options = {}) {
    const size = (label.size ?? this.model.size ?? 10) * PT;
    const lines = label.text.split("\n").slice(0, 5);
    lines.forEach((line, index) => this.text(line, x, y + size * 0.35 + (index - (lines.length - 1) / 2) * size * 1.2, { size, bold: label.bold, ...options, color: label.color ?? options.color ?? this.color }));
  }

  // Pies and rings

  pie(group) {
    const [left, top, right, bottom] = this.area();
    const [cx, cy] = [(left + right) / 2, (top + bottom) / 2];
    const rings = group.hole === undefined ? group.series.slice(0, 1) : group.series;
    const outside = rings.some((series) => series.labels && !series.labels.hidden && (!/ctr|inEnd|bestFit/.test(series.labels.at ?? "bestFit") || (series.labels.category && series.values.length > 5)));
    const apart = Math.min(100, Math.max(0, ...rings.flatMap((series) => [series.explode ?? 0, ...[...(series.points?.values() ?? [])].map((point) => point.explode ?? 0)])));
    const radius = Math.max(4, (Math.min(right - left, bottom - top) / 2) * (outside ? 0.8 : 0.94) / (1 + apart / 100));
    const inner = group.hole === undefined ? 0 : radius * group.hole;
    rings.forEach((series, ring) => {
      const values = series.values.map((value) => Math.abs(value ?? 0));
      const total = values.reduce((sum, value) => sum + value, 0);
      if (!total) return;
      const [r0, r1] = [inner + ((radius - inner) * ring) / rings.length, inner + ((radius - inner) * (ring + 1)) / rings.length];
      let angle = ((group.turn ?? 0) - 90) * (Math.PI / 180);
      const labels = [];
      values.forEach((value, at) => {
        if (!value) return;
        const sweep = (value / total) * 2 * Math.PI * (group.reverse ? -1 : 1);
        const middle = angle + sweep / 2;
        const push = ((series.points?.get(at)?.explode ?? series.explode ?? 0) / 100) * radius;
        const [x, y] = [cx + Math.cos(middle) * push, cy + Math.sin(middle) * push];
        const spot = (r, a) => `${n(x + r * Math.cos(a))} ${n(y + r * Math.sin(a))}`;
        const side = sweep > 0 ? 1 : 0;
        // A whole turn has to be drawn in two halves.
        const arc = (r, from, to, way) => (Math.abs(to - from) > 6.28
          ? `A${n(r)} ${n(r)} 0 0 ${way} ${spot(r, (from + to) / 2)}A${n(r)} ${n(r)} 0 0 ${way} ${spot(r, to)}` : `A${n(r)} ${n(r)} 0 ${Math.abs(to - from) > Math.PI ? 1 : 0} ${way} ${spot(r, to)}`);
        const end = angle + sweep;
        const d = r0 ? `M${spot(r1, angle)}${arc(r1, angle, end, side)}L${spot(r0, end)}${arc(r0, end, angle, 1 - side)}Z` : `M${spot(0, 0)}L${spot(r1, angle)}${arc(r1, angle, end, side)}Z`;
        this.path(d, { fill: series.pointColor(at), ...this.outline(series, at) });
        const label = this.labelOf(series, at, value / total);
        if (label) labels.push([label, middle, x, y, Math.abs(sweep)]);
        angle = end;
      });
      const beside = [];
      for (const [label, middle, x, y, sweep] of labels) {
        const size = (label.size ?? this.model.size ?? 10) * PT;
        const lines = label.text.split("\n");
        const wide = Math.max(...lines.map((line) => widthOf(line, size)));
        // Labels go beside slices that are too narrow for them.
        const fits = sweep > 2 || (2 * r1 * 0.65 * Math.sin(sweep / 2) > Math.min(wide, size * 1.2 * lines.length) * 1.1 && wide < r1 * 0.9);
        const inside = r0 || /ctr|inEnd/.test(label.at ?? "") || ((label.at ?? "bestFit") === "bestFit" && fits);
        if (inside) {
          const r = r0 ? (r0 + r1) / 2 : label.at === "inEnd" ? r1 - size * 1.2 : r1 * 0.65;
          this.label(label, x + r * Math.cos(middle), y + r * Math.sin(middle));
        } else beside.push({ label, x: x + (r1 + size) * Math.cos(middle), y: y + (r1 + size) * Math.sin(middle), right: Math.cos(middle) >= 0, tall: size * 1.2 * lines.length });
      }
      for (const right of [true, false]) {
        let floor = -Infinity;
        for (const entry of beside.filter((other) => other.right === right).sort((one, two) => one.y - two.y)) {
          entry.y = Math.max(entry.y, floor + entry.tall / 2);
          floor = entry.y + entry.tall / 2;
          this.label(entry.label, entry.x, entry.y, { anchor: right ? "start" : "end" });
        }
      }
    });
  }

  area() {
    const { at } = this.model.plot ?? {};
    if (!at) return this.free;
    return [at[0] * this.width, at[1] * this.height, (at[0] + at[2]) * this.width, (at[1] + at[3]) * this.height];
  }

  // Nets

  radar(groups) {
    const { model } = this;
    const [left, top, right, bottom] = this.area();
    const series = groups.flatMap((group) => group.series);
    const count = Math.max(3, ...series.map((entry) => entry.values.length));
    const names = series.find((entry) => entry.categories?.length)?.categories ?? [];
    const [cx, cy] = [(left + right) / 2, (top + bottom) / 2];
    const radius = Math.max(10, Math.min(right - left, bottom - top) / 2 - this.size * 1.8);
    const scale = scaleFor(series.flatMap((entry) => entry.values), model.y, radius);
    const spot = (at, part) => {
      const angle = (at / count) * 2 * Math.PI - Math.PI / 2;
      return [cx + Math.cos(angle) * radius * part, cy + Math.sin(angle) * radius * part];
    };
    const ring = (parts) => `M${parts.map((part, at) => spot(at, part).map(n).join(" ")).join("L")}Z`;
    for (const tick of scale.ticks) this.path(ring(Array(count).fill(scale.at(tick))), { stroke: model.y?.grid?.color ?? "#d9d9d9" });
    for (let at = 0; at < count; at += 1) {
      this.path(`M${n(cx)} ${n(cy)}L${spot(at, 1).map(n).join(" ")}`, { stroke: "#d9d9d9" });
      const [x, y] = spot(at, 1 + (this.size * 0.9) / radius);
      this.text(names[at], x, y + this.size * 0.35, { anchor: x > cx + 2 ? "start" : x < cx - 2 ? "end" : "middle" });
    }
    for (const group of groups) {
      for (const entry of group.series) {
        const parts = Array.from({ length: count }, (_, at) => Math.max(0, scale.at(entry.values[at] ?? scale.min)));
        this.path(ring(parts), group.filled ? { fill: entry.color, extra: ' fill-opacity="0.8"' } : { stroke: entry.line?.color ?? entry.color, width: entry.line?.width ?? 2.5, dash: entry.line?.dash });
        parts.forEach((part, at) => { if (Number.isFinite(entry.values[at])) this.mark(entry, ...spot(at, part)); });
      }
    }
    if (!model.y?.hidden) for (const tick of scale.ticks) this.text(formatValue(tick, model.y?.format), cx - 4, cy - radius * scale.at(tick) + this.size * 0.35, { anchor: "end" });
  }

  // Charts with axes

  plot() {
    const { model } = this;
    const { groups } = model;
    const free = groups.every((group) => group.kind === "scatter" || group.kind === "bubble");
    const flat = groups.some((group) => group.horizontal);
    const all = groups.flatMap((group) => group.series);
    const count = Math.max(1, ...all.map((series) => Math.max(series.values.length, free ? 0 : series.categories?.length ?? 0)));
    this.stack(groups, count);
    const useSecond = groups.some((group) => group.second);
    const [x, y, y2] = [model.x ?? {}, model.y ?? {}, model.y2 ?? {}];
    const between = groups.some((group) => group.kind === "bar") || (y.between ?? !groups.every((group) => group.kind === "area"));
    const valuesOf = (second) => groups.filter((group) => Boolean(group.second) === second).flatMap((group) => group.series.flatMap((series) => [...series.tops, ...(group.stacked || group.kind === "bar" || group.kind === "area" ? series.bases : []), ...this.rangesOf(group, series, "y").flat()]));

    // The scales depend on the room and the room on the labels, so sizes are estimated once.
    const [left, top, right, bottom] = this.free;
    const [across, down] = [right - left, bottom - top];
    const along = flat ? across : down;
    const isPercent = (second) => groups.some((group) => group.percent && Boolean(group.second) === second);
    const scale = scaleFor(valuesOf(false).length ? valuesOf(false) : valuesOf(true), y, along * 0.8, { percent: isPercent(false) });
    const scale2 = useSecond ? scaleFor(valuesOf(true), y2, along * 0.8, { percent: isPercent(true) }) : null;
    const xScale = free ? scaleFor(all.flatMap((series) => this.reachOf(series)), x, across * 0.6) : null;
    const formatOf = (axis, second) => (axis.format && axis.format !== "General" ? axis.format : isPercent(second) ? "0%" : axis.format ?? "General");
    const say = (axis, value, second = false) => formatValue(value / (axis.divide ?? 1), formatOf(axis, second));
    const sizeOf = (axis) => (axis.size ?? model.size ?? 10) * PT;
    const names = all.find((series) => series.categories?.length)?.categories ?? [];
    const category = Array.from({ length: count }, (_, at) => names[at] ?? (names.length ? "" : String(at + 1)));

    const ticksWide = (axis, ticks, second) => (axis.hidden || axis.noLabels ? 0 : Math.max(0, ...ticks.map((tick) => widthOf(say(axis, tick, second), sizeOf(axis)))) + 8);
    const titleRoom = (axis) => (axis.title?.text ? (axis.title.size ?? model.size ?? 10) * PT * 1.5 : 0);
    const edge = [left, top, right, bottom];
    const catSize = sizeOf(x);
    let turned = 0;
    let lines = null;
    if (flat) {
      const wide = x.hidden || x.noLabels ? 0 : Math.min(across * 0.4, Math.max(...category.map((name) => widthOf(name, catSize))) + 8);
      this.catRoom = wide;
      edge[0] += wide + titleRoom(x);
      edge[3] -= (y.hidden || y.noLabels ? 4 : sizeOf(y) * 1.5) + titleRoom(y);
      edge[1] += useSecond ? sizeOf(y2) * 1.5 + titleRoom(y2) : 4;
      edge[2] -= 12;
    } else {
      edge[0] += ticksWide(y, scale.ticks, false) + titleRoom(y);
      if (scale2) edge[2] -= ticksWide(y2, scale2.ticks, true) + titleRoom(y2);
      edge[1] += this.size * 0.5;
      const band = (edge[2] - edge[0]) / (free ? xScale.ticks.length : count);
      let tall = catSize * 1.5;
      if (!free) {
        lines = category.map((name) => wrap(name, band * 0.95, catSize, 3));
        const fits = lines.every((group) => group.every((line) => widthOf(line, catSize) <= band * 1.05));
        if (fits) tall = catSize * (0.4 + 1.2 * Math.max(...lines.map((group) => group.length)));
        else {
          // Names that do not fit side by side are turned.
          lines = null;
          turned = catSize * 1.2 > band ? 90 : 45;
          tall = Math.min(down * 0.35, Math.max(...category.map((name) => widthOf(name, catSize))) * (turned === 90 ? 1 : 0.72) + catSize);
        }
      }
      this.catRoom = tall;
      edge[3] -= (x.hidden || x.noLabels ? 4 : tall) + titleRoom(x);
    }
    const area = model.plot?.at && model.plot.inner ? this.area() : edge;
    if (!(area[2] - area[0] > 10 && area[3] - area[1] > 10)) return;
    if (model.plotBack) this.box(area, { fill: model.plotBack });

    const [wide, high] = [area[2] - area[0], area[3] - area[1]];
    const flip = (axis, part) => (axis.reverse ? 1 - part : part);
    const clamp = (part) => Math.max(0, Math.min(1, part));
    const onX = (part) => area[0] + wide * part;
    const onY = (part) => area[3] - high * part;
    const valueAt = (value, second) => {
      const part = flip(second ? y2 : y, (second ? scale2 : scale).at(value));
      return flat ? onX(part) : onY(part);
    };
    /** Place along the category axis, in categories from the start. */
    const alongAt = (position) => {
      const part = flip(x, between ? position / count : (position - 0.5) / Math.max(1, count - 1));
      return flat ? onY(part) : onX(part);
    };
    const spot = (group, series, at) => {
      const value = series.tops[at];
      if (!Number.isFinite(value)) return null;
      if (free && series.xs && !Number.isFinite(series.xs[at])) return null;
      if (free) return [onX(flip(x, xScale.at(series.xs?.[at] ?? at + 1))), valueAt(value, group.second)];
      return flat ? [valueAt(value, group.second), alongAt(at + 0.5)] : [alongAt(at + 0.5), valueAt(value, group.second)];
    };

    // Lines behind the data
    const grid = (axis, ticks, place, upright) => {
      if (!axis.grid) return;
      const d = ticks.map((tick) => (upright ? `M${n(place(tick))} ${n(area[1])}V${n(area[3])}` : `M${n(area[0])} ${n(place(tick))}H${n(area[2])}`)).join("");
      this.path(d, { stroke: axis.grid.color ?? "#d9d9d9", width: axis.grid.width ?? 1, dash: axis.grid.dash });
    };
    grid(y, scale.ticks, (tick) => valueAt(tick, false), flat);
    if (free) grid(x, xScale.ticks, (tick) => onX(flip(x, xScale.at(tick))), true);
    else grid(x, Array.from({ length: count + 1 }, (_, at) => at), (at) => alongAt(between ? at : Math.min(count, at + 0.5)), !flat);

    const labels = [];
    const start = this.out.length;
    const order = { area: 0, bar: 1, stock: 2, line: 3, scatter: 4, bubble: 4 };
    for (const group of [...groups].sort((a, b) => (order[a.kind] ?? 3) - (order[b.kind] ?? 3))) {
      const zero = (second) => valueAt(Math.max((second ? scale2 : scale).min, Math.min((second ? scale2 : scale).max, 0)), second);
      if (group.kind === "bar") this.bars(group, groups, { count, flat, alongAt, valueAt, zero, labels });
      else if (group.kind === "area") this.areas(group, { count, spot, valueAt, alongAt, zero, labels });
      else if (group.kind === "bubble") this.bubbles(group, { spot, labels, wide, high });
      else this.lines(group, { spot, labels, valueAt, alongAt, count });
    }
    const toX = (value) => (free ? onX(flip(x, xScale.at(value))) : alongAt(value - 0.5));
    for (const group of groups) {
      for (const series of group.series) {
        this.errorBars(group, series, { spot, flat, toX, valueAt });
        if (allowsTrends(group)) for (const trend of series.trends ?? []) this.trend(series, trend, { free, flat, toX, toY: (value) => valueAt(value, group.second), area, labels });
      }
    }
    // Values beyond a fixed limit stop at the edge of the plot.
    const inside = this.out.splice(start);
    const [l, t, r, b] = area.map((value, index) => value + (index < 2 ? -6 : 6));
    this.out.push(`<clipPath id="plot"><path d="M${n(l)} ${n(t)}H${n(r)}V${n(b)}H${n(l)}Z"/></clipPath><g clip-path="url(#plot)">${inside.join("")}</g>`);

    // Axes
    const look = (axis) => ({ stroke: axis.line === null ? undefined : axis.line?.color ?? "#868686", width: axis.line?.width ?? 1 });
    const zeroPart = clamp(scale.at(x.cross ?? Math.max(scale.min, Math.min(scale.max, 0))));
    const base = flat ? onX(flip(y, zeroPart)) : onY(flip(y, zeroPart));
    if (!x.hidden) {
      this.path(flat ? `M${n(base)} ${n(area[1])}V${n(area[3])}` : `M${n(area[0])} ${n(base)}H${n(area[2])}`, look(x));
      this.categoryLabels({ free, flat, x, xScale, category, lines, turned, base, area, alongAt, count, size: catSize, onX, flip, low: x.low, say, reversed: y.reverse });
    }
    this.valueLabels(y, scale, { flat, area, place: (tick) => valueAt(tick, false), say: (tick) => say(y, tick), far: Boolean(x.reverse) !== Boolean(y.far), look: look(y), size: sizeOf(y) });
    if (scale2) this.valueLabels(y2, scale2, { flat, area, place: (tick) => valueAt(tick, true), say: (tick) => say(y2, tick, true), far: true, look: look(y2), size: sizeOf(y2) });
    this.axisTitle(flat ? y : x, (area[0] + area[2]) / 2, Math.min(bottom, this.height - 4) - 2, 0);
    this.axisTitle(flat ? x : y, left + (((flat ? x : y).title?.size ?? model.size ?? 10) * PT) * 0.8, (area[1] + area[3]) / 2, -90);
    if (scale2) this.axisTitle(y2, flat ? (area[0] + area[2]) / 2 : right - 2, flat ? top + this.size : (area[1] + area[3]) / 2, flat ? 0 : -90);
    for (const [label, px, py, options] of labels.slice(0, 2000)) this.label(label, px, py, options);
  }

  /** From where to where the error bars of a series go. Piles have theirs at the top. */
  rangesOf(group, series, axis) {
    const own = (series.errors ?? []).filter((error) => error.axis === axis);
    if (!own.length || !["bar", "line", "scatter", "bubble", "area"].includes(group.kind) || group.percent) return [];
    const values = axis === "x" ? xsOf(series, true) : series.values;
    return own.flatMap((error) => values.slice(0, MAX_POINTS).map((value, at) => {
      const range = errorRange(values, at, error);
      const lift = axis === "y" && Number.isFinite(value) ? (series.tops[at] ?? value) - value : 0;
      return range ? range.map((end) => end + lift) : [];
    }));
  }

  errorBars(group, series, { spot, flat, toX, valueAt }) {
    for (const axis of ["x", "y"]) {
      const own = (series.errors ?? []).filter((error) => error.axis === axis);
      const ranges = this.rangesOf(group, series, axis);
      const each = ranges.length / (own.length || 1);
      own.forEach((error, index) => {
        const d = [];
        ranges.slice(index * each, (index + 1) * each).forEach((range, at) => {
          const point = range.length ? spot(group, series, at) : null;
          if (!point) return;
          const [a, b] = range.map((value) => (axis === "x" ? toX(value) : valueAt(value, group.second)));
          const across = axis === "x" || flat;
          const middle = (axis === "y" && series.middles?.[at]) || point[across ? 1 : 0];
          const cap = error.cap === false ? [] : [a, b].filter((_, end) => (end ? error.plus !== false : error.minus !== false));
          d.push(across ? `M${n(a)} ${n(middle)}H${n(b)}` : `M${n(middle)} ${n(a)}V${n(b)}`);
          for (const end of cap) d.push(across ? `M${n(end)} ${n(middle - 4)}v8` : `M${n(middle - 4)} ${n(end)}h8`);
        });
        if (error.line !== null) this.path(d.join(""), { stroke: error.line?.color ?? "#404040", width: error.line?.width ?? 1, dash: error.line?.dash });
      });
    }
  }

  /** The numbers the axis along the points has to show. */
  reachOf(series) {
    const xs = xsOf(series, true);
    const numbers = known(xs);
    const ends = (series.trends ?? []).flatMap(({ forward = 0, backward = 0 }) => (numbers.length ? [Math.max(...numbers) + forward, Math.min(...numbers) - backward] : []));
    return [...xs, ...ends, ...this.rangesOf({ kind: "scatter" }, { ...series, tops: series.values }, "x").flat()];
  }

  trend(series, trend, { free, flat, toX, toY, area, labels }) {
    const xs = xsOf(series, free);
    const points = series.values.map((value, at) => [xs[at], value]).filter((point) => point.every(Number.isFinite)).slice(0, MAX_POINTS);
    if (free) points.sort(([a], [b]) => a - b);
    const found = trendOf(points, trend);
    if (!found) return;
    let path = found.path;
    if (!path) {
      const [from, to] = [points[0][0] - (trend.backward ?? 0), points.at(-1)[0] + (trend.forward ?? 0)];
      path = Array.from({ length: 61 }, (_, step) => from + ((to - from) * step) / 60).map((x) => [x, found.at(x)]);
    }
    const drawn = path.filter((point) => point.every(Number.isFinite)).map(([x, y]) => (flat ? [toY(y), toX(x)] : [toX(x), toY(y)])).filter((point) => point.every((value) => Math.abs(value) < 1e6));
    if (drawn.length < 2) return;
    if (trend.line !== null) this.path(`M${drawn.map((point) => point.map(n).join(" ")).join("L")}`, { stroke: trend.line?.color ?? series.color, width: trend.line?.width ?? 1.5, dash: trend.line ? trend.line.dash : [1, 2], extra: ' stroke-linejoin="round"' });
    const text = [trend.equation && found.text, trend.square && found.closeness !== undefined && `R² = ${formatValue(found.closeness, "0.0000")}`].filter(Boolean).join("\n");
    if (!text) return;
    const [x, y] = drawn.at(-1);
    labels.push([{ text }, Math.min(x, area[2]) - 4, Math.max(area[1] + this.size * 1.3, Math.min(y, area[3]) - this.size * 1.6), { anchor: "end" }]);
  }

  axisTitle(axis, x, y, turn) {
    if (!axis.title?.text) return;
    this.text(axis.title.text.replace(/\n/g, " "), x, y, { size: (axis.title.size ?? this.model.size ?? 10) * PT, color: axis.title.color, bold: axis.title.bold, turn });
  }

  valueLabels(axis, scale, { flat, area, place, say, far, look, size }) {
    if (axis.hidden) return;
    const line = flat ? (far ? area[1] : area[3]) : far ? area[2] : area[0];
    this.path(flat ? `M${n(area[0])} ${n(line)}H${n(area[2])}` : `M${n(line)} ${n(area[1])}V${n(area[3])}`, look);
    if (axis.noLabels) return;
    let last = -Infinity;
    for (const tick of scale.ticks) {
      const at = place(tick);
      const text = say(tick);
      if (flat) {
        // Labels that would run into each other are left out.
        if (Math.abs(at - last) < widthOf(text, size) + 4) continue;
        this.text(text, at, far ? line - 5 : line + size * 1.15, { size, color: axis.color });
      } else {
        if (Math.abs(at - last) < size) continue;
        this.text(text, far ? line + 5 : line - 5, at + size * 0.35, { size, color: axis.color, anchor: far ? "start" : "end" });
      }
      last = at;
    }
  }

  categoryLabels({ free, flat, x, xScale, category, lines, turned, base, area, alongAt, count, size, onX, flip, low, say, reversed }) {
    if (x.noLabels) return;
    const { color } = x;
    if (free) {
      let last = -Infinity;
      for (const tick of xScale.ticks) {
        const at = onX(flip(x, xScale.at(tick)));
        const text = say(x, tick);
        if (Math.abs(at - last) < widthOf(text, size) + 4) continue;
        this.text(text, at, (low || base > area[3] - 1 ? area[3] : base) + size * 1.15, { size, color });
        last = at;
      }
      return;
    }
    if (flat) {
      const line = low === "high" ? area[2] : low ? area[0] : base;
      const every = Math.max(1, Math.ceil((size * count) / (area[3] - area[1])));
      category.forEach((name, at) => {
        if (at % every) return;
        const text = wrap(name, Math.max(20, this.catRoom - 6), size, 1)[0];
        this.text(text, reversed || low === "high" ? line + 5 : line - 5, alongAt(at + 0.5) + size * 0.35, { size, color, anchor: reversed || low === "high" ? "start" : "end" });
      });
      return;
    }
    const line = low === "high" ? area[1] - size * 1.6 : low ? area[3] : base;
    if (lines) {
      lines.forEach((group, at) => group.forEach((text, index) => this.text(text, alongAt(at + 0.5), line + size * (1.15 + index * 1.2), { size, color })));
      return;
    }
    const every = x.skip ?? Math.max(1, Math.ceil((size * 1.15 * count) / (area[2] - area[0]) / (turned === 90 ? 1 : 0.75)));
    category.forEach((name, at) => {
      if (at % every) return;
      const text = wrap(name, this.catRoom * (turned === 90 ? 1 : 1.35), size, 1)[0];
      this.text(text, alongAt(at + 0.5) + size * (turned === 90 ? 0.35 : 0.2), line + size * 0.7, { size, color, anchor: "end", turn: -turned });
    });
  }

  /** Works out where each value starts and ends once groups are stacked. */
  stack(groups, count) {
    for (const group of groups) {
      const [up, down] = [Array(count).fill(0), Array(count).fill(0)];
      const totals = Array.from({ length: count }, (_, at) => group.series.reduce((sum, series) => sum + Math.abs(series.values[at] ?? 0), 0));
      for (const series of group.series) {
        series.bases = [];
        series.tops = [];
        for (let at = 0; at < count; at += 1) {
          let value = series.values[at];
          const missing = !Number.isFinite(value);
          if (!group.stacked && !group.percent) {
            series.bases.push(0);
            series.tops.push(missing ? null : value);
            continue;
          }
          value = missing ? 0 : value;
          if (group.percent) value = totals[at] ? value / totals[at] : 0;
          const pile = value < 0 && group.kind === "bar" ? down : up;
          series.bases.push(pile[at]);
          pile[at] += value;
          series.tops.push(missing && group.kind === "line" ? null : pile[at]);
        }
      }
    }
  }

  bars(group, groups, { count, flat, alongAt, valueAt, zero, labels }) {
    const sides = groups.filter((other) => other.kind === "bar" && Boolean(other.second) === Boolean(group.second));
    const all = sides.flatMap((other) => (other.stacked || other.percent ? [other] : other.series));
    const piled = group.stacked || group.percent;
    const overlap = piled ? 0 : Math.max(-1, Math.min(1, (group.overlap ?? 0) / 100));
    const slots = all.length;
    const unit = 1 / (slots - (slots - 1) * overlap + (group.gap ?? 150) / 100);
    const margin = (1 - unit * (slots - (slots - 1) * overlap)) / 2;
    group.series.forEach((series) => {
      const slot = all.indexOf(piled ? group : series);
      for (let at = 0; at < count; at += 1) {
        const value = series.tops[at];
        if (!Number.isFinite(value)) continue;
        const from = at + margin + slot * unit * (1 - overlap);
        const [a, b] = [alongAt(from), alongAt(from + unit)];
        (series.middles ??= [])[at] = (a + b) / 2;
        const [low, high] = [series.bases[at] ? valueAt(series.bases[at], group.second) : zero(group.second), valueAt(value, group.second)];
        const box = flat ? [Math.min(low, high), Math.min(a, b), Math.max(low, high), Math.max(a, b)] : [Math.min(a, b), Math.min(low, high), Math.max(a, b), Math.max(low, high)];
        if ((flat ? box[2] - box[0] : box[3] - box[1]) > 0) this.box(box, { fill: series.pointColor(at), ...this.outline(series, at) });
        const label = this.labelOf(series, at);
        if (!label) continue;
        const size = (label.size ?? this.model.size ?? 10) * PT;
        const place = label.at ?? (piled ? "ctr" : "outEnd");
        const [cx, cy] = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
        const way = (series.values[at] < 0 ? -1 : 1) * (flat ? Math.sign(high - low) || 1 : Math.sign(low - high) || 1) < 0 ? -1 : 1;
        const sign = series.values[at] < 0 ? -1 : way;
        const reach = { outEnd: size * 0.7, inEnd: -size * 0.8 }[place];
        if (flat) {
          if (place === "ctr") labels.push([label, cx, cy]);
          else if (place === "inBase") labels.push([label, low + 4 * sign, cy, { anchor: sign > 0 ? "start" : "end" }]);
          else labels.push([label, high + (place === "outEnd" ? 4 : -4) * sign, cy, { anchor: (place === "outEnd") === (sign > 0) ? "start" : "end" }]);
        } else labels.push([label, cx, place === "ctr" ? cy : place === "inBase" ? low - size * 0.8 * sign : high - (reach ?? size * 0.7) * sign]);
      }
    });
  }

  areas(group, { count, spot, valueAt, alongAt, zero, labels }) {
    // Later series are in front, so piles are drawn from the top down.
    for (const series of group.stacked || group.percent ? [...group.series].reverse() : group.series) {
      const tops = [];
      const bases = [];
      for (let at = 0; at < count; at += 1) {
        const point = spot(group, { ...series, tops: series.tops.map((value) => value ?? 0) }, at);
        if (!point) continue;
        tops.push(point.map(n).join(" "));
        bases.unshift(`${n(alongAt(at + 0.5))} ${n(series.bases[at] ? valueAt(series.bases[at], group.second) : zero(group.second))}`);
        const label = this.labelOf(series, at);
        if (label) labels.push([label, point[0], (point[1] + Number(bases[0].split(" ")[1])) / 2]);
      }
      if (tops.length) this.path(`M${[...tops, ...bases].join("L")}Z`, { fill: series.color, ...this.outline(series) });
    }
  }

  lines(group, { spot, labels, valueAt, alongAt, count }) {
    if (group.kind === "stock") this.stock(group, { valueAt, alongAt, count });
    for (const series of group.series) {
      const points = [];
      const total = Math.min(series.tops.length, MAX_POINTS);
      for (let at = 0; at < total; at += 1) points.push(spot(group, series, at));
      const runs = [[]];
      for (const point of points) {
        if (point) runs.at(-1).push(point);
        else if (!group.span && runs.at(-1).length) runs.push([]);
      }
      if (series.line !== null) {
        const look = { stroke: series.line?.color ?? series.color, width: series.line?.width ?? 2.5, dash: series.line?.dash, extra: ' stroke-linejoin="round" stroke-linecap="round"' };
        for (const run of runs) if (run.length > 1) this.path(series.smooth ? smooth(run) : `M${run.map((point) => point.map(n).join(" ")).join("L")}`, look);
      }
      points.forEach((point, at) => {
        if (!point) return;
        this.mark(series, ...point, series.points?.get(at)?.color);
        const label = this.labelOf(series, at);
        if (!label) return;
        const size = (label.size ?? this.model.size ?? 10) * PT;
        const [dx, dy, anchor] = { t: [0, -size, "middle"], b: [0, size, "middle"], l: [-size * 0.6, 0, "end"], ctr: [0, 0, "middle"] }[label.at] ?? [size * 0.6, 0, "start"];
        labels.push([label, point[0] + dx, point[1] + dy, { anchor }]);
      });
    }
  }

  /** Lines from the highest to the lowest value, and boxes from the first to the last. */
  stock(group, { valueAt, alongAt, count }) {
    const [first, last] = [group.series[0], group.series.at(-1)];
    for (let at = 0; at < count; at += 1) {
      const values = known(group.series.map((series) => series.values[at]));
      if (!values.length) continue;
      const x = alongAt(at + 0.5);
      if (group.high !== false) this.path(`M${n(x)} ${n(valueAt(Math.max(...values), group.second))}V${n(valueAt(Math.min(...values), group.second))}`, { stroke: "#595959" });
      const [open, close] = [first?.values[at], last?.values[at]];
      if (!group.boxes || !Number.isFinite(open) || !Number.isFinite(close)) continue;
      const half = Math.abs(alongAt(1) - alongAt(0)) / (2 + (group.boxes.gap ?? 150) / 50);
      const [a, b] = [valueAt(open, group.second), valueAt(close, group.second)];
      this.box([x - half, Math.min(a, b), x + half, Math.max(a, b) + 0.5], { fill: (close >= open ? group.boxes.up : group.boxes.down) ?? (close >= open ? "#ffffff" : "#404040"), stroke: "#404040" });
    }
  }

  bubbles(group, { spot, labels, wide, high }) {
    const most = Math.max(1e-9, ...group.series.flatMap((series) => known(series.sizes ?? []).map(Math.abs)));
    const largest = (Math.min(wide, high) / 8) * ((group.scale ?? 100) / 100);
    for (const series of group.series) {
      for (let at = 0; at < Math.min(series.tops.length, MAX_POINTS); at += 1) {
        const point = spot(group, series, at);
        const size = Math.abs(series.sizes?.[at] ?? most);
        if (!point || !size) continue;
        const r = largest * Math.sqrt(size / most);
        this.path(`M${n(point[0] - r)} ${n(point[1])}a${n(r)} ${n(r)} 0 1 0 ${n(r * 2)} 0a${n(r)} ${n(r)} 0 1 0 ${n(-r * 2)} 0Z`, { fill: series.pointColor(at), extra: ' fill-opacity="0.85"', ...this.outline(series, at) });
        const label = this.labelOf(series, at);
        if (label) labels.push([label, ...point]);
      }
    }
  }
}

/** A curve through all points. */
function smooth(points) {
  let d = `M${points[0].map(n).join(" ")}`;
  for (let at = 0; at + 1 < points.length; at += 1) {
    const [before, from, to, after] = [points[at - 1] ?? points[at], points[at], points[at + 1], points[at + 2] ?? points[at + 1]];
    d += `C${n(from[0] + (to[0] - before[0]) / 6)} ${n(from[1] + (to[1] - before[1]) / 6)} ${n(to[0] - (after[0] - from[0]) / 6)} ${n(to[1] - (after[1] - from[1]) / 6)} ${to.map(n).join(" ")}`;
  }
  return d;
}

export function chartToSvg(model, width, height) {
  return new Chart(model, Math.max(40, width), Math.max(40, height)).draw();
}
