import assert from "node:assert/strict";
import { test } from "node:test";
import { mathToMarkup } from "../web/frame/math.js";
import { readRtf } from "../web/frame/rtf-reader.js";

const node = (name, ...children) => ({ name, text: typeof children[0] === "string" ? children.shift() : "", children });
const run = (text, ...props) => node("r", text, node("rPr", ...props));
const show = (...children) => mathToMarkup(node("oMath", ...children));

test("runs become letters, numbers and signs", () => {
  assert.match(show(run("2x-1")), /<mn>2<\/mn><mi>x<\/mi><mo stretchy="false">−<\/mo><mn>1<\/mn>/);
  assert.match(show(run("sin", node("sty", "p"))), /<mi mathvariant="normal">sin<\/mi>/);
  assert.match(show(run("R", node("scr", "double-struck"))), /<mi>ℝ<\/mi>/);
  assert.match(show(run("if a", node("nor"))), /<mtext>if\u00a0a<\/mtext>/);
  assert.match(show(run('<img src="x">')), /&lt;<\/mo>.*&quot;<\/mo>/);
  assert.doesNotMatch(show(run('<img src="x">')), /<img/);
});

test("sums, integrals and brackets follow their settings", () => {
  const nary = (...props) => show(node("nary", node("naryPr", ...props), node("sub", run("a")), node("sup", run("b")), node("e", run("x"))));
  assert.match(nary(), /<msubsup><mo[^>]*>∫<\/mo>/);
  assert.match(nary(node("chr", "∑")), /<munderover><mo[^>]*>∑<\/mo>/);
  assert.match(nary(node("chr", "∑"), node("supHide")), /<munder><mo[^>]*>∑/);
  assert.match(nary(node("chr", "∑"), node("supHide", "0")), /<munderover>/);
  const brackets = show(node("d", node("dPr", node("begChr", "{"), node("endChr")), node("e", run("x")), node("e", run("y"))));
  assert.match(brackets, /form="prefix"[^>]*>\{<\/mo>.*form="infix"[^>]*>\|<\/mo>/);
  assert.doesNotMatch(brackets, /postfix/);
});

test("equations line up at their signs", () => {
  const markup = show(node("eqArr", node("e", run("x&=1")), node("e", run("yy&=2"))));
  assert.equal(markup.match(/<mtd /g).length, 4);
  assert.doesNotMatch(markup, /&amp;/);
});

test("RTF gives the same equation", () => {
  const source = String.raw`{\rtf1 a{\mmath{\*\moMathPara{\*\moMathParaPr{\mjc left}}{\*\moMath{\mf{\mfPr{\mtype bar}{\mctrlPr\f1 }}{\mnum{\i {\mr\mscr0\msty2 x}}}{\mden{\mr\mscr0\msty0 2}}}}}{\mmathPict no}}b\par}`;
  const { runs } = readRtf(new TextEncoder().encode(source)).sections[0].blocks[0];
  assert.deepEqual(runs.map((entry) => entry.text ?? "math"), ["a", "math", "b"]);
  assert.equal(runs[1].own.children[0].children[0].text, "left");
  assert.match(mathToMarkup(runs[1].math), /<mfrac><mrow><mi>x<\/mi><\/mrow><mrow><mn>2<\/mn><\/mrow><\/mfrac>/);
});
