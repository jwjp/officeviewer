// Words bent to a curve, as WordArt and Fontwork do. A form is given by paths:
// either pairs, which the words fill from top to bottom, or single lines, which
// the words follow. The words themselves stay in the page, unseen, to be found.

const SVG = "http://www.w3.org/2000/svg";
const SIZE = 100;
const round = (value) => Math.round(value * 1000) / 1000;
const escape = (text) => text.replace(/[<>&"]/g, (sign) => `&#${sign.charCodeAt(0)};`);

// Forms of DrawingML

const line = (...points) => `M${points.map((point) => point.map(round).join(" ")).join("L")}`;
const quad = (from, by, to) => `M${from.map(round).join(" ")}Q${by.map(round).join(" ")} ${to.map(round).join(" ")}`;
const cubic = (from, ...points) => `M${from.map(round).join(" ")}C${points.map((point) => point.map(round).join(" ")).join(" ")}`;
/** Part of an ellipse; angles go clockwise from the right. */
function arc(cx, cy, rx, ry, from, sweep) {
  const point = (angle) => `${round(cx + rx * Math.cos((angle * Math.PI) / 180))} ${round(cy + ry * Math.sin((angle * Math.PI) / 180))}`;
  // Two halves, since one arc cannot be a full circle.
  const half = (share) => `A${round(rx)} ${round(ry)} 0 0 ${sweep > 0 ? 1 : 0} ${point(from + sweep * share)}`;
  return `M${point(from)}${half(0.5)}${half(1)}`;
}
const turn = (angle) => ((angle % 360) + 360) % 360 || 360;
const over = (angle) => [angle, turn(180 - 2 * angle)];
const under = (angle) => [180 - angle, -turn(180 - 2 * angle)];
const around = (angle) => [angle, angle > 180 ? 2 * (360 - angle) : angle < 180 ? 2 * (180 - angle) : 359.99];
const ring = (of, usual) => (w, h, { angle }) => [arc(w / 2, h / 2, w / 2, h / 2, ...of(angle("adj", usual)))];
const pour = (of, usual, depth, isInner) => (w, h, { angle, share }) => {
  const [turns, inner] = [of(angle("adj1", usual)), share("adj2", depth)];
  const edges = [arc(w / 2, h / 2, w / 2, h / 2, ...turns), arc(w / 2, h / 2, (w / 2) * inner, (h / 2) * inner, ...turns)];
  return isInner ? edges.reverse() : edges;
};
/** `ups` tells for each wave whether it starts upwards. */
const wave = (most, count, isUp) => (w, h, { share }) => {
  const high = h * Math.min(most * 1.6, share("adj1", most));
  const lean = w * Math.max(-0.1, Math.min(0.1, share("adj2", 0)));
  const edge = (y, left, right) => {
    const step = (right - left) / count;
    const swing = (isUp ? -1 : 1) * high * (10 / 3);
    return `M${round(left)} ${round(y)}${Array.from({ length: count }, (_, index) => {
      const x = left + step * index;
      return `C${[x + step / 3, y + swing, x + (step * 2) / 3, y - swing, x + step, y].map(round).join(" ")}`;
    }).join("")}`;
  };
  return [edge(high, Math.max(0, -2 * lean), w - Math.max(0, 2 * lean)), edge(h - high, Math.max(0, 2 * lean), w + Math.min(0, 2 * lean))];
};

const FORMS = {
  textPlain: (w, h) => [line([0, 0], [w, 0]), line([0, h], [w, h])],
  textArchUp: ring(over, 180),
  textArchDown: ring(under, 0),
  textCircle: ring(around, 180),
  textButton: (w, h, { angle }) => [arc(w / 2, h / 2, w / 2, h / 2, ...over(angle("adj", 180))), line([0, h / 2], [w, h / 2]), arc(w / 2, h / 2, w / 2, h / 2, ...under(180 - angle("adj", 180)))],
  textArchUpPour: pour(over, 180, 0.5),
  textArchDownPour: pour(under, 0, 0.25, true),
  textCirclePour: pour(around, 180, 0.5),
  textStop: (w, h, { share }) => { const y = h * share("adj", 0.25); return [line([0, y], [w / 3, 0], [(w * 2) / 3, 0], [w, y]), line([0, h - y], [w / 3, h], [(w * 2) / 3, h], [w, h - y])]; },
  textTriangle: (w, h, { share }) => { const y = h * share("adj", 0.5); return [line([0, y], [w / 2, 0], [w, y]), line([0, h], [w, h])]; },
  textTriangleInverted: (w, h, { share }) => { const y = h * share("adj", 0.5); return [line([0, 0], [w, 0]), line([0, y], [w / 2, h], [w, y])]; },
  textChevron: (w, h, { share }) => { const y = h * share("adj", 0.25); return [line([0, y], [w / 2, 0], [w, y]), line([0, h], [w / 2, h - y], [w, h])]; },
  textChevronInverted: (w, h, { share }) => { const y = h * share("adj", 0.75); return [line([0, 0], [w / 2, h - y], [w, 0]), line([0, y], [w / 2, h], [w, y])]; },
  textCanUp: (w, h, { share }) => { const y = h * share("adj", 0.85714); return [arc(w / 2, h - y, w / 2, h - y, 180, 180), arc(w / 2, h, w / 2, h - y, 180, 180)]; },
  textCanDown: (w, h, { share }) => { const y = h * share("adj", 0.14286); return [arc(w / 2, 0, w / 2, y, 180, -180), arc(w / 2, h - y, w / 2, y, 180, -180)]; },
  textCascadeUp: (w, h, { share }) => { const y = h * share("adj", 0.44444); return [line([0, (h - y) / 4], [w, 0]), line([0, h], [w, y])]; },
  textCascadeDown: (w, h, { share }) => { const y = h * share("adj", 0.44444); return [line([0, 0], [w, (h - y) / 4]), line([0, y], [w, h])]; },
  textCurveUp: (w, h, { share }) => { const y = h * share("adj", 0.45977); return [cubic([0, y], [w / 3, y * 1.25], [(w * 2) / 3, y * 0.75], [w, 0]), cubic([0, h - y * 0.375], [w / 3, h + y / 8], [(w * 2) / 3, h + y / 8], [w, h - y * 0.375])]; },
  textCurveDown: (w, h, { share }) => { const y = h * share("adj", 0.45977); return [cubic([0, 0], [w / 3, y * 0.75], [(w * 2) / 3, y * 1.25], [w, y]), cubic([0, h - y * 0.375], [w / 3, h + y / 8], [(w * 2) / 3, h + y / 8], [w, h - y * 0.375])]; },
  textInflate: (w, h, { share }) => { const y = h * share("adj", 0.1875); return [cubic([0, y], [w / 3, -y / 3], [(w * 2) / 3, -y / 3], [w, y]), cubic([0, h - y], [w / 3, h + y / 3], [(w * 2) / 3, h + y / 3], [w, h - y])]; },
  textDeflate: (w, h, { share }) => { const y = (Math.min(w, h) * share("adj", 0.1875) * 4) / 3; return [cubic([0, 0], [w / 3, y], [(w * 2) / 3, y], [w, 0]), cubic([0, h], [w / 3, h - y], [(w * 2) / 3, h - y], [w, h])]; },
  textInflateTop: (w, h, { share }) => { const y = h * share("adj", 0.4); return [quad([0, y], [w / 2, 0], [w, y]), line([0, h], [w, h])]; },
  textInflateBottom: (w, h, { share }) => { const y = h * share("adj", 0.6); return [line([0, 0], [w, 0]), quad([0, y], [w / 2, h], [w, y])]; },
  textDeflateTop: (w, h, { share }) => { const y = h * share("adj", 0.5); return [quad([0, 0], [w / 2, y * 2], [w, 0]), line([0, h], [w, h])]; },
  textDeflateBottom: (w, h, { share }) => { const y = Math.min(w, h) * share("adj", 0.5); return [line([0, 0], [w, 0]), quad([0, h], [w / 2, 2 * y - h], [w, h])]; },
  textFadeUp: (w, h, { share }) => { const x = w * share("adj", 0.33333); return [line([x, 0], [w - x, 0]), line([0, h], [w, h])]; },
  textFadeDown: (w, h, { share }) => { const x = w * share("adj", 0.33333); return [line([0, 0], [w, 0]), line([x, h], [w - x, h])]; },
  textFadeLeft: (w, h, { share }) => { const y = h * share("adj", 0.33333); return [line([0, y], [w, 0]), line([0, h - y], [w, h])]; },
  textFadeRight: (w, h, { share }) => { const y = h * share("adj", 0.33333); return [line([0, 0], [w, y]), line([0, h], [w, h - y])]; },
  textSlantUp: (w, h, { share }) => { const y = h * share("adj", 0.55555); return [line([0, y], [w, 0]), line([0, h], [w, h - y])]; },
  textSlantDown: (w, h, { share }) => { const y = h * share("adj", 0.44445); return [line([0, 0], [w, h - y]), line([0, y], [w, h])]; },
  textWave1: wave(0.125, 1, true),
  textWave2: wave(0.125, 1, false),
  textDoubleWave1: wave(0.0625, 2, true),
  textWave4: wave(0.0625, 2, false),
};

/** The numbers a file gives for a form, by name. */
export const settingsOf = (form) => new Map([...form?.getElementsByTagNameNS("*", "gd") ?? []].map((guide) => [guide.getAttribute("name"), Number(/^val (-?\d+)/.exec(guide.getAttribute("fmla") ?? "")?.[1])]));

/** The paths of a form, or null for words that stay straight. `settings` maps names to numbers of the file. */
export function formPaths(name, w, h, settings) {
  const read = (part) => (key, usual) => (Number.isFinite(settings.get(key)) ? settings.get(key) / part : usual);
  return FORMS[name]?.(w, h, { share: read(100000), angle: read(60000) }) ?? null;
}

// Drawing

function measure(d) {
  const path = document.createElementNS(SVG, "path");
  path.setAttribute("d", d);
  const length = path.getTotalLength();
  return { length, at: (share) => { const { x, y } = path.getPointAtLength(length * share); return [x, y]; } };
}

/** Whether the words would only be stretched to the whole area. */
export function isStraight(paths, w, h) {
  if (paths.length !== 2) return false;
  return [0, h].every((y, index) => {
    const { at } = measure(paths[index]);
    return [0, 0.25, 0.5, 0.75, 1].every((share) => Math.abs(at(share)[0] - w * share) < 1 && Math.abs(at(share)[1] - y) < 1);
  });
}

const mix = (a, b, share) => [0, 1].map((index) => a[index] + (b[index] - a[index]) * share);

/**
 * Words as a picture around their area. `size` is that of words along a line;
 * without it they are as large as the line is long.
 */
export function bentWords({ lines, family, weight = "normal", style = "normal", size, w, h, paths, fill = "none", opacity = 1, stops, picture, stroke, strokeWidth }) {
  const canvas = document.createElement("canvas").getContext("2d");
  canvas.font = `${style} ${weight} ${SIZE}px ${family || "sans-serif"}`;
  const curves = paths.map(measure);
  const looks = `font-family="${escape(family || "sans-serif")}" font-weight="${weight}" font-style="${style}" fill="${stops || picture ? "url(#fill)" : escape(fill)}"${stroke ? ` stroke="${escape(stroke)}" stroke-width="${strokeWidth}" vector-effect="non-scaling-stroke"` : ""}`;
  const defs = stops ? [`<linearGradient id="fill" x1="0" y1="0" x2="${stops.across ? 1 : 0}" y2="${stops.across ? 0 : 1}">${stops.list.map(([offset, color]) => `<stop offset="${offset}%" stop-color="${escape(color)}"/>`).join("")}</linearGradient>`] : [];
  if (picture) defs.push(`<pattern id="fill" width="1" height="1" viewBox="0 0 1 1" preserveAspectRatio="none"><image href="${escape(picture)}" width="1" height="1" preserveAspectRatio="none"/></pattern>`);
  const body = [];
  let pad = 4;
  if (curves.length % 2) {
    const depth = 1.25;
    curves.forEach((curve, index) => {
      const own = lines.filter((_, at) => Math.min(curves.length - 1, at) === index);
      defs.push(`<path id="line${index}" d="${paths[index]}"/>`);
      own.forEach((words, at) => {
        const wide = canvas.measureText(words).width / SIZE;
        const tall = Math.min(size ?? Infinity, (curve.length / Math.max(wide, 0.1)) * 0.98);
        pad = Math.max(pad, tall * depth * own.length);
        body.push(`<text ${looks} font-size="${round(tall)}" text-anchor="middle" dy="${round((at - own.length + 1) * tall * depth)}"><textPath href="#line${index}" startOffset="50%">${escape(words)}</textPath></text>`);
      });
    });
  } else {
    const pairs = Array.from({ length: curves.length / 2 }, (_, index) => [curves[index * 2], curves[index * 2 + 1]]);
    // Fewer lines than bands share the whole form.
    const bands = lines.length < pairs.length ? [[curves[0], curves.at(-1)]] : pairs;
    lines.forEach((words, index) => {
      const band = Math.min(bands.length - 1, Math.floor((index * bands.length) / lines.length));
      const inBand = lines.map((_, at) => at).filter((at) => Math.min(bands.length - 1, Math.floor((at * bands.length) / lines.length)) === band);
      const place = inBand.indexOf(index);
      const { width, actualBoundingBoxAscent: up, actualBoundingBoxDescent: down } = canvas.measureText(words);
      if (!(width > 0)) return;
      // The letters fill the form: from their real top to their real bottom, with room between lines.
      const [top, high] = [-up, Math.max(1, up + down)];
      const share = (from) => (place + from * (inBand.length > 1 ? 0.88 : 1)) / inBand.length;
      const [above, below] = bands[band];
      const edge = (at, from) => mix(above.at(at), below.at(at), share(from));
      const count = Math.max(16, Math.min(240, Math.ceil(Math.max(above.length, below.length) / 4)));
      defs.push(`<text id="words${index}" ${looks} font-size="${SIZE}">${escape(words)}</text>`);
      for (let slice = 0; slice < count; slice += 1) {
        const [from, to] = [slice / count, (slice + 1) / count];
        const wide = width / count;
        // Where the top and the bottom run apart, one straight piece would show steps.
        const [p, q, r, s] = [edge(from, 0), edge(to, 0), edge(from, 1), edge(to, 1)];
        const rows = Math.min(16, Math.max(1, Math.ceil(Math.hypot(q[0] - p[0] - s[0] + r[0], q[1] - p[1] - s[1] + r[1]) / 0.3)));
        const tall = high / rows;
        for (let row = 0; row < rows; row += 1) {
          const [a, b, c, d] = [edge(from, row / rows), edge(to, row / rows), edge(from, (row + 1) / rows), edge(to, (row + 1) / rows)];
          const [ax, ay] = [0, 1].map((axis) => (b[axis] - a[axis] + d[axis] - c[axis]) / 2 / wide);
          const [dx, dy] = [0, 1].map((axis) => (c[axis] - a[axis] + d[axis] - b[axis]) / 2 / tall);
          const middle = [0, 1].map((axis) => (a[axis] + b[axis] + c[axis] + d[axis]) / 4);
          const [mx, my] = [width * from + wide / 2, top + tall * (row + 0.5)];
          // The pieces overlap a little, so that no gaps show. The outer ones hold what sticks out.
          const [left, right] = [slice ? width * from - wide * 0.2 : -SIZE, slice < count - 1 ? width * to + wide * 0.2 : width + SIZE];
          const [upper, lower] = [row ? top + tall * (row - 0.2) : top - SIZE, row < rows - 1 ? top + tall * (row + 1.2) : top + high + SIZE];
          const id = `slice${index}-${slice}-${row}`;
          defs.push(`<clipPath id="${id}"><rect x="${round(left)}" y="${round(upper)}" width="${round(right - left)}" height="${round(lower - upper)}"/></clipPath>`);
          body.push(`<g transform="matrix(${[ax, ay, dx, dy, middle[0] - ax * mx - dx * my, middle[1] - ay * mx - dy * my].map((value) => value.toFixed(5)).join(" ")})" clip-path="url(#${id})"><use href="#words${index}"/></g>`);
        }
      }
    });
    pad = Math.max(pad, h * 0.1);
  }
  const box = [-pad, -pad, w + 2 * pad, h + 2 * pad].map(round);
  const image = document.createElement("img");
  image.src = URL.createObjectURL(new Blob([`<svg xmlns="${SVG}" viewBox="${box.join(" ")}" width="${box[2]}" height="${box[3]}"><defs>${defs.join("")}</defs><g opacity="${opacity}">${body.join("")}</g></svg>`], { type: "image/svg+xml" }));
  image.alt = "";
  image.style.cssText = `position: absolute; left: ${round((-pad / w) * 100)}%; top: ${round((-pad / h) * 100)}%; width: ${round((box[2] / w) * 100)}%; height: ${round((box[3] / h) * 100)}%; max-width: none; inset-inline-end: auto; bottom: auto; pointer-events: none`;
  return image;
}

/** A picture of the page as text, since a picture inside a picture cannot have an address. */
export async function pictureData(url) {
  const image = new Image();
  image.src = url;
  try {
    await image.decode();
    const canvas = document.createElement("canvas");
    // Letters do not need more.
    const scale = Math.min(1, 1024 / Math.max(image.naturalWidth, image.naturalHeight));
    [canvas.width, canvas.height] = [image.naturalWidth, image.naturalHeight].map((side) => Math.max(1, Math.round(side * scale)));
    canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL();
  } catch {
    return undefined;
  }
}

/**
 * Bends the text of an element that is in the page. Its own letters stay, unseen.
 * `run` has the look of the letters, which is otherwise that of the first ones.
 */
export function bendText(element, { isFitted, w, h, fill, lines, run, ...look }) {
  delete element.dataset.bend;
  lines ??= [...element.querySelectorAll("p")].map((paragraph) => paragraph.textContent.trim()).filter(Boolean);
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  while (walker.nextNode() && !walker.currentNode.data.trim());
  const first = run ?? walker.currentNode.parentElement;
  if (!lines.length || !first || !(w > 0 && h > 0)) return null;
  const { fontFamily, fontWeight, fontStyle, fontSize, color } = getComputedStyle(first);
  const image = bentWords({ lines, family: fontFamily, weight: fontWeight, style: fontStyle, size: isFitted ? undefined : Number.parseFloat(fontSize), w, h, fill: fill ?? color, ...look });
  element.classList.add("bent");
  element.before(image);
  return image;
}
