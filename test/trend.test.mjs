import assert from "node:assert/strict";
import { test } from "node:test";
import { chartToSvg } from "../web/frame/chart.js";
import { errorRange, trendOf } from "../web/frame/trend.js";

const near = (value, wanted, off = 1e-6) => assert.ok(Math.abs(value - wanted) <= off * Math.max(1, Math.abs(wanted)), `${value} is not ${wanted}`);
const points = (xs, rule) => xs.map((x) => [x, rule(x)]);
const five = [1, 2, 3, 4, 5];

test("trends find the rule the points were made with", () => {
  const rules = {
    linear: [(x) => 2 * x - 3, "y = 2x − 3"],
    poly: [(x) => x * x - 4 * x + 1, "y = x² − 4x + 1"],
    exp: [(x) => 2 * Math.exp(0.5 * x), "y = 2e^(0.5x)"],
    power: [(x) => 3 * x ** 1.5, "y = 3x^1.5"],
    log: [(x) => 4 * Math.log(x) - 1, "y = 4 ln(x) − 1"],
  };
  for (const [type, [rule, text]] of Object.entries(rules)) {
    const trend = trendOf(points(five, rule), { type });
    near(trend.at(7), rule(7));
    near(trend.closeness, 1);
    assert.equal(trend.text, text);
  }
  // Known example: 1, 3, 2, 5 has the slope 1.1, the start 0 and R² 0.6914.
  const known = trendOf([[1, 1], [2, 3], [3, 2], [4, 5]]);
  near(known.at(0), 0, 1e-9);
  near(known.at(10), 11);
  near(known.closeness, 0.6914285714);
});

test("trends of dates, with a fixed start and with a moving average", () => {
  const cubic = (x) => (x - 45000) ** 3 / 100 + 5;
  near(trendOf(points([44990, 44995, 45000, 45005, 45010], cubic), { type: "poly", order: 3 }).at(45003), cubic(45003), 1e-5);
  const fixed = trendOf([[1, 3], [2, 5]], { intercept: 0 });
  near(fixed.at(0), 0);
  near(fixed.at(1), 2.6);
  assert.deepEqual(trendOf(points(five, (x) => x * 2), { type: "movingAvg", period: 3 }).path, [[3, 4], [4, 6], [5, 8]]);
});

test("impossible trends are left out", () => {
  assert.equal(trendOf([[1, 1]]), null);
  assert.equal(trendOf([[1, 1], [1, 2]]), null);
  assert.equal(trendOf([[1, 1], [2, -1]], { type: "exp" }), null);
  assert.equal(trendOf([[0, 1], [2, 1]], { type: "log" }), null);
  assert.equal(trendOf([[1, 1], [2, 2]], { type: "poly", order: 3 }), null);
  assert.equal(trendOf([[1, 1]], { type: "movingAvg", period: 2 }), null);
});

test("error bars", () => {
  const values = [2, 4, null, 6];
  assert.deepEqual(errorRange(values, 1, { kind: "fixed", value: 1 }), [3, 5]);
  assert.deepEqual(errorRange(values, 3, { kind: "percent", value: 50, minus: false }), [6, 9]);
  assert.deepEqual(errorRange(values, 0, { kind: "deviation", value: 1 }), [0, 4]);
  assert.deepEqual(errorRange(values, 0, { kind: "deviation", value: 1, fromMean: true }), [2, 6]);
  assert.deepEqual(errorRange(values, 1, { kind: "custom", more: [0, 1, 0, 0], less: [3] }), [1, 5]);
  assert.equal(errorRange(values, 2, { kind: "fixed", value: 1 }), null);
  assert.equal(errorRange(values, 1, { kind: "custom" }), null);
});

test("charts draw trends and error bars and make room for them", () => {
  const base = { name: "S", values: [1, 2, 4], xs: [1, 2, 3], categories: ["a", "b", "c"] };
  const extra = { trends: [{ type: "linear", forward: 1, equation: true, square: true }], errors: [{ axis: "y", kind: "fixed", value: 10, line: { color: "#123456" } }] };
  for (const kind of ["bar", "line", "area", "scatter", "bubble"]) {
    for (const horizontal of kind === "bar" ? [false, true] : [false]) {
      const draw = (more) => chartToSvg({ legend: { side: "b" }, groups: [{ kind, horizontal, series: [structuredClone({ ...base, ...more })] }] }, 400, 300);
      const svg = draw(extra);
      assert.match(svg, /R² = 0\.9643/, kind);
      assert.match(svg, /y = 1\.5x − 0\.66667/);
      assert.match(svg, />Linear \(S\)</);
      assert.match(svg, /stroke="#123456"/);
      // The axis reaches 14 instead of 4.
      assert.match(svg, />15</, `${kind} ${horizontal}`);
      assert.doesNotMatch(svg, /NaN|Infinity|undefined/, kind);
      assert.doesNotMatch(draw({}), /Linear|>15</);
    }
  }
  const pie = chartToSvg({ groups: [{ kind: "pie", series: [structuredClone({ ...base, ...extra })] }] }, 400, 300);
  assert.doesNotMatch(pie, /R²/);
});
