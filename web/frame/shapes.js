// Works out the outlines of OpenDocument shapes as SVG path data. Shapes carry
// a small program: named equations and a path that uses their results.

const FUNCTIONS = {
  abs: Math.abs, sqrt: (value) => Math.sqrt(Math.max(0, value)), sin: Math.sin, cos: Math.cos, tan: Math.tan,
  atan: Math.atan, atan2: Math.atan2, min: Math.min, max: Math.max, if: (test, yes, no) => (test > 0 ? yes : no),
};
const MAX_DEPTH = 200;
// How much lighter or darker each filled part is: a count, then a signed digit
// for every part. Other shapes carry this number in their name ("col-…").
const SHADES = { can: "20400000", cube: "302d0000", smiley: "20d00000", paper: "20d00000", "horizontal-scroll": "30ee0000", "vertical-scroll": "30ee0000", "quad-bevel": "502ad400" };

function shadesOf(type) {
  const code = SHADES[type] ?? /^col-([0-9a-f]{8})$/.exec(type)?.[1] ?? "";
  return [...code].slice(1, 1 + Number(code[0] ?? 0)).map((digit) => {
    const value = Number.parseInt(digit, 16);
    return (value > 7 ? value - 16 : value) / 12.5;
  });
}

/** `equations` maps names to formulas; `values` holds left, width and so on. */
export function calculator(equations, modifiers, values) {
  const known = new Map();
  let depth = 0;

  const read = (formula) => {
    const tokens = formula.match(/\d*\.?\d+(?:[eE][-+]?\d+)?|\?[\w-]+|\$\d+|[a-zA-Z]\w*|[-+*/(),]/g) ?? [];
    let at = 0;
    const sum = () => {
      let value = product();
      while (tokens[at] === "+" || tokens[at] === "-") value = tokens[at++] === "+" ? value + product() : value - product();
      return value;
    };
    const product = () => {
      let value = single();
      while (tokens[at] === "*" || tokens[at] === "/") value = tokens[at++] === "*" ? value * single() : value / single();
      return value;
    };
    const single = () => {
      const token = tokens[at++];
      if (token === undefined || ++depth > MAX_DEPTH) return 0;
      try {
        if (token === "-") return -single();
        if (token === "+") return single();
        if (token === "(") {
          const value = sum();
          at += 1;
          return value;
        }
        if (Object.hasOwn(FUNCTIONS, token) && tokens[at] === "(") {
          const list = [];
          do {
            at += 1;
            list.push(sum());
          } while (tokens[at] === ",");
          at += 1;
          return FUNCTIONS[token](...list);
        }
        return result(token);
      } finally {
        depth -= 1;
      }
    };
    return sum();
  };

  function result(token) {
    if (token[0] === "$") return modifiers[Number(token.slice(1))] ?? 0;
    if (token[0] !== "?") return Number.isNaN(Number(token)) ? values[token] ?? 0 : Number(token);
    const name = token.slice(1);
    if (!known.has(name)) {
      // An equation that needs itself gets 0 instead of running forever.
      known.set(name, 0);
      const value = read(equations.get(name) ?? "0");
      known.set(name, Number.isFinite(value) ? value : 0);
    }
    return known.get(name);
  }
  return result;
}

const round = (value) => Math.round(value * 100) / 100;

/**
 * `shape`: { path, type, equations, modifiers, viewBox, stretchX, stretchY, textAreas }.
 * Returns { parts: [{ d, fill, stroke, shade }], text: [left, top, right, bottom] }.
 */
export function shapeOutline(shape, width, height) {
  let [left = 0, top = 0, across = 0, down = 0] = shape.viewBox ?? [];
  // An empty box means hundredths of a millimetre.
  if (!across) across = (width / 96) * 2540;
  if (!down) down = (height / 96) * 2540;
  const calculate = calculator(shape.equations ?? new Map(), shape.modifiers ?? [], {
    pi: Math.PI, left, top, right: left + across, bottom: top + down, width: across, height: down,
    logwidth: (width / 96) * 2540, logheight: (height / 96) * 2540,
    xstretch: shape.stretchX ?? 0, ystretch: shape.stretchY ?? 0, hasstroke: 1, hasfill: 1,
  });

  // Some shapes keep their corners and only stretch beyond one point.
  let scaleX = width / across;
  let scaleY = height / down;
  let extraX = 0;
  let extraY = 0;
  if (shape.stretchX && scaleX > scaleY) {
    extraX = width - across * scaleY;
    scaleX = scaleY;
  } else if (shape.stretchY && scaleY > scaleX) {
    extraY = height - down * scaleX;
    scaleY = scaleX;
  }
  const mapX = (x) => (x - left) * scaleX + (extraX && x > shape.stretchX ? extraX : 0);
  const mapY = (y) => (y - top) * scaleY + (extraY && y > shape.stretchY ? extraY : 0);

  const parts = [];
  let part;
  let current = [0, 0];
  const begin = () => { part = { d: "", fill: true, stroke: true, shade: 0 }; };
  const end = () => { if (part.d) parts.push(part); };
  const add = (command, ...numbers) => { part.d += command + numbers.map(round).join(" "); };
  const line = (command, x, y) => {
    current = [x, y];
    add(command, mapX(x), mapY(y));
  };
  /** Part of the ellipse in a box, from one angle through another. */
  const arc = (box, from, sweep, move) => {
    const [x1, y1, x2, y2] = [mapX(box[0]), mapY(box[1]), mapX(box[2]), mapY(box[3])];
    const [rx, ry] = [Math.abs(x2 - x1) / 2, Math.abs(y2 - y1) / 2];
    const at = (angle) => [(x1 + x2) / 2 + rx * Math.cos(angle), (y1 + y2) / 2 + ry * Math.sin(angle)];
    const start = at(from);
    add(move || !part.d ? "M" : "L", ...start);
    const steps = Math.abs(sweep) > Math.PI ? 2 : 1;
    for (let step = 1; step <= steps; step += 1) {
      add("A", rx, ry, 0, 0, sweep > 0 ? 1 : 0, ...at(from + (sweep * step) / steps));
    }
    const last = from + sweep;
    current = [(box[0] + box[2]) / 2 + ((box[2] - box[0]) / 2) * Math.cos(last), (box[1] + box[3]) / 2 + ((box[3] - box[1]) / 2) * Math.sin(last)];
  };
  const radians = (degrees) => (degrees * Math.PI) / 180;

  const draw = {
    M: [2, (x, y) => line("M", x, y)],
    L: [2, (x, y) => line("L", x, y)],
    C: [6, (a, b, c, d, x, y) => {
      add("C", mapX(a), mapY(b), mapX(c), mapY(d), mapX(x), mapY(y));
      current = [x, y];
    }],
    Q: [4, (a, b, x, y) => {
      add("Q", mapX(a), mapY(b), mapX(x), mapY(y));
      current = [x, y];
    }],
    T: [6, (x, y, w, h, from, to) => segment(x, y, w, h, from, to, false)],
    U: [6, (x, y, w, h, from, to) => segment(x, y, w, h, from, to, true)],
    A: [8, (...values) => between(values, false, false)],
    B: [8, (...values) => between(values, false, true)],
    W: [8, (...values) => between(values, true, false)],
    V: [8, (...values) => between(values, true, true)],
    X: [2, (x, y, index) => quadrant(x, y, index % 2 === 0)],
    Y: [2, (x, y, index) => quadrant(x, y, index % 2 === 1)],
    G: [4, (rx, ry, from, sweep) => {
      const unit = Math.abs(from) > 720 || Math.abs(sweep) > 720 ? 60000 : 1;
      const start = radians(from / unit);
      const [cx, cy] = [current[0] - rx * Math.cos(start), current[1] - ry * Math.sin(start)];
      arc([cx - rx, cy - ry, cx + rx, cy + ry], start, radians(sweep / unit), false);
    }],
  };
  const segment = (x, y, w, h, from, to, move) => {
    let sweep = to - from;
    if (Math.abs(sweep) < 360) sweep = (sweep + 360) % 360;
    arc([x - w, y - h, x + w, y + h], radians(from), radians(Math.max(-360, Math.min(360, sweep))), move);
  };
  /** The two points give directions from the middle of the box. */
  const between = ([x1, y1, x2, y2, x3, y3, x4, y4], clockwise, move) => {
    const [cx, cy, rx, ry] = [(x1 + x2) / 2, (y1 + y2) / 2, Math.abs(x2 - x1) / 2 || 1, Math.abs(y2 - y1) / 2 || 1];
    const from = Math.atan2((y3 - cy) / ry, (x3 - cx) / rx);
    let sweep = Math.atan2((y4 - cy) / ry, (x4 - cx) / rx) - from;
    if (clockwise && sweep <= 1e-6) sweep += Math.PI * 2;
    if (!clockwise && sweep >= -1e-6) sweep -= Math.PI * 2;
    arc([Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)], from, sweep, move);
  };
  const quadrant = (x, y, sideways) => {
    const [fromX, fromY] = [mapX(current[0]), mapY(current[1])];
    const [toX, toY] = [mapX(x), mapY(y)];
    const turn = (toX - fromX) * (toY - fromY) > 0;
    add("A", Math.abs(toX - fromX), Math.abs(toY - fromY), 0, 0, turn === sideways ? 1 : 0, toX, toY);
    current = [x, y];
  };

  begin();
  const tokens = (shape.path ?? "").match(/[A-Za-z]|\?[\w-]+|\$\d+|-?\d*\.?\d+(?:[eE][-+]?\d+)?/g) ?? [];
  for (let at = 0; at < tokens.length;) {
    let command = tokens[at++];
    if (command === "Z") {
      if (part.d) part.d += "Z";
    } else if (command === "N") {
      end();
      begin();
    } else if (command === "F") part.fill = false;
    else if (command === "S") part.stroke = false;
    else if ("HIJK".includes(command)) part.shade = { H: -0.4, I: -0.2, J: 0.4, K: 0.2 }[command];
    else if (Object.hasOwn(draw, command)) {
      const [count] = draw[command];
      for (let index = 0; at + count <= tokens.length && !/^[A-Za-z]$/.test(tokens[at]); index += 1) {
        const values = tokens.slice(at, at + count).map(calculate);
        draw[command][1](...values, index);
        at += count;
        if (command === "M") command = "L";
      }
    }
  }
  end();
  const shades = shadesOf(shape.type ?? "");
  parts.filter((item) => item.fill).forEach((item, index) => { item.shade ||= shades[Math.min(index, shades.length - 1)] ?? 0; });

  const areas = (shape.textAreas ?? "").match(/\?[\w-]+|\$\d+|[a-z]+|-?[\d.]+/g);
  const text = areas?.length >= 4
    ? [mapX(calculate(areas[0])), mapY(calculate(areas[1])), mapX(calculate(areas[2])), mapY(calculate(areas[3]))]
    : [0, 0, width, height];
  return { parts, text };
}

/** Fits SVG path data drawn in `box` into a width and height. */
export function fitPath(d, [left = 0, top = 0, across, down] = [], width, height) {
  // A straight line has a box without width or height.
  const scaleX = across ? width / across : 1;
  const scaleY = down ? height / down : 1;
  const counts = { M: 2, L: 2, T: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, A: 7, Z: 0 };
  const tokens = d.match(/[a-zA-Z]|[-+]?\d*\.?\d+(?:[eE][-+]?\d+)?/g) ?? [];
  let out = "";
  for (let at = 0; at < tokens.length;) {
    const command = tokens[at++];
    const kind = command.toUpperCase();
    const count = counts[kind];
    if (count === undefined) continue;
    out += command;
    if (!count) continue;
    // The very first move is from the origin, even when it is relative.
    let absolute = command === kind || out.length === 1;
    if (absolute && command !== kind) out = kind;
    while (at + count <= tokens.length && !/^[a-zA-Z]$/.test(tokens[at])) {
      const numbers = tokens.slice(at, at + count).map(Number);
      const mapped = numbers.map((value, index) => {
        if (kind === "A" && index < 5) return index === 0 ? value * scaleX : index === 1 ? value * scaleY : value;
        const vertical = kind === "V" || (kind !== "H" && (kind === "A" ? index === 6 : index % 2 === 1));
        const origin = absolute ? (vertical ? top : left) : 0;
        return (value - origin) * (vertical ? scaleY : scaleX);
      });
      out += `${mapped.map(round).join(" ")} `;
      at += count;
      if (absolute && command !== kind) {
        absolute = false;
        out += "l";
      }
    }
  }
  return out;
}
