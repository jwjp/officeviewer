// Colours, fills and lines of DrawingML, which charts and shapes share.

export const kid = (node, name) => [...(node?.children ?? [])].find((child) => child.localName === name);
export const kids = (node, name) => [...(node?.children ?? [])].filter((child) => child.localName === name);
export const at = (node, ...names) => names.reduce((from, name) => kid(from, name), node);
export const val = (node, ...names) => at(node, ...names)?.getAttribute("val") ?? undefined;
export const num = (node, ...names) => {
  const value = Number.parseFloat(val(node, ...names));
  return Number.isFinite(value) ? value : undefined;
};
/** Flags without a value are on. */
export const flag = (node, name) => {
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

export class Colors {
  constructor(theme) { this.theme = theme; }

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
}
