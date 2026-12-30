// What the renderer of presentations cannot draw: words bent to a curve, upright
// words in tables, repeated pictures in shapes, and gradients, patterns and
// pictures behind the bars of a chart. pptx-prepare.js marks them, and they are
// drawn here on the finished slide.
import { Colors, at, kids, themeColors } from "./drawing-ml.js";
import { bendText, formPaths, pictureData } from "./word-art.js";

const MARK = /\ue0fe(\d+)\ue0ff/;

export const withoutMarks = (text) => text.replace(MARK, "");

/** The fill of letters as the renderer writes it: a gradient or picture cut out by the text. */
async function letterFill({ backgroundClip, backgroundImage }) {
  if (backgroundClip !== "text") return {};
  const url = /^url\("(blob:[^"]+)"\)/.exec(backgroundImage)?.[1];
  if (url) return { picture: await pictureData(url) };
  const angle = Number(/^linear-gradient\(([\d.]+)deg/.exec(backgroundImage)?.[1] ?? 180) % 180;
  const list = [...backgroundImage.matchAll(/(rgba?\([^)]*\)|color\([^)]*\)|#\w+) ([\d.]+)%/g)].map(([, color, offset]) => [Number(offset), color]);
  return list.length > 1 ? { stops: { across: angle > 45 && angle < 135, list } } : {};
}

export async function bendWords(slide, words) {
  if (!words.length) return;
  const walker = document.createTreeWalker(slide, NodeFilter.SHOW_TEXT);
  const marks = [];
  while (walker.nextNode()) if (MARK.test(walker.currentNode.data)) marks.push(walker.currentNode);
  for (const mark of marks) {
    const { name, settings, upright } = words[Number(MARK.exec(mark.data)[1])];
    if (upright) {
      mark.data = withoutMarks(mark.data);
      turnCell(mark.parentElement.closest("td"), upright);
      continue;
    }
    // The box around the paragraphs is the only one with an inner margin.
    let box = mark.parentElement;
    while (box !== slide && !(box.style.position === "absolute" && box.style.paddingLeft)) box = box.parentElement;
    mark.data = withoutMarks(mark.data);
    if (box === slide) continue;
    const { paddingLeft, paddingTop, paddingRight, paddingBottom } = getComputedStyle(box);
    const [left, top, right, bottom] = [paddingLeft, paddingTop, paddingRight, paddingBottom].map(Number.parseFloat);
    const [w, h] = [box.clientWidth - left - right, box.clientHeight - top - bottom];
    const paths = w > 0 && h > 0 && formPaths(name, w, h, settings);
    if (!paths) continue;
    const place = document.createElement("div");
    place.style.cssText = `position: absolute; left: ${box.offsetLeft + left}px; top: ${box.offsetTop + top}px; width: ${w}px; height: ${h}px; pointer-events: none`;
    const lines = [...box.children].map((line) => line.textContent.replace(/\s+/g, " ").trim()).filter(Boolean);
    const run = [...box.querySelectorAll("span")].find((span) => !span.childElementCount && span.textContent.trim()) ?? box;
    const look = getComputedStyle(run);
    const stroke = Number.parseFloat(look.webkitTextStrokeWidth) || undefined;
    const image = bendText(box, {
      w, h, paths, lines, run, stroke: stroke && look.webkitTextStrokeColor, strokeWidth: stroke, ...await letterFill(look),
    });
    if (!image) continue;
    place.append(image);
    box.before(place);
  }
}

/** Upright words fill the height that the rest of the row gives them. */
function turnCell(cell, upright) {
  if (!cell) return;
  const words = document.createElement("div");
  words.append(...cell.childNodes);
  const { paddingTop, paddingRight, paddingBottom, paddingLeft, verticalAlign } = cell.style;
  words.style.cssText = `position: absolute; inset: ${paddingTop} ${paddingRight} ${paddingBottom} ${paddingLeft}; display: flex; flex-direction: column; `
    + `justify-content: ${{ middle: "center", bottom: "flex-end" }[verticalAlign] ?? "flex-start"}; writing-mode: ${upright === "mongolianVert" ? "vertical-lr" : "vertical-rl"}`;
  if (upright === "vert270") words.style.rotate = "180deg";
  else if (/^wordArtVert/.test(upright)) words.style.textOrientation = "upright";
  for (const line of words.children) Object.assign(line.style, { width: "", minWidth: "", maxWidth: "", height: "100%" });
  cell.style.position = "relative";
  cell.append(words);
}

/** Pictures in shapes: repeated or see-through ones, and no colour of the style on top. */
export async function fillShapes(slide, fills) {
  for (const image of slide.querySelectorAll('svg > image[clip-path^="url(#shape-clip-"]')) {
    const outline = image.nextElementSibling;
    if (outline?.localName === "path") outline.setAttribute("fill", "none");
    const [x, w, h] = [Number(image.getAttribute("x")), ...["width", "height"].map((side) => Number(image.ownerSVGElement.getAttribute(side)))];
    const look = x < -500 * w && fills[Math.round(-x / w / 1000) - 1];
    if (!look) continue;
    const { seen, edges, across, down, corner } = look;
    if (seen < 1) image.setAttribute("opacity", seen);
    if (edges) {
      const [left, top, right, bottom] = edges;
      for (const [name, value] of [["x", w * left], ["y", h * top], ["width", w * (1 - left - right)], ["height", h * (1 - top - bottom)]]) image.setAttribute(name, value);
      continue;
    }
    const url = image.href.baseVal;
    const picture = new Image();
    picture.src = url;
    if (!await picture.decode().then(() => true, () => false)) continue;
    const [wide, high] = [picture.naturalWidth * across, picture.naturalHeight * down];
    if (!(wide >= 1 && high >= 1)) continue;
    const start = (room, size, near, far) => (far.test(corner) ? room - size : near.test(corner) ? 0 : (room - size) / 2);
    const make = (name, settings) => {
      const node = document.createElementNS("http://www.w3.org/2000/svg", name);
      for (const [key, value] of Object.entries(settings)) node.setAttribute(key, value);
      return node;
    };
    const id = `${/#([^)"']+)/.exec(image.getAttribute("clip-path"))[1]}-tile`;
    const pattern = make("pattern", { id, patternUnits: "userSpaceOnUse", x: start(w, wide, /l$/, /r$/) + look.x, y: start(h, high, /^t/, /^b/) + look.y, width: wide, height: high });
    pattern.append(make("image", { href: url, width: wide, height: high, preserveAspectRatio: "none" }));
    image.replaceWith(pattern, make("rect", { width: w, height: h, fill: `url(#${id})`, opacity: seen, "clip-path": image.getAttribute("clip-path") }));
  }
}

/** Paints the right background when the renderer has drawn a chart, found by the colour it was given. */
export function watchCharts({ plots, files }) {
  const charts = new Set();
  charts.add = (chart) => {
    stackUp(chart);
    if (plots.length) paintPlot(chart, plots, files).catch((error) => console.warn("The background of a chart could not be drawn", error));
    return Set.prototype.add.call(charts, chart);
  };
  return charts;
}

/** Bars that lie side by side start at the bottom, like the groups they are in. */
function stackUp(chart) {
  const { series = [], yAxis } = chart.getOption() ?? {};
  if (yAxis?.[0]?.type !== "category" || yAxis[0].inverse || series.length < 2 || series.some(({ type, stack }) => type !== "bar" || stack)) return;
  const turned = series.map((one, index) => {
    const color = one.itemStyle?.color ?? chart.getVisual({ seriesIndex: index }, "color");
    return { ...one, id: `officeview-${index}`, itemStyle: { ...one.itemStyle, color } };
  }).reverse();
  chart.setOption({ series: turned }, { replaceMerge: ["series"] });
}

async function paintPlot(chart, plots, files) {
  const { grid, graphic } = chart.getOption();
  const known = (color) => plots.find((plot) => plot.color === String(color).toLowerCase());
  const plot = known(grid?.[0]?.backgroundColor);
  const shape = graphic?.[0]?.elements?.find((element) => known(element.style?.fill));
  if (!plot && !shape) return;
  const show = (fill) => chart.setOption(plot ? { grid: { backgroundColor: fill } } : { graphic: [{ ...shape, style: { ...shape.style, fill } }] });
  show("transparent");
  const area = plot ? chart.getModel().getComponent("grid").coordinateSystem.getRect()
    : { x: shape.left, y: shape.top, ...shape.shape };
  const paint = await painted(plot ?? known(shape.style.fill), area, files);
  if (paint && !chart.isDisposed()) show({ image: paint, repeat: "no-repeat", x: area.x, y: area.y, scaleX: area.width / paint.width, scaleY: area.height / paint.height });
}

async function painted({ fill, target }, { width, height }, files) {
  if (!(width > 0 && height > 0)) return null;
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [Math.ceil(width * 2), Math.ceil(height * 2)];
  const context = canvas.getContext("2d");
  if (target) {
    const found = await files.mediaResolver?.resolve(target);
    if (!found) return null;
    const type = /\.svg$/i.test(target) ? "image/svg+xml" : "";
    const url = URL.createObjectURL(new Blob([found.data], { type }));
    const image = new Image();
    image.src = url;
    const isRead = await image.decode().then(() => true, () => false);
    if (isRead && at(fill, "tile")) {
      context.scale(2, 2);
      context.fillStyle = context.createPattern(image, "repeat");
      context.fillRect(0, 0, width, height);
    } else if (isRead) context.drawImage(image, 0, 0, canvas.width, canvas.height);
    URL.revokeObjectURL(url);
    return isRead ? canvas : null;
  }
  const theme = new DOMParser().parseFromString([...files.themes.values()][0] ?? "<none/>", "application/xml");
  const colors = new Colors(themeColors(theme));
  const stops = kids(at(fill, "gsLst"), "gs");
  if (stops.length) {
    const angle = ((Number(at(fill, "lin")?.getAttribute("ang") ?? 5400000) / 60000) * Math.PI) / 180;
    const [dx, dy] = [Math.cos(angle), Math.sin(angle)];
    const reach = (Math.abs(dx) * canvas.width + Math.abs(dy) * canvas.height) / 2;
    const [x, y] = [canvas.width / 2, canvas.height / 2];
    const paint = context.createLinearGradient(x - dx * reach, y - dy * reach, x + dx * reach, y + dy * reach);
    for (const stop of stops) paint.addColorStop(Math.max(0, Math.min(1, Number(stop.getAttribute("pos")) / 100000 || 0)), colors.color(stop) ?? "#fff");
    context.fillStyle = paint;
    context.fillRect(0, 0, canvas.width, canvas.height);
    return canvas;
  }
  // Patterns: lines in the right direction, as near as the name tells.
  const kind = fill.getAttribute("prst") ?? "";
  context.fillStyle = colors.color(at(fill, "bgClr")) ?? "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.strokeStyle = context.fillStyle = colors.color(at(fill, "fgClr")) ?? "#000";
  context.lineWidth = /^(dk|wd)/.test(kind) ? 5 : 2;
  const gap = /^lt|^dk|^nar/.test(kind) ? 10 : 16;
  const [w, h] = [canvas.width, canvas.height];
  const share = Number(/^pct(\d+)/.exec(kind)?.[1]);
  if (share) {
    const side = Math.sqrt(share / 100) * 8;
    for (let y = 0; y < h; y += 8) for (let x = 0; x < w; x += 8) context.fillRect(x, y, side, side);
    return canvas;
  }
  const isBoth = /cross|grid|check|trellis|weave|brick|plaid|diamond/i.test(kind);
  const isDiagonal = /diag|cross|trellis|weave|diamond/i.test(kind) && !/^cross$/i.test(kind);
  context.beginPath();
  for (let step = -h; step < w + h; step += gap) {
    if (isDiagonal) {
      if (isBoth || /up/i.test(kind)) { context.moveTo(step, h); context.lineTo(step + h, 0); }
      if (isBoth || !/up/i.test(kind)) { context.moveTo(step, 0); context.lineTo(step + h, h); }
    } else {
      if (isBoth || /vert/i.test(kind)) { context.moveTo(step, 0); context.lineTo(step, h); }
      if (isBoth || !/vert/i.test(kind)) { context.moveTo(0, step); context.lineTo(w, step); }
    }
  }
  context.stroke();
  return canvas;
}
