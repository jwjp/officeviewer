// Reads the charts of OpenDocument files into the model chart.js draws.
// Each chart is a small document of its own, with its numbers in a table.

const PALETTE = ["#004586", "#ff420e", "#ffd320", "#579d1c", "#7e0021", "#83caff", "#314004", "#aecf00", "#4b1f6f", "#ff950e", "#c5000b", "#0084d1"];
const UNITS = { in: 96, cm: 96 / 2.54, mm: 96 / 25.4, pt: 96 / 72, pc: 16, px: 1 };
const SYMBOLS = { square: "square", diamond: "diamond", "arrow-down": "triangle", "arrow-up": "triangle", circle: "circle", star: "star", x: "x", plus: "plus", "horizontal-bar": "dash", asterisk: "star" };
const MAX_CELLS = 100_000;

const kids = (node, name) => [...(node?.children ?? [])].filter((child) => child.nodeName === name);
const kid = (node, name) => kids(node, name)[0];
const px = (length) => {
  const [, value, unit] = /^\s*(-?[\d.]+)\s*([a-z]+)\s*$/.exec(length ?? "") ?? [];
  return unit in UNITS ? Number(value) * UNITS[unit] : undefined;
};
const number = (text) => {
  const value = Number.parseFloat(text);
  return Number.isFinite(value) ? value : undefined;
};
const column = (letters) => [...letters].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0) - 1;

/** A data style as the kind of format code spreadsheets show. */
function formatCode(style) {
  if (!style) return undefined;
  const long = (node) => node.getAttribute("number:style") === "long";
  const parts = [...style.children].map((node) => {
    const digits = () => {
      const whole = "0".repeat(Math.max(1, number(node.getAttribute("number:min-integer-digits")) ?? 1));
      const places = number(node.getAttribute("number:decimal-places"));
      const least = number(node.getAttribute("number:min-decimal-places")) ?? places;
      if (places === undefined) return "General";
      return `${node.getAttribute("number:grouping") === "true" ? "#,##" : ""}${whole}${places ? `.${"0".repeat(Math.min(least, places))}${"#".repeat(Math.max(0, places - least))}` : ""}`;
    };
    switch (node.localName) {
      case "number": return digits();
      case "scientific-number": return `${digits().replace("General", "0")}E+00`;
      case "text": case "currency-symbol": return `"${node.textContent.replace(/"/g, "")}"`;
      case "day": return long(node) ? "dd" : "d";
      case "month": return node.getAttribute("number:textual") === "true" ? (long(node) ? "mmmm" : "mmm") : long(node) ? "mm" : "m";
      case "year": return long(node) ? "yyyy" : "yy";
      case "day-of-week": return long(node) ? "dddd" : "ddd";
      case "hours": return long(node) ? "hh" : "h";
      case "minutes": return long(node) ? "mm" : "m";
      case "seconds": return long(node) ? "ss" : "s";
      case "am-pm": return "AM/PM";
      default: return "";
    }
  }).join("");
  return style.localName === "percentage-style" ? parts.replace(/"%"/, "%") : parts;
}

class OdfChart {
  constructor(root) {
    this.root = root;
    this.styles = new Map();
    this.formats = new Map();
    for (const style of root.querySelectorAll("*|automatic-styles > *, *|styles > *")) {
      const name = style.getAttribute("style:name");
      if (style.nodeName === "style:style") this.styles.set(name, style);
      else if (style.nodeName.startsWith("number:")) this.formats.set(name, style);
    }
  }

  /** Every property of an element's style in one object, named without prefixes. */
  look(node) {
    const style = this.styles.get(node?.getAttribute("chart:style-name"));
    const look = {};
    for (const group of style?.children ?? []) for (const { localName, value } of group.attributes) look[localName] = value;
    look.format = formatCode(this.formats.get(style?.getAttribute("style:data-style-name")));
    look.percent = formatCode(this.formats.get(style?.getAttribute("style:percentage-data-style-name")));
    return look;
  }

  fill(look, usual) {
    if (look.fill === "none") return null;
    return look["fill-color"] ?? usual;
  }

  line(look, usual = "#000000") {
    if (look.stroke === "none") return null;
    return { color: look["stroke-color"] ?? usual, width: px(look["stroke-width"]) || 1, dash: look.stroke === "dash" ? [4, 3] : undefined };
  }

  type(look) {
    const size = /^([\d.]+)pt$/.exec(look["font-size"] ?? "")?.[1];
    return { ...(size && { size: Number(size) }), ...(look.color && { color: look.color }), ...(look["font-weight"] && { bold: look["font-weight"] === "bold" }) };
  }

  words(node) { return kids(node, "text:p").map((paragraph) => paragraph.textContent).join("\n").trim(); }

  // The table

  readTable(chart) {
    const table = kid(chart, "table:table") ?? this.root.getElementsByTagName("table:table")[0];
    this.cells = [];
    let count = 0;
    for (const row of table?.getElementsByTagName("table:table-row") ?? []) {
      const line = [];
      for (const cell of row.children) {
        const repeat = Math.min(1000, number(cell.getAttribute("table:number-columns-repeated")) ?? 1);
        const value = number(cell.getAttribute("office:value"));
        const date = Date.parse(`${cell.getAttribute("office:date-value")?.slice(0, 10)}T00:00:00Z`);
        const entry = { text: this.words(cell), value: value ?? (Number.isFinite(date) ? date / 86400000 + 25569 : undefined) };
        for (let index = 0; index < repeat && count < MAX_CELLS; index += 1, count += 1) line.push(entry);
      }
      this.cells.push(line);
    }
    this.name = table?.getAttribute("table:name");
  }

  /** Cells of an address such as `local-table.$B$2:.$B$5`; null when it is in another table. */
  range(address) {
    if (!address) return null;
    const cells = [];
    for (const part of address.match(/(?:'[^']*'|[^\s'])+/g) ?? []) {
      const [, sheet, from, first, to = from, last = first] = /^\$?(.*?)\.?\$?([A-Z]{1,3})\$?(\d+)(?::.*?\$?([A-Z]{1,3})\$?(\d+))?$/.exec(part) ?? [];
      if (!from || sheet.replace(/'/g, "") !== this.name) return null;
      for (let row = first - 1; row < Math.min(last, this.cells.length); row += 1) {
        for (let index = column(from); index <= Math.min(column(to), 1000); index += 1) cells.push(this.cells[row]?.[index] ?? { text: "" });
      }
    }
    return cells;
  }

  // Parts of the chart

  axis(node) {
    if (!node) return { hidden: true };
    const look = this.look(node);
    const title = kid(node, "chart:title");
    const grid = kids(node, "chart:grid").find((entry) => entry.getAttribute("chart:class") !== "minor");
    const places = look["axis-label-position"];
    return {
      title: title && { text: this.words(title), size: 9, color: "#000000", ...this.type(this.look(title)) }, noLabels: look["display-label"] === "false", hidden: look.visible === "false",
      min: number(look.minimum), max: number(look.maximum), step: number(look["interval-major"]), log: look.logarithmic === "true" ? 10 : undefined, reverse: look["reverse-direction"] === "true",
      grid: grid && (this.line(this.look(grid), "#b3b3b3") ?? undefined), line: this.line(look, "#b3b3b3"), low: places === "outside-start" ? true : places === "outside-end" ? "high" : undefined,
      format: look["link-data-style-to-source"] === "true" ? undefined : look.format, far: look["axis-position"] === "end", ...this.type(look),
    };
  }

  labels(look, format) {
    const kind = look["data-label-number"];
    const labels = { value: /value/.test(kind ?? ""), percent: /percentage/.test(kind ?? ""), category: look["data-label-text"] === "true", series: look["data-label-series"] === "true" };
    if (!Object.values(labels).some(Boolean)) return undefined;
    const at = { center: "ctr", inside: "inEnd", "near-origin": "inBase", outside: "outEnd", top: "t", bottom: "b", left: "l", right: "r" }[look["label-position"]];
    return { ...labels, at, format: labels.percent && !labels.value ? look.percent : look.format ?? format, ...this.type(look), color: look.color ?? "#000000" };
  }

  series(node, index, kind, base) {
    const look = { ...base, ...this.look(node) };
    const own = this.look(node);
    const isLine = ["line", "scatter", "radar"].includes(kind);
    const name = this.range(node.getAttribute("chart:label-cell-address"))?.map((cell) => cell.text).join(" ");
    const values = this.range(node.getAttribute("chart:values-cell-range-address")) ?? this.cells.slice(1).map((row) => row[index + 1] ?? {});
    const color = isLine ? own["stroke-color"] ?? own["fill-color"] : this.fill(own, undefined);
    const usual = PALETTE[index % PALETTE.length];
    const series = {
      index, name: name || this.cells[0]?.[index + 1]?.text || `Series ${index + 1}`, values: values.map((cell) => cell.value ?? null),
      color: color === null ? "none" : color ?? usual, ownColor: !(kind === "pie"), labels: this.labels(look, own.format), points: new Map(), explode: number(own["pie-offset"]),
      smooth: /spline/.test(look.interpolation ?? ""), format: own.format,
    };
    if (isLine) {
      const line = this.line(own, series.color);
      series.line = line && base.lines !== "false" ? { ...line, width: Math.max(line.width, 1.5) } : null;
      const symbol = look["symbol-type"];
      series.marker = !symbol || symbol === "none" ? null : symbol === "named-symbol" ? { symbol: SYMBOLS[look["symbol-name"]] ?? "square", size: ((px(look["symbol-width"]) ?? 9) * 72) / 96, color: own["fill-color"] } : true;
    } else {
      const edge = own.stroke && own.stroke !== "none" ? this.line(own) : null;
      if (edge) series.border = edge;
    }
    series.trends = kids(node, "chart:regression-curve").map((curve) => {
      const trend = this.look(curve);
      const equation = kid(curve, "chart:equation");
      const type = { linear: "linear", logarithmic: "log", exponential: "exp", power: "power", polynomial: "poly", "moving-average": "movingAvg" }[trend["regression-type"]];
      return type && {
        type, order: number(trend["regression-max-degree"]), period: number(trend["regression-period"]), forward: number(trend["regression-extrapolate-forward"]), backward: number(trend["regression-extrapolate-backward"]),
        intercept: trend["regression-force-intercept"] === "true" ? number(trend["regression-intercept-value"]) ?? 0 : undefined, name: trend["regression-curve-name"] || undefined,
        line: this.line(trend, series.color), equation: equation?.getAttribute("chart:display-equation") === "true", square: equation?.getAttribute("chart:display-r-square") === "true",
      };
    }).filter(Boolean);
    series.errors = kids(node, "chart:error-indicator").map((bars) => {
      const error = this.look(bars);
      const kind = { variance: "variance", "standard-deviation": "deviation", "standard-error": "standard", percentage: "percent", "error-margin": "margin", constant: "constant", "cell-range": "custom" }[error["error-category"]];
      const list = (address) => this.range(address)?.map((cell) => cell.value ?? 0) ?? [];
      // Fixed amounts can differ on both sides.
      const amounts = { margin: ["error-margin", "error-margin"], constant: ["error-upper-limit", "error-lower-limit"] }[kind]?.map((name) => [number(error[name]) ?? 0]);
      return kind && {
        axis: bars.getAttribute("chart:dimension") === "x" ? "x" : "y", kind: amounts ? "custom" : kind, value: kind === "percent" ? number(error["error-percentage"]) : 1,
        plus: error["error-upper-indicator"] === "true", minus: error["error-lower-indicator"] === "true",
        more: amounts?.[0] ?? list(error["error-upper-range"]), less: amounts?.[1] ?? list(error["error-lower-range"]), line: this.line(error),
      };
    }).filter((bars) => bars && (bars.plus || bars.minus));
    let at = 0;
    for (const point of kids(node, "chart:data-point")) {
      const repeat = Math.min(MAX_CELLS, number(point.getAttribute("chart:repeated")) ?? 1);
      const style = point.getAttribute("chart:style-name");
      if (style && repeat < 1000) {
        const mine = this.look(point);
        const fill = this.fill(mine, undefined);
        const label = kid(point, "chart:data-label");
        const labels = this.labels({ ...look, ...mine }, own.format);
        const text = label && this.words(label);
        for (let step = 0; step < repeat; step += 1) {
          series.points.set(at + step, {
            color: fill === null ? "none" : isLine ? mine["stroke-color"] ?? fill : fill, border: !isLine && mine.stroke && mine.stroke !== "none" ? this.line(mine) : undefined,
            explode: number(mine["pie-offset"]), labels: labels ? { ...labels, ...(text && { text }) } : undefined,
          });
        }
      }
      at += repeat;
    }
    return series;
  }

  read() {
    const chart = this.root.getElementsByTagName("chart:chart")[0];
    const plot = kid(chart, "chart:plot-area");
    if (!plot) return null;
    this.readTable(chart);
    const KINDS = { "chart:bar": "bar", "chart:line": "line", "chart:area": "area", "chart:circle": "pie", "chart:ring": "pie", "chart:scatter": "scatter", "chart:bubble": "bubble", "chart:radar": "radar", "chart:filled-radar": "radar", "chart:stock": "stock", "chart:surface": "line" };
    const main = chart.getAttribute("chart:class");
    const base = this.look(plot);
    const axes = kids(plot, "chart:axis");
    const axisOf = (dimension, name) => axes.find((node) => node.getAttribute("chart:dimension") === dimension && (!name || node.getAttribute("chart:name")?.startsWith(name)));
    const categories = axes.map((node) => kid(node, "chart:categories")).find(Boolean);
    const names = (this.range(categories?.getAttribute("table:cell-range-address")) ?? this.cells.slice(1).map((row) => row[0] ?? { text: "" })).map((cell) => cell.text);

    const groups = [];
    let domain = null;
    kids(plot, "chart:series").forEach((node, index) => {
      const type = node.getAttribute("chart:class") ?? main;
      // Bars that come with a stock chart show how much was traded.
      const kind = KINDS[type] ?? "bar";
      const second = node.getAttribute("chart:attached-axis") === "secondary-y";
      let group = groups.find((entry) => entry.type === type && entry.second === second);
      if (!group) {
        const gaps = this.look(axisOf("y", second ? "secondary" : "primary"));
        group = {
          type, kind, second, series: [], horizontal: base.vertical === "true" && kind === "bar", stacked: base.stacked === "true", percent: base.percentage === "true",
          gap: number(gaps["gap-width"]) ?? 100, overlap: number(gaps.overlap), vary: kind === "pie", filled: type === "chart:filled-radar", span: base["treat-empty-cells"] === "ignore",
          hole: type === "chart:ring" ? 0.5 : undefined, turn: 90 - (number(base["angle-offset"]) ?? 90), reverse: kind === "pie" && this.look(axisOf("x"))["reverse-direction"] === "true",
          boxes: base["japanese-candle-stick"] === "true" ? {} : undefined,
        };
        groups.push(group);
      }
      const series = this.series(node, index, kind, base);
      if (kind === "stock") series.line = null;
      const domains = kids(node, "chart:domain").map((entry) => this.range(entry.getAttribute("table:cell-range-address"))?.map((cell) => cell.value ?? null));
      if (kind === "bubble") {
        series.sizes = series.values;
        series.values = domains[0] ?? [];
        domain = domains[1] ?? domain;
        series.xs = domain ?? undefined;
      } else if (kind === "scatter") {
        domain = domains[0] ?? domain;
        series.xs = domain?.some(Number.isFinite) ? domain : undefined;
      } else series.categories = names;
      group.series.push(series);
    });
    // Rings are kept from the outside in.
    for (const group of groups) if (group.hole) group.series.reverse();

    const [width, height] = ["svg:width", "svg:height"].map((name) => px(chart.getAttribute(name)));
    const region = kid(plot, "chartooo:coordinate-region");
    const box = ["svg:x", "svg:y", "svg:width", "svg:height"].map((name) => px((region ?? plot).getAttribute(name)));
    const look = this.look(chart);
    const [title, subtitle, legend] = ["chart:title", "chart:subtitle", "chart:legend"].map((name) => kid(chart, name));
    const heading = [title, subtitle].filter(Boolean).map((node) => this.words(node)).filter(Boolean).join("\n");
    const legendLook = this.look(legend);
    return {
      color: "#000000", ...this.type(look), groups, palette: PALETTE, x: this.axis(axisOf("x")), y: this.axis(axisOf("y", "primary") ?? axisOf("y")), y2: this.axis(axisOf("y", "secondary")),
      title: heading ? { text: heading, size: 13, color: "#000000", ...this.type(this.look(title)) } : undefined,
      back: this.fill(look, "#ffffff"), border: look.stroke && look.stroke !== "none" ? this.line(look, "#b3b3b3") : undefined, plotBack: this.wall(plot),
      plot: width && height && box.every((value) => value !== undefined) ? { at: [box[0] / width, box[1] / height, box[2] / width, box[3] / height], inner: Boolean(region) } : undefined,
      legend: legend && { side: { start: "l", end: "r", top: "t", bottom: "b" }[legend.getAttribute("chart:legend-position")] ?? "r", ...this.type(legendLook) },
    };
  }

  wall(plot) {
    const wall = kid(plot, "chart:wall");
    if (!wall) return undefined;
    const look = this.look(wall);
    return look.fill && look.fill !== "none" ? look["fill-color"] : undefined;
  }
}

export const readOdfChart = (root) => new OdfChart(root).read();
