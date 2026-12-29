// Trend lines and error bars of charts, in numbers. Drawn by chart.js.

const POWERS = ["", "", "²", "³", "⁴", "⁵", "⁶"];
const average = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;
const say = (value) => String(Number(value.toPrecision(5))).replace("-", "−");

/** Solves a small system of equations, or gives null when it has no single answer. */
function solve(rows) {
  const size = rows.length;
  for (let column = 0; column < size; column += 1) {
    let best = column;
    for (let row = column + 1; row < size; row += 1) if (Math.abs(rows[row][column]) > Math.abs(rows[best][column])) best = row;
    if (Math.abs(rows[best][column]) < 1e-12) return null;
    [rows[column], rows[best]] = [rows[best], rows[column]];
    for (let row = 0; row < size; row += 1) {
      if (row === column) continue;
      const factor = rows[row][column] / rows[column][column];
      for (let at = column; at <= size; at += 1) rows[row][at] -= factor * rows[column][at];
    }
  }
  return rows.map((row, index) => row[size] / row[index]);
}

/** Factors c of y = c0 + c1 x + c2 x² … with the least squares. `fixed` sets c0. */
function fitCurve(points, degree, fixed) {
  const xs = points.map(([x]) => x);
  // Large numbers such as dates are moved close to zero first. A fixed c0 needs the real zero.
  const middle = fixed === undefined ? average(xs) : 0;
  const reach = Math.max(...xs.map((x) => Math.abs(x - middle))) || 1;
  const first = fixed === undefined ? 0 : 1;
  const terms = Array.from({ length: degree + 1 - first }, (_, index) => index + first);
  if (new Set(xs).size < terms.length) return null;
  const rows = terms.map((one) => [
    ...terms.map((two) => points.reduce((sum, [x]) => sum + ((x - middle) / reach) ** (one + two), 0)),
    points.reduce((sum, [x, y]) => sum + ((x - middle) / reach) ** one * (y - (fixed ?? 0)), 0),
  ]);
  const found = solve(rows);
  if (!found) return null;
  const near = first ? [fixed, ...found] : found;
  // The same factors for x itself.
  const factors = Array(degree + 1).fill(0);
  near.forEach((factor, power) => {
    let share = factor / reach ** power;
    for (let to = power; to >= 0; to -= 1) {
      factors[to] += share;
      share *= (-middle * to) / (power - to + 1);
    }
  });
  return { factors, at: (x) => near.reduceRight((sum, factor) => sum * ((x - middle) / reach) + factor, 0) };
}

function closeness(points, at) {
  const mean = average(points.map(([, y]) => y));
  const total = points.reduce((sum, [, y]) => sum + (y - mean) ** 2, 0);
  return total ? 1 - points.reduce((sum, [x, y]) => sum + (y - at(x)) ** 2, 0) / total : 1;
}

function curveText(factors) {
  let text = "";
  for (let power = factors.length - 1; power >= 0; power -= 1) {
    const factor = factors[power];
    if (!factor && (power || text)) continue;
    const sign = factor < 0 ? "−" : "+";
    const size = Math.abs(factor);
    text += `${text ? ` ${sign} ` : factor < 0 ? "−" : ""}${power && Number(size.toPrecision(5)) === 1 ? "" : say(size)}${power ? `x${POWERS[power]}` : ""}`;
  }
  return `y = ${text}`;
}

/**
 * The trend of [x, y] points: { at(x), text, closeness }, or { path } for a
 * moving average. Null when the points do not allow one. `type` is linear, exp,
 * log, power, poly or movingAvg.
 */
export function trendOf(points, { type = "linear", order = 2, period = 2, intercept } = {}) {
  if (type === "movingAvg") {
    const size = Math.max(2, Math.floor(period));
    if (points.length < size) return null;
    return { path: points.slice(size - 1).map(([x], index) => [x, average(points.slice(index, index + size).map(([, y]) => y))]) };
  }
  const usable = points.filter(([x, y]) => (!/log|power/.test(type) || x > 0) && (!/exp|power/.test(type) || y > 0));
  // One point that does not fit makes the whole trend impossible, as in spreadsheets.
  if (usable.length < points.length || points.length < 2) return null;
  const inside = /log|power/.test(type) ? Math.log : (x) => x;
  const outside = /exp|power/.test(type) ? Math.log : (y) => y;
  const straight = points.map(([x, y]) => [inside(x), outside(y)]);
  const fixed = type === "exp" && intercept !== undefined ? (intercept > 0 ? Math.log(intercept) : undefined) : /log|power/.test(type) ? undefined : intercept;
  const curve = fitCurve(straight, type === "poly" ? Math.min(6, Math.max(2, order)) : 1, fixed);
  if (!curve) return null;
  const [start, slope] = curve.factors;
  const text = {
    exp: () => `y = ${say(Math.exp(start))}e^(${say(slope)}x)`,
    power: () => `y = ${say(Math.exp(start))}x^${say(slope)}`,
    log: () => `y = ${say(slope)} ln(x) ${start < 0 ? "−" : "+"} ${say(Math.abs(start))}`,
  }[type]?.() ?? curveText(curve.factors);
  return { at: (x) => (/exp|power/.test(type) ? Math.exp(curve.at(inside(x))) : curve.at(inside(x))), text, closeness: closeness(straight, curve.at) };
}

/**
 * Where the error bar of value `at` starts and ends, or null. `kind` is fixed,
 * percent, deviation (around the average of all values with `fromMean`),
 * standard, variance or custom.
 */
export function errorRange(values, at, { kind, value = 0, plus = true, minus = true, more = [], less = [], fromMean = false }) {
  const own = values[at];
  if (!Number.isFinite(own)) return null;
  const all = values.filter(Number.isFinite);
  const mean = average(all);
  const variance = all.length > 1 ? all.reduce((sum, entry) => sum + (entry - mean) ** 2, 0) / (all.length - 1) : 0;
  const amount = { fixed: value, percent: (Math.abs(own) * value) / 100, deviation: Math.sqrt(variance) * value, standard: Math.sqrt(variance / all.length), variance }[kind];
  // One number stands for all values.
  const listed = (list) => Math.abs((list.length === 1 ? list[0] : list[at]) ?? 0);
  const [up, down] = kind === "custom" ? [listed(more), listed(less)] : [amount, amount];
  if (!Number.isFinite(up) || !Number.isFinite(down) || !(up || down)) return null;
  const middle = kind === "deviation" && fromMean ? mean : own;
  return [minus ? middle - down : middle, plus ? middle + up : middle];
}
