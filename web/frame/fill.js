// The ways OpenDocument fills an area, as CSS.

const percent = (text, usual) => { const value = Number.parseFloat(text ?? ""); return Number.isFinite(value) ? value : usual; };

/** Older files count tenths of a degree without a unit. */
function degrees(text) {
  const value = Number.parseFloat(text ?? "0") || 0;
  if (/grad$/.test(text ?? "")) return value * 0.9;
  if (/rad$/.test(text ?? "")) return (value * 180) / Math.PI;
  return /deg$/.test(text ?? "") ? value : value / 10;
}

function gradient(source, colorOf) {
  const get = (name) => source.getAttribute(`draw:${name}`);
  const style = get("style") ?? "linear";
  const border = percent(get("border"), 0) / 100;
  let stops = [...source.children].filter((child) => child.localName === "gradient-stop")
    .map((stop) => ({ at: Number(stop.getAttribute("svg:offset")), color: colorOf(stop) }));
  if (stops.length < 2) stops = [{ at: 0, color: colorOf(source, "start") }, { at: 1, color: colorOf(source, "end") }];
  // The border keeps the first colour before the change begins.
  stops = stops.map(({ at, color }) => ({ at: border + at * (1 - border), color }));
  const css = (list) => list.map(({ at, color }) => `${color} ${Math.round(at * 1000) / 10}%`).join(", ");
  const angle = 180 - degrees(get("angle"));
  if (style === "linear") return `linear-gradient(${angle}deg, ${css(stops)})`;
  if (style === "axial") {
    const half = stops.map(({ at, color }) => ({ at: at / 2, color }));
    return `linear-gradient(${angle}deg, ${css([...half, ...half.map(({ at, color }) => ({ at: 1 - at, color })).reverse()])})`;
  }
  // The others start at the edge and end in the middle.
  const inward = stops.map(({ at, color }) => ({ at: 1 - at, color })).reverse();
  const form = style === "radial" ? "circle farthest-corner" : `ellipse ${style === "ellipsoid" ? "farthest-corner" : "farthest-side"}`;
  return `radial-gradient(${form} at ${percent(get("cx"), 50)}% ${percent(get("cy"), 50)}%, ${css(inward)})`;
}

function shaded(color, intensity) {
  return intensity < 100 ? `color-mix(in srgb, ${color} ${intensity}%, #000)` : color;
}

function hatch(source) {
  const gap = source.getAttribute("draw:distance") ?? "0.1cm";
  const angle = degrees(source.getAttribute("draw:rotation"));
  const color = source.getAttribute("draw:color") ?? "#000";
  const turns = { double: [0, 90], triple: [0, 90, 45] }[source.getAttribute("draw:style")] ?? [0];
  return turns.map((turn) => `repeating-linear-gradient(${-(angle + turn)}deg, ${color} 0 1px, transparent 1px ${gap})`).join(", ");
}

const PLACES = { left: "0%", right: "100%", top: "0%", bottom: "100%", center: "50%" };

/**
 * `named(kind, name)` finds a gradient, hatch, picture or opacity. The result
 * may have `picture`, the address of a picture inside the file.
 */
export function fillCss(props, named) {
  const css = {};
  const kind = props["draw:fill"] ?? (props["draw:fill-color"] ? "solid" : "none");
  if (kind === "none") return css;
  if (kind === "solid") css.backgroundColor = props["draw:fill-color"] ?? "transparent";
  if (kind === "gradient") {
    const source = named("gradient", props["draw:fill-gradient-name"]);
    if (source) {
      css.backgroundImage = gradient(source, (node, side) => (side
        ? shaded(node.getAttribute(`draw:${side}-color`) ?? "#000", percent(node.getAttribute(`draw:${side}-intensity`), 100))
        : node.getAttribute("loext:color-value") ?? "#000"));
    } else css.backgroundColor = props["draw:fill-color"] ?? "transparent";
  }
  if (kind === "hatch") {
    const source = named("hatch", props["draw:fill-hatch-name"]);
    if (source) css.backgroundImage = hatch(source);
    if (props["draw:fill-hatch-solid"] === "true") css.backgroundColor = props["draw:fill-color"] ?? "";
  }
  if (kind === "bitmap") {
    css.picture = named("fill-image", props["draw:fill-image-name"])?.getAttribute("xlink:href");
    const repeat = props["style:repeat"] ?? "repeat";
    if (repeat === "stretch") css.backgroundSize = "100% 100%";
    else {
      const size = ["width", "height"].map((side) => props[`draw:fill-image-${side}`]).map((value) => (Number.parseFloat(value) > 0 ? value : "auto"));
      css.backgroundSize = size.join(" ");
      css.backgroundRepeat = repeat;
      const words = (props["draw:fill-image-ref-point"] ?? (repeat === "repeat" ? "top-left" : "center")).split("-");
      css.backgroundPosition = `${PLACES[words.find((word) => word === "left" || word === "right")] ?? "50%"} ${PLACES[words.find((word) => word === "top" || word === "bottom")] ?? "50%"}`;
    }
  }
  if (props["draw:opacity-name"]) {
    const source = named("opacity", props["draw:opacity-name"]);
    if (source) {
      css.maskImage = gradient(source, (node, side) =>
        `rgb(0 0 0 / ${side ? percent(node.getAttribute(`draw:${side}`), 100) : percent(node.getAttribute("svg:stop-opacity"), 1) * 100}%)`);
    }
  } else if (props["draw:opacity"]) css.opacity = String(percent(props["draw:opacity"], 100) / 100);
  return css;
}
