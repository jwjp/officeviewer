// Turns the equations of Word into MathML. Word files and RTF use the same
// elements under the same names, so both are read into plain nodes first:
// { name, text, children, look }. `text` is the text of a run or the value of
// a property, `look` is CSS for a run.

const escape = (text) => text.replace(/[&<>"]/g, (sign) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[sign]);
const child = (node, name) => node?.children.find((entry) => entry.name === name);
const property = (node, name) => child(child(node, `${node.name}Pr`), name);
const isOn = (entry) => Boolean(entry) && !/^(0|off|false)$/i.test(entry.text.trim());
const signOf = (node, name, usual) => property(node, name)?.text.trim() ?? usual;
const row = (inside) => `<mrow>${inside}</mrow>`;
const operator = (sign, extra = "") => `<mo${extra}>${escape(sign)}</mo>`;

// The marks over a letter, as signs that can stand alone.
const ACCENTS = { "\u0300": "`", "\u0301": "´", "\u0302": "^", "\u0303": "~", "\u0306": "˘", "\u0307": "˙", "\u0308": "¨", "\u030a": "˚", "\u030b": "˝", "\u030c": "ˇ", "\u20d6": "←", "\u20d7": "→", "\u20d0": "↼", "\u20d1": "⇀", "\u20db": "⋯", "\u20e1": "↔" };
const LINES = { "\u0304": 1, "\u0305": 1, "\u00af": 1, "\u203e": 1, "\u033f": 2, "\u0333": 2 };
const WIDE = new Set(["^", "~", "→", "←", "↼", "⇀", "↔"]);
const INTEGRALS = /[\u222b-\u2233\u2a0c-\u2a1c]/;

// The first letter of each run of letters in the mathematical alphabets, and
// the letters Unicode had already put elsewhere.
const ALPHABETS = {
  script: [0x1d49c, 0x1d4b6, { B: "ℬ", E: "ℰ", F: "ℱ", H: "ℋ", I: "ℐ", L: "ℒ", M: "ℳ", R: "ℛ", e: "ℯ", g: "ℊ", o: "ℴ" }],
  fraktur: [0x1d504, 0x1d51e, { C: "ℭ", H: "ℌ", I: "ℑ", R: "ℜ", Z: "ℨ" }],
  "double-struck": [0x1d538, 0x1d552, { C: "ℂ", H: "ℍ", N: "ℕ", P: "ℙ", Q: "ℚ", R: "ℝ", Z: "ℤ" }],
  "sans-serif": [0x1d5a0, 0x1d5ba, {}],
  monospace: [0x1d670, 0x1d68a, {}],
};

function inAlphabet(letter, name) {
  const [upper, lower, others] = ALPHABETS[name] ?? [];
  if (!upper || !/^[A-Za-z]$/.test(letter)) return letter;
  if (others[letter]) return others[letter];
  const code = letter.charCodeAt(0);
  return String.fromCodePoint(code < 97 ? upper + code - 65 : lower + code - 97);
}

const styled = (css) => (css ? ` style="${escape(css)}"` : "");

/** One run of text as letters, numbers and signs. */
function run(node) {
  const text = node.text;
  const style = property(node, "sty")?.text ?? "i";
  const css = [node.look, style.includes("b") ? "font-weight: bold" : ""].filter(Boolean).join("; ");
  if (isOn(property(node, "nor"))) return text ? `<mtext${styled(css)}>${escape(text.replace(/ /g, "\u00a0"))}</mtext>` : "";
  const upright = style === "p" || style === "b";
  const alphabet = property(node, "scr")?.text;
  let out = "";
  for (const [part, number, space, letters] of text.matchAll(/(\d+(?:[.,]\d+)*)|([\s\u2000-\u200a]+)|((?:\p{L}\p{M}*)+|[∂∇∞∅ℏ…⋯%°])|./gsu)) {
    if (number) out += `<mn${styled(css)}>${part}</mn>`;
    // Word gives its signs their room itself; a typed space is a real one.
    else if (space) out += `<mtext>${"\u00a0".repeat(part.length)}</mtext>`;
    else if (letters && /[\u1100-\u11ff\u3040-\u30ff\u3130-\u318f\u3400-\u9fff\uac00-\ud7a3]/.test(part)) out += `<mtext${styled(css)}>${part}</mtext>`;
    else if (letters && upright && !alphabet) out += `<mi mathvariant="normal"${styled(css)}>${part}</mi>`;
    else if (letters) for (const [letter] of part.matchAll(/\P{M}\p{M}*/gu)) out += `<mi${styled(css)}>${inAlphabet(letter, alphabet)}</mi>`;
    // Only the brackets of a delimiter grow. Typed ones keep their size.
    else out += operator({ "-": "−", "*": "∗" }[part] ?? part, ` stretchy="false"${/[|‖/]/.test(part) ? ' lspace="0" rspace="0"' : ""}${styled(css)}`);
  }
  return out;
}

const inside = (node) => (node ? node.children.map(convert).join("") : "");
const part = (node, name) => row(inside(child(node, name)));

/** Splits an equation at its "&" signs, which mark what stands under what. */
function aligned(node) {
  const groups = [[]];
  for (const entry of node?.children ?? []) {
    if (entry.name !== "r" || isOn(property(entry, "lit")) || !entry.text.includes("&")) {
      groups.at(-1).push(entry);
      continue;
    }
    entry.text.split("&").forEach((text, index) => {
      if (index) groups.push([]);
      if (text) groups.at(-1).push({ ...entry, text });
    });
  }
  return groups.map((group) => group.map(convert).join(""));
}

const cell = (content, align = "center", gap = "0") => `<mtd style="text-align: ${align}; padding: 0.15em ${gap}">${content}</mtd>`;
const table = (rows, extra = "") => `<mtable${extra}>${rows.map((cells) => `<mtr>${cells.join("")}</mtr>`).join("")}</mtable>`;

function equations(lines) {
  const rows = lines.map(aligned);
  const columns = Math.max(...rows.map((groups) => groups.length));
  if (columns === 1) return table(rows.map(([content]) => [cell(content, "left")]), ' displaystyle="true"');
  return table(rows.map((groups) => Array.from({ length: columns }, (_, at) => cell(groups[at] ?? "", at % 2 ? "left" : "right"))), ' displaystyle="true"');
}

/** Puts `sign` over or under the base, as wide as the base when it can be. */
function over(base, sign, { below = false, wide = true, accent = true } = {}) {
  const name = below ? "munder" : "mover";
  return `<${name}${accent ? ` ${below ? "accentunder" : "accent"}="true"` : ""}>${row(base)}${operator(sign, ` stretchy="${wide}"`)}</${name}>`;
}

const ruled = (base, side, count = 1) => `<mrow style="border-${side}: ${count === 1 ? "0.06em solid" : "0.2em double"}; padding-${side}: 0.1em">${base}</mrow>`;

const BUILDERS = {
  r: run,
  acc(node) {
    const sign = signOf(node, "chr", "\u0302");
    if (LINES[sign]) return ruled(inside(child(node, "e")), "top", LINES[sign]);
    const shown = ACCENTS[sign] ?? sign;
    return over(inside(child(node, "e")), shown, { wide: WIDE.has(shown) });
  },
  bar: (node) => ruled(inside(child(node, "e")), signOf(node, "pos", "bot") === "top" ? "top" : "bottom"),
  box: (node) => part(node, "e"),
  borderBox(node) {
    const css = ["Top", "Bottom", "Left", "Right"].filter((side) => !isOn(property(node, `hide${side}`)))
      .map((side) => `border-${side.toLowerCase()}: 0.06em solid`);
    const strikes = Object.entries({ strikeH: "to bottom", strikeV: "to right", strikeBLTR: "to bottom right", strikeTLBR: "to top right" })
      .filter(([name]) => isOn(property(node, name)))
      .map(([, way]) => `linear-gradient(${way}, transparent calc(50% - 0.5px), currentcolor calc(50% - 0.5px), currentcolor calc(50% + 0.5px), transparent calc(50% + 0.5px))`);
    if (strikes.length) css.push(`background: ${strikes.join(", ")}`);
    return `<mrow style="${css.join("; ")}; padding: 0.15em">${inside(child(node, "e"))}</mrow>`;
  },
  d(node) {
    const grows = !property(node, "grow") || isOn(property(node, "grow"));
    const bracket = (sign, form) => (sign ? operator(sign, ` form="${form}" fence="true" stretchy="${grows}"`) : "");
    const between = operator(signOf(node, "sepChr", "|"), ` form="infix" separator="true" stretchy="${grows}"`);
    const entries = node.children.filter((entry) => entry.name === "e").map((entry) => row(inside(entry)));
    return row(bracket(signOf(node, "begChr", "("), "prefix") + entries.join(between) + bracket(signOf(node, "endChr", ")"), "postfix"));
  },
  eqArr: (node) => equations(node.children.filter((entry) => entry.name === "e")),
  f(node) {
    const type = signOf(node, "type", "bar");
    const [above, below] = [part(node, "num"), part(node, "den")];
    if (type === "lin") return row(above + operator("/", ' stretchy="false" lspace="0" rspace="0"') + below);
    if (type === "skw") return row(`<msup><mrow></mrow>${above}</msup>${operator("⁄", ' stretchy="false" lspace="0" rspace="0"')}<msub><mrow></mrow>${below}</msub>`);
    return `<mfrac${type === "noBar" ? ' linethickness="0"' : ""}>${above}${below}</mfrac>`;
  },
  func(node) {
    const bracketed = child(node, "e")?.children.find((entry) => entry.name !== "ePr")?.name === "d";
    return row(`${part(node, "fName")}${bracketed ? "" : '<mspace width="0.17em"></mspace>'}${part(node, "e")}`);
  },
  groupChr: (node) => over(inside(child(node, "e")), signOf(node, "chr", "\u23df"), { below: signOf(node, "pos", "bot") !== "top" }),
  limLow: (node) => `<munder>${part(node, "e")}${part(node, "lim")}</munder>`,
  limUpp: (node) => `<mover>${part(node, "e")}${part(node, "lim")}</mover>`,
  m(node) {
    const aligns = (child(child(node, "mPr"), "mcs")?.children ?? []).flatMap((column) => {
      const props = child(column, "mcPr");
      return Array(Math.min(64, Math.max(1, Number(child(props, "count")?.text) || 1))).fill(child(props, "mcJc")?.text ?? "center");
    });
    return table(node.children.filter((entry) => entry.name === "mr").map((line) =>
      line.children.filter((entry) => entry.name === "e").map((entry, index) => cell(inside(entry), /^(left|right)$/.exec(aligns[index])?.[0], "0.4em"))));
  },
  nary(node) {
    // An empty sign is a sign too: only a missing one means the integral.
    const sign = signOf(node, "chr", "∫");
    const around = signOf(node, "limLoc", INTEGRALS.test(sign) ? "subSup" : "undOvr") === "undOvr";
    const below = isOn(property(node, "subHide")) ? "" : inside(child(node, "sub"));
    const above = isOn(property(node, "supHide")) ? "" : inside(child(node, "sup"));
    const base = operator(sign, ' largeop="true" movablelimits="false" stretchy="false"');
    const [low, high] = around ? ["under", "over"] : ["sub", "sup"];
    const signed = below && above ? `<m${low}${high}>${base}${row(below)}${row(above)}</m${low}${high}>`
      : below ? `<m${low}>${base}${row(below)}</m${low}>` : above ? `<m${high}>${base}${row(above)}</m${high}>` : base;
    return row(signed + part(node, "e"));
  },
  phant(node) {
    const none = ["Wid", "Asc", "Desc"].filter((side) => isOn(property(node, `zero${side}`)))
      .map((side) => ({ Wid: ' width="0"', Asc: ' height="0"', Desc: ' depth="0"' })[side]).join("");
    const shown = !property(node, "show") || isOn(property(node, "show"));
    const content = shown ? part(node, "e") : `<mphantom>${inside(child(node, "e"))}</mphantom>`;
    return none ? `<mpadded${none}>${content}</mpadded>` : content;
  },
  rad(node) {
    const degree = isOn(property(node, "degHide")) ? "" : inside(child(node, "deg"));
    return degree ? `<mroot>${part(node, "e")}${row(degree)}</mroot>` : `<msqrt>${inside(child(node, "e"))}</msqrt>`;
  },
  sPre: (node) => `<mmultiscripts>${part(node, "e")}<mprescripts></mprescripts>${part(node, "sub")}${part(node, "sup")}</mmultiscripts>`,
  sSub: (node) => `<msub>${part(node, "e")}${part(node, "sub")}</msub>`,
  sSubSup: (node) => `<msubsup>${part(node, "e")}${part(node, "sub")}${part(node, "sup")}</msubsup>`,
  sSup: (node) => `<msup>${part(node, "e")}${part(node, "sup")}</msup>`,
};

function convert(node) {
  if (Object.hasOwn(BUILDERS, node.name)) return BUILDERS[node.name](node);
  // Settings say how, not what. Anything unknown gives what it holds.
  return /Pr$/.test(node.name) ? "" : inside(node);
}

/**
 * MathML for an equation. `block` is the alignment of an equation with a line
 * of its own, and null for one in the middle of text.
 */
export function mathToMarkup(node, { block = null, size = "" } = {}) {
  const lines = [[]];
  for (const entry of node.children) {
    if (entry.name === "br") lines.push([]);
    else lines.at(-1).push(entry);
  }
  const content = lines.length > 1 ? equations(lines.map((children) => ({ children }))) : aligned({ children: lines[0] }).join("");
  const side = { left: "left", right: "right" }[block];
  const css = [size && `font-size: ${size}`, side && `text-align: ${side}`].filter(Boolean).join("; ");
  return `<math${block ? ' display="block"' : ""}${styled(css)}>${row(content)}</math>`;
}
