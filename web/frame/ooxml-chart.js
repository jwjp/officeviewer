// Reads the charts of Word documents into the model chart.js draws.

const kid = (node, name) => [...(node?.children ?? [])].find((child) => child.localName === name);
const kids = (node, name) => [...(node?.children ?? [])].filter((child) => child.localName === name);
const at = (node, ...names) => names.reduce((from, name) => kid(from, name), node);
const val = (node, ...names) => at(node, ...names)?.getAttribute("val") ?? undefined;
const num = (node, ...names) => {
  const value = Number.parseFloat(val(node, ...names));
  return Number.isFinite(value) ? value : undefined;
};
/** Flags without a value are on. */
const flag = (node, name) => {
  const found = kid(node, name);
  return found ? !/^(0|false)$/.test(found.getAttribute("val") ?? "1") : undefined;
};

const NAMES = { black: "000000", white: "ffffff", red: "ff0000", green: "008000", blue: "0000ff", yellow: "ffff00", gray: "808080", orange: "ffa500" };
const DASHES = { dash: [4, 3], sysDash: [3, 1], dot: [1, 3], sysDot: [1, 1], dashDot: [4, 3, 1, 3], sysDashDot: [3, 1, 1, 1], lgDash: [8, 3], lgDashDot: [8, 3, 1, 3], lgDashDotDot: [8, 3, 1, 3, 1, 3], sysDashDotDot: [3, 1, 1, 1, 1, 1] };
const EMU = 9525;

/** Scheme colours of the document's theme by name. */
export function themeColors(theme) {
  const colors = new Map();
  for (const entry of at(theme?.documentElement, "themeElements", "clrScheme")?.children ?? []) {
    const color = entry.firstElementChild;
    colors.set(entry.localName, color?.getAttribute("lastClr") ?? color?.getAttribute("val"));
  }
  for (const [name, source] of [["tx1", "dk1"], ["bg1", "lt1"], ["tx2", "dk2"], ["bg2", "lt2"]]) colors.set(name, colors.get(source));
  return colors;
}

function toHsl([r, g, b]) {
  const [most, least] = [Math.max(r, g, b), Math.min(r, g, b)];
  const [light, range] = [(most + least) / 2, most - least];
  if (!range) return [0, 0, light];
  const hue = most === r ? ((g - b) / range + 6) % 6 : most === g ? (b - r) / range + 2 : (r - g) / range + 4;
  return [hue, range / (1 - Math.abs(2 * light - 1)), light];
}
function fromHsl([hue, full, light]) {
  const chroma = (1 - Math.abs(2 * light - 1)) * full;
  const second = chroma * (1 - Math.abs((hue % 2) - 1));
  const [r, g, b] = [[chroma, second, 0], [second, chroma, 0], [0, chroma, second], [0, second, chroma], [second, 0, chroma], [chroma, 0, second]][Math.floor(hue) % 6];
  return [r, g, b].map((part) => part + light - chroma / 2);
}

class ChartReader {
  constructor(theme, root) {
    this.theme = theme;
    this.root = root;
  }

  color(holder) {
    const node = holder && [...holder.children].find((child) => /Clr$/.test(child.localName));
    if (!node) return undefined;
    const value = node.getAttribute("val");
    const hex = { srgbClr: value, sysClr: node.getAttribute("lastClr"), prstClr: NAMES[value], schemeClr: this.theme.get(value) }[node.localName];
    if (!/^[0-9a-f]{6}$/i.test(hex ?? "")) return node.localName === "schemeClr" && /^(tx|dk)/.test(value) ? "#000000" : "#808080";
    let parts = [0, 2, 4].map((from) => Number.parseInt(hex.slice(from, from + 2), 16) / 255);
    let alpha = 1;
    for (const change of node.children) {
      const amount = Number(change.getAttribute("val")) / 100000;
      const kind = change.localName;
      if (kind === "alpha") alpha = amount;
      else if (kind === "tint") parts = parts.map((part) => part * amount + 1 - amount);
      else if (kind === "shade") parts = parts.map((part) => part * amount);
      else if (/^(lum|sat)(Mod|Off)$/.test(kind)) {
        const hsl = toHsl(parts);
        const index = kind.startsWith("lum") ? 2 : 1;
        hsl[index] = Math.max(0, Math.min(1, kind.endsWith("Mod") ? hsl[index] * amount : hsl[index] + amount));
        parts = fromHsl(hsl);
      }
    }
    const channels = parts.map((part) => Math.round(Math.max(0, Math.min(1, part)) * 255));
    return alpha < 1 ? `rgba(${channels.join(",")},${alpha})` : `#${channels.map((part) => part.toString(16).padStart(2, "0")).join("")}`;
  }

  /** null means no fill, undefined that the file does not say. */
  fill(shape) {
    if (!shape) return undefined;
    if (kid(shape, "noFill")) return null;
    const solid = kid(shape, "solidFill");
    if (solid) return this.color(solid);
    const stops = kids(at(shape, "gradFill", "gsLst"), "gs");
    if (stops.length) return this.color(stops[Math.floor((stops.length - 1) / 2)]);
    return this.color(at(shape, "pattFill", "fgClr"));
  }

  line(shape) {
    const line = kid(shape, "ln");
    if (!line) return undefined;
    if (kid(line, "noFill")) return null;
    const color = this.fill(line);
    const width = Number(line.getAttribute("w")) / EMU || undefined;
    return color || width ? { color, width, dash: DASHES[val(line, "prstDash")] } : undefined;
  }

  /** Size in points, colour and weight from the text settings of an element. */
  type(node) {
    const text = kid(node, "txPr") ?? at(node, "tx", "rich");
    const paragraph = kid(text, "p");
    const props = [at(paragraph, "pPr", "defRPr"), at(paragraph, "r", "rPr")].filter(Boolean);
    const look = {};
    for (const prop of props) {
      if (prop.getAttribute("sz")) look.size = Number(prop.getAttribute("sz")) / 100;
      if (prop.getAttribute("b")) look.bold = prop.getAttribute("b") === "1";
      look.color = this.fill(prop) ?? look.color;
      const face = kid(prop, "latin")?.getAttribute("typeface");
      if (face && !face.startsWith("+")) look.font = face;
    }
    return look;
  }

  words(node) {
    const rich = at(node, "tx", "rich");
    if (rich) return kids(rich, "p").map((paragraph) => [...paragraph.children].map((run) => (run.localName === "br" ? "\n" : kid(run, "t")?.textContent ?? "")).join("")).join("\n").trim();
    return this.strings(kid(node, "tx"))[0];
  }

  place(node) {
    const layout = at(node, "layout", "manualLayout");
    const [x, y, w, h] = ["x", "y", "w", "h"].map((name) => num(layout, name));
    return { layout, x, y, w, h, edge: val(layout, "xMode") === "edge" };
  }

  title(node, usual, fallback) {
    if (!node) return undefined;
    const { x, y, edge } = this.place(node);
    return { text: this.words(node) || fallback, bold: true, ...usual, ...this.type(node), at: edge && x !== undefined && y !== undefined ? [x, y] : undefined, over: flag(node, "overlay") };
  }

  // Data

  cache(node) {
    const holder = kid(node, "numRef") ?? kid(node, "strRef") ?? kid(node, "multiLvlStrRef") ?? node;
    return kid(holder, "numCache") ?? kid(holder, "strCache") ?? kid(holder, "multiLvlStrCache") ?? kid(holder, "numLit") ?? kid(holder, "strLit");
  }

  entries(cache) {
    const list = [];
    for (const point of kids(cache, "pt")) {
      const index = Number(point.getAttribute("idx"));
      if (index >= 0 && index < 50000) list[index] = kid(point, "v")?.textContent ?? "";
    }
    list.length = Math.max(list.length, Math.min(num(cache, "ptCount") ?? 0, 50000));
    return list;
  }

  numbers(node) { return Array.from(this.entries(this.cache(node)), (text) => (text === undefined || text === "" || Number.isNaN(Number(text)) ? null : Number(text))); }

  strings(node, format) {
    const cache = this.cache(node);
    if (!cache) {
      const plain = kid(node, "v")?.textContent;
      return plain ? [plain] : [];
    }
    if (cache.localName === "multiLvlStrCache") return Array.from(this.entries(kid(cache, "lvl")), (text) => text ?? "");
    const code = kid(cache, "formatCode")?.textContent;
    const isNumber = cache.localName.startsWith("num");
    return Array.from(this.entries(cache), (text) => (text === undefined ? "" : isNumber && Number.isFinite(Number(text)) ? format(Number(text), code) : text));
  }

  // Series

  labels(node, above = {}) {
    if (!node) return undefined;
    if (flag(node, "delete")) return { hidden: true };
    const shows = { value: "showVal", percent: "showPercent", category: "showCatName", series: "showSerName" };
    const labels = { ...above };
    for (const [name, element] of Object.entries(shows)) labels[name] = flag(node, element) ?? above[name] ?? false;
    const format = kid(node, "numFmt");
    if (format && !/^(1|true)$/.test(format.getAttribute("sourceLinked") ?? "")) labels.format = format.getAttribute("formatCode");
    labels.at = val(node, "dLblPos") ?? above.at;
    labels.separator = kid(node, "separator")?.textContent ?? above.separator;
    const text = at(node, "tx", "rich") && !node.querySelector("fld") ? this.words(node) : undefined;
    return { ...labels, ...this.type(node), text };
  }

  series(node, kind, group, style, format) {
    const index = num(node, "idx") ?? 0;
    const shape = kid(node, "spPr");
    const line = this.line(shape);
    const fill = this.fill(shape);
    const isLine = ["line", "scatter", "radar"].includes(kind) && !group.filled;
    const series = {
      index, name: this.strings(kid(node, "tx"))[0] ?? `Series ${index + 1}`, order: num(node, "order") ?? index,
      values: this.numbers(kid(node, kind === "scatter" || kind === "bubble" ? "yVal" : "val")),
      format: kid(this.cache(kid(node, "val") ?? kid(node, "yVal")), "formatCode")?.textContent,
      smooth: isLine && kind !== "radar" ? flag(node, "smooth") ?? group.smooth : false,
    };
    if (kind === "scatter" || kind === "bubble") {
      const cache = this.cache(kid(node, "xVal"));
      // Text in the place of numbers counts up from one.
      if (cache?.localName.startsWith("num")) series.xs = this.numbers(kid(node, "xVal"));
      if (kind === "bubble") series.sizes = this.numbers(kid(node, "bubbleSize"));
    } else series.categories = this.strings(kid(node, "cat"), format);
    const color = isLine ? line?.color : fill === null ? "none" : fill;
    if (color) Object.assign(series, { color, ownColor: true });
    if (isLine) {
      series.line = line === null || (kind === "scatter" && group.noLines && !line) ? null : line ?? {};
      if (kind === "stock") series.line = null;
    } else if (line) series.border = { color: line.color ?? "#404040", width: line.width ?? 1 };
    const marker = kid(node, "marker");
    if (isLine) {
      const symbol = val(marker, "symbol");
      const look = kid(marker, "spPr");
      if (symbol === "none" || (!marker && !group.markers)) series.marker = null;
      else series.marker = symbol && symbol !== "auto" ? { symbol, size: num(marker, "size"), color: this.fill(look) ?? undefined, border: this.line(look)?.color } : true;
    }
    series.points = new Map();
    for (const point of kids(node, "dPt")) {
      const look = kid(point, "spPr");
      const edge = this.line(look);
      const own = isLine ? this.fill(at(point, "marker", "spPr")) ?? edge?.color : this.fill(look);
      series.points.set(num(point, "idx"), { color: own === null ? "none" : own, border: edge ? { color: edge.color ?? "#404040", width: edge.width ?? 1 } : undefined, explode: num(point, "explosion") });
    }
    series.explode = num(node, "explosion");
    series.trends = kids(node, "trendline").map((trend) => ({
      type: val(trend, "trendlineType") ?? "linear", order: num(trend, "order"), period: num(trend, "period"), intercept: num(trend, "intercept"), forward: num(trend, "forward"), backward: num(trend, "backward"),
      name: kid(trend, "name")?.textContent || undefined, line: this.line(kid(trend, "spPr")), equation: flag(trend, "dispEq"), square: flag(trend, "dispRSqr"),
    }));
    series.errors = kids(node, "errBars").map((bars) => {
      const ends = val(bars, "errBarType") ?? "both";
      const list = (name) => this.numbers(kid(bars, name));
      return {
        // Only charts with two value axes say which one is meant.
        axis: val(bars, "errDir") ?? "y", kind: { cust: "custom", percentage: "percent", stdDev: "deviation", stdErr: "standard" }[val(bars, "errValType")] ?? "fixed", fromMean: true,
        value: num(bars, "val"), plus: ends !== "minus", minus: ends !== "plus", more: list("plus"), less: list("minus"), cap: !flag(bars, "noEndCap"), line: this.line(kid(bars, "spPr")),
      };
    });
    const labels = kid(node, "dLbls");
    series.labels = this.labels(labels, {}) ?? group.labels;
    for (const own of kids(labels, "dLbl")) {
      const point = num(own, "idx");
      series.points.set(point, { ...series.points.get(point), labels: this.labels(own, series.labels) });
    }
    return series;
  }

  group(node, style, format) {
    const kind = { barChart: "bar", bar3DChart: "bar", lineChart: "line", line3DChart: "line", areaChart: "area", area3DChart: "area", pieChart: "pie", pie3DChart: "pie", ofPieChart: "pie",
      doughnutChart: "pie", scatterChart: "scatter", bubbleChart: "bubble", radarChart: "radar", stockChart: "stock", surfaceChart: "line", surface3DChart: "line" }[node.localName];
    if (!kind) return null;
    const grouping = val(node, "grouping");
    const styleOf = val(node, "scatterStyle") ?? val(node, "radarStyle");
    const group = {
      kind, horizontal: val(node, "barDir") === "bar", stacked: grouping === "stacked", percent: grouping === "percentStacked",
      gap: num(node, "gapWidth"), overlap: num(node, "overlap"), vary: flag(node, "varyColors") ?? kind === "pie", turn: num(node, "firstSliceAng"),
      markers: flag(node, "marker") || styleOf === "lineMarker" || styleOf === "marker" || styleOf === "smoothMarker" || styleOf === "standard", filled: styleOf === "filled", scale: num(node, "bubbleScale"),
      ids: kids(node, "axId").map((id) => id.getAttribute("val")), labels: this.labels(kid(node, "dLbls"), {}),
    };
    if (node.localName === "doughnutChart") group.hole = (num(node, "holeSize") ?? 50) / 100;
    if (kind === "stock" || kid(node, "hiLowLines") || kid(node, "upDownBars")) {
      group.kind = "stock";
      group.high = Boolean(kid(node, "hiLowLines"));
      const boxes = kid(node, "upDownBars");
      if (boxes) group.boxes = { gap: num(boxes, "gapWidth"), up: this.fill(at(boxes, "upBars", "spPr")), down: this.fill(at(boxes, "downBars", "spPr")) };
    }
    const sort = (list) => list.sort((a, b) => a.order - b.order);
    group.series = sort(kids(node, "ser").map((series) => this.series(series, kind === "stock" ? "line" : kind, group, style, format)));
    if (kind === "stock") for (const series of group.series) if (!series.line?.color) series.line = null;
    // Several series would only be told apart by category otherwise.
    if (group.series.length > 1 && kind !== "pie") group.vary = false;
    return group;
  }

  axis(node) {
    if (!node) return undefined;
    const scaling = kid(node, "scaling");
    const shape = kid(node, "spPr");
    const grid = kid(node, "majorGridlines");
    const line = this.line(shape);
    const places = val(node, "tickLblPos");
    const divide = { hundreds: 1e2, thousands: 1e3, tenThousands: 1e4, hundredThousands: 1e5, millions: 1e6, tenMillions: 1e7, hundredMillions: 1e8, billions: 1e9, trillions: 1e12 }[val(node, "dispUnits", "builtInUnit")] ?? num(node, "dispUnits", "custUnit");
    return {
      title: this.title(kid(node, "title"), { size: 10 }, "Axis Title"), min: num(scaling, "min"), max: num(scaling, "max"), step: num(node, "majorUnit"),
      log: num(scaling, "logBase"), reverse: val(scaling, "orientation") === "maxMin", hidden: flag(node, "delete"), noLabels: places === "none", low: places === "low" ? true : places === "high" ? "high" : undefined,
      format: kid(node, "numFmt")?.getAttribute("formatCode"), grid: grid && this.line(kid(grid, "spPr")) !== null ? { ...this.line(kid(grid, "spPr")) } : undefined,
      line, between: val(node, "crossBetween") ? val(node, "crossBetween") === "between" : undefined, skip: num(node, "tickLblSkip"), divide,
      far: val(node, "crosses") === "max", side: val(node, "axPos"), ...this.type(node),
    };
  }

  read(format) {
    const chart = kid(this.root, "chart");
    const plot = kid(chart, "plotArea");
    if (!plot) return null;
    const groups = [...plot.children].map((node) => this.group(node, null, format)).filter(Boolean);
    const axes = new Map([...plot.children].filter((node) => /Ax$/.test(node.localName)).map((node) => [val(node, "axId"), node]));
    // The first pair of axes belongs to the first group.
    const upright = (group) => group.ids.map((id) => axes.get(id)).filter(Boolean);
    const isValue = (node) => node.localName === "valAx";
    const pairOf = (group) => {
      const own = upright(group);
      if (own.length < 2) return [own.find((node) => !isValue(node)), own.find(isValue)];
      if (own.every(isValue)) {
        const flat = own.find((node) => /^[bt]$/.test(val(node, "axPos")));
        return [flat ?? own[0], own.find((node) => node !== (flat ?? own[0]))];
      }
      return [own.find((node) => !isValue(node)), own.find(isValue)];
    };
    const pairs = groups.map(pairOf);
    const main = pairs.find(([, value]) => value && val(value, "crosses") !== "max") ?? pairs[0] ?? [];
    const other = pairs.find(([, value]) => value && value !== main[1]);
    groups.forEach((group, index) => { group.second = Boolean(other) && pairs[index][1] === other[1]; });

    const base = this.type(this.root);
    const back = this.fill(kid(this.root, "spPr"));
    const edge = this.line(kid(this.root, "spPr"));
    const legend = kid(chart, "legend");
    const place = this.place(legend);
    const where = this.place(plot);
    const only = groups.length === 1 && groups[0].series.length === 1 ? groups[0].series[0].name : undefined;
    const titled = kid(chart, "title") ?? (flag(chart, "autoTitleDeleted") === false && only && groups[0].kind === "pie" ? chart : undefined);
    const model = {
      ...base, color: base.color ?? "#000000", groups, x: this.axis(main[0]), y: this.axis(main[1]), y2: other && this.axis(other[1]),
      title: titled && this.title(titled, { size: base.size ? base.size * 1.2 : 18 }, only ?? "Chart Title"),
      back: back === undefined ? "#ffffff" : back, border: edge === null ? undefined : { color: edge?.color ?? "#868686", width: edge?.width ?? 1 },
      plotBack: this.fill(kid(plot, "spPr")) ?? undefined, palette: this.palette(),
      plot: where.w && where.h && where.x !== undefined ? { at: [where.x, where.y ?? 0, where.w, where.h], inner: val(where.layout, "layoutTarget") === "inner" } : undefined,
    };
    if (legend) {
      model.legend = {
        side: val(legend, "legendPos") ?? "r", ...this.type(legend), over: flag(legend, "overlay"),
        at: place.edge && place.x !== undefined ? [place.x, place.y ?? 0] : undefined, box: place.w ? [place.x, place.y, place.w, place.h] : undefined,
        deleted: new Set(kids(legend, "legendEntry").filter((entry) => flag(entry, "delete")).map((entry) => num(entry, "idx"))),
      };
    }
    return model;
  }

  palette() {
    const accents = [1, 2, 3, 4, 5, 6].map((index) => this.theme.get(`accent${index}`)).filter((hex) => /^[0-9a-f]{6}$/i.test(hex ?? ""));
    if (accents.length < 6) return undefined;
    // Further rounds get darker and then lighter.
    return [1, 0.6, 1.35].flatMap((light) => accents.map((hex) => `#${[0, 2, 4].map((from) => {
      const part = Number.parseInt(hex.slice(from, from + 2), 16);
      return Math.round(light > 1 ? part + (255 - part) * (light - 1) : part * light).toString(16).padStart(2, "0");
    }).join("")}`));
  }
}

export const readOoxmlChart = (root, theme, format) => new ChartReader(theme, root).read(format);
