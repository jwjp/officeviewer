// Reads RTF into sections, paragraphs, tables and runs. Lengths are twips
// (1/20 pt), as in the file. Drawing the result is up to rtf-entry.js.

import { CHARSETS, decoderFor } from "./codepages.js";

const DOUBLE_BYTE = new Set([932, 936, 949, 950]);
const MAX_DEPTH = 1000;

const CHARACTERS = { emdash: "—", endash: "–", emspace: "\u2003", enspace: "\u2002", qmspace: "\u2005", bullet: "•", lquote: "‘", rquote: "’", ldblquote: "“", rdblquote: "”", ltrmark: "\u200e", rtlmark: "\u200f", zwj: "\u200d", zwnj: "\u200c", zwbo: "\u200b" };
const SYMBOLS = { "~": "\u00a0", _: "\u2011", "-": "\u00ad" };

// Destinations whose text is not part of the document.
const SKIPPED = new Set(("info pntxta pntxtb nonshppict shprslt objdata objclass objname atnid atntime atnref atnicn atrfstart atrfend atnparent " +
  "themedata colorschememapping latentstyles datastore generator xmlnstbl rsidtbl pgdsctbl wgrffmtfilter userprops filetbl revtbl listpicture " +
  "ftnsep ftnsepc ftncn aftnsep aftnsepc aftncn template passwordhash docvar formfield datafield picprop blipuid bkmkend xe tc tcl rxe txe private do " +
  "panose falt fontemb fontfile mmathPr mctrlPr mmathPict " +
  "levelnumbers listname liststylename background keywords oleclsid htmltag mhtmltag nextfile fchars lchars").split(" "));
const STORIES = { header: "header", headerl: "headerl", headerr: "headerr", headerf: "headerf", footer: "footer", footerl: "footerl", footerr: "footerr", footerf: "footerf" };

// Switches: a missing number means on.
const SWITCHES = { b: "bold", i: "italic", strike: "strike", striked: "strike", caps: "caps", scaps: "smallCaps", v: "hidden", deleted: "hidden", outl: "outline", shad: "shadow", rtlch: null };
const UNDERLINES = { ul: "solid", uld: "dotted", uldash: "dashed", uldashd: "dashed", uldashdd: "dashed", uldb: "double", ulth: "solid", ulw: "solid", ulwave: "wavy", ulhwave: "wavy", ululdbwave: "wavy" };
const PARAGRAPH = { li: "left", ri: "right", fi: "first", sb: "before", sa: "after", sl: "line", slmult: "lineMultiple", outlinelevel: "outline", ls: "list", ilvl: "level", s: "style", cbpat: "back", cfpat: "fore", shading: "shading" };
const ALIGN = { ql: "left", qr: "right", qc: "center", qj: "justify", qd: "justify" };
const TABS = { tqr: "right", tqc: "center", tqdec: "right" };
const LINES = { brdrs: "solid", brdrth: "solid", brdrsh: "solid", brdrhair: "solid", brdrdot: "dotted", brdrdash: "dashed", brdrdashsm: "dashed", brdrdashd: "dashed", brdrdashdd: "dashed", brdrdb: "double", brdrtriple: "double", brdrwavy: "solid", brdrwavydb: "double", brdrinset: "inset", brdroutset: "outset", brdrnone: "none", brdrnil: "none", brdrtbl: "none" };
const SIDES = { t: "top", b: "bottom", l: "left", r: "right" };
const PAGE = { paperw: "width", paperh: "height", margl: "left", margr: "right", margt: "top", margb: "bottom", gutter: "gutter" };
const SECTION = { pgwsxn: "width", pghsxn: "height", marglsxn: "left", margrsxn: "right", margtsxn: "top", margbsxn: "bottom", guttersxn: "gutter", headery: "headerAt", footery: "footerAt", pgnstarts: "start" };
const NUMBERS = { pgndec: "1", pgnucrm: "I", pgnlcrm: "i", pgnucltr: "A", pgnlcltr: "a" };
const PICTURES = { pngblip: "png", jpegblip: "jpeg", emfblip: "emf", wmetafile: "wmf", dibitmap: "dib", macpict: "pict" };

/** One flow of text: the body, a header, a note, a text box. */
class Story {
  constructor() {
    this.blocks = [];
    this.runs = [];
    this.levels = [];
  }

  level(number) {
    while (this.levels.length < number) this.levels.push({ blocks: [], cells: [], rows: [] });
    return this.levels[number - 1];
  }

  /** Ends the tables deeper than `level`. */
  close(level) {
    while (this.levels.length > level) {
      const { rows, cells, blocks } = this.levels.pop();
      const target = this.levels.length ? this.levels.at(-1).blocks : this.blocks;
      if (rows.length) target.push({ rows });
      for (const cell of cells) target.push(...cell.blocks);
      target.push(...blocks);
    }
  }

  endParagraph(props, end) {
    const level = levelOf(props);
    this.close(level);
    const target = level ? this.level(level).blocks : this.blocks;
    target.push({ props, end, runs: this.runs });
    this.runs = [];
  }

  endCell(level, props, end) {
    this.endParagraph({ ...props, table: true, depth: level }, end);
    const { blocks, cells } = this.level(level);
    cells.push({ blocks: blocks.splice(0) });
  }

  endRow(level, row) {
    this.close(level);
    const { cells, rows } = this.level(level);
    if (cells.length) rows.push({ ...row, cells: cells.splice(0).map((cell, index) => ({ ...row.cells[index], ...cell })) });
  }

  finish(props, end) {
    if (this.runs.length) this.endParagraph(props, end);
    this.close(0);
    return this.blocks;
  }
}

const levelOf = (props) => props.depth || (props.table ? 1 : 0);
const newRow = () => ({ cells: [], next: {}, borders: {}, padding: {} });

class RtfReader {
  constructor(bytes) {
    this.bytes = bytes;
    this.codepage = 1252;
    this.fonts = new Map();
    this.colors = [];
    this.styles = new Map();
    this.lists = new Map();
    this.overrides = new Map();
    this.page = { width: 12240, height: 15840, left: 1800, right: 1800, top: 1440, bottom: 1440, gutter: 0, headerAt: 720, footerAt: 720 };
    this.tabDistance = 720;
    this.defaultFont = 0;
    this.sections = [];
    this.buffer = [];
    this.skip = 0;
    this.decoders = new Map();
  }

  read() {
    this.body = new Story();
    this.section = { page: null, headers: {}, blocks: this.body.blocks };
    this.sections.push(this.section);
    this.state = { dest: "text", story: this.body, char: {}, para: {}, uc: 1, row: null, end: null };
    this.stack = [];
    this.scan();
    this.flush();
    while (this.stack.length) this.closeGroup();
    this.body.finish(this.state.para, this.state.char);
    for (const section of this.sections) section.page ??= { ...this.page };
    return this;
  }

  scan() {
    const { bytes } = this;
    let at = 0;
    while (at < bytes.length) {
      const byte = bytes[at];
      if (byte === 0x5c) at = this.control(at + 1);
      else if (byte === 0x7b) {
        this.flush();
        if (this.stack.length > MAX_DEPTH) throw new Error("Too many nested groups");
        this.stack.push(this.state);
        this.state = { ...this.state, end: null, starred: false, ownChar: false, ownPara: false };
        this.skip = 0;
        this.fresh = true;
        at += 1;
      } else if (byte === 0x7d) {
        this.flush();
        this.skip = 0;
        at += 1;
        if (this.stack.length) this.closeGroup();
        // Anything after the document is not part of it.
        if (!this.stack.length) return;
      } else if (this.state.dest === "pict") {
        const from = at;
        while (at < bytes.length && bytes[at] !== 0x5c && bytes[at] !== 0x7b && bytes[at] !== 0x7d) at += 1;
        this.state.picture.hex.push([from, at]);
      } else {
        if (byte !== 0x0d && byte !== 0x0a && byte !== 0) at = this.plain(at);
        at += 1;
      }
    }
  }

  /** A byte of text. Returns the position of the last byte used. */
  plain(at) {
    if (this.skip > 0) {
      this.skip -= 1;
      return at;
    }
    if (this.state.dest === "skip") return at;
    this.buffer.push(this.bytes[at]);
    // The second half of a character can look like a brace or a backslash.
    if (this.bytes[at] >= 0x81 && at + 1 < this.bytes.length && DOUBLE_BYTE.has(this.pageOf()) && this.bytes[at + 1] >= 0x40) {
      this.buffer.push(this.bytes[at + 1]);
      return at + 1;
    }
    return at;
  }

  control(at) {
    const { bytes } = this;
    const code = bytes[at];
    const letter = (value) => (value >= 97 && value <= 122) || (value >= 65 && value <= 90);
    if (code === undefined) return at;
    if (!letter(code)) {
      if (code === 0x27) {
        const value = Number.parseInt(String.fromCharCode(bytes[at + 1], bytes[at + 2]), 16);
        if (this.skip > 0) this.skip -= 1;
        else if (!Number.isNaN(value) && this.state.dest !== "skip") this.buffer.push(value);
        return at + 3;
      }
      const sign = String.fromCharCode(code);
      // Only the start of a group can mark it as one to ignore.
      if (sign === "*") this.state.starred = this.fresh;
      else if (this.skip > 0) this.skip -= 1;
      else if (sign === "\\" || sign === "{" || sign === "}") this.buffer.push(code);
      else if (sign === "\r" || sign === "\n") this.word("par", null);
      else if (SYMBOLS[sign]) this.character(SYMBOLS[sign]);
      return at + 1;
    }
    let end = at;
    while (letter(bytes[end])) end += 1;
    const word = String.fromCharCode(...bytes.subarray(at, Math.min(end, at + 40)));
    let value = null;
    const digits = end;
    if (bytes[end] === 0x2d) end += 1;
    while (bytes[end] >= 48 && bytes[end] <= 57) end += 1;
    if (end > digits) value = Number(String.fromCharCode(...bytes.subarray(digits, Math.min(end, digits + 12)))) || 0;
    if (bytes[end] === 0x20) end += 1;
    if (word === "bin") {
      const size = Math.max(0, value ?? 0);
      if (this.state.dest === "pict") this.state.picture.binary = bytes.subarray(end, end + size);
      return end + size;
    }
    if (this.skip > 0 && word !== "u") this.skip -= 1;
    else this.word(word, value);
    return end;
  }

  closeGroup() {
    const ended = this.state;
    ended.end?.();
    this.state = this.stack.pop();
  }

  // Text

  pageOf() {
    const { char, dest } = this.state;
    if (dest === "fonttbl") return this.font?.codepage ?? this.codepage;
    const font = this.fonts.get(char.script === "dbch" ? char.eastFont ?? char.font : char.font ?? this.defaultFont);
    return font?.codepage ?? this.codepage;
  }

  decode(bytes, page) {
    if (page === 2) return bytes.map((byte) => String.fromCharCode(byte < 0x20 ? byte : 0xf000 + byte)).join("");
    if (!this.decoders.has(page)) {
      this.decoders.set(page, decoderFor(page));
    }
    const text = this.decoders.get(page).decode(new Uint8Array(bytes));
    // LibreOffice gives its symbol font a Japanese character set but writes Western bytes.
    return page !== 1252 && bytes.length === 1 && text === "\ufffd" ? this.decode(bytes, 1252) : text;
  }

  flush() {
    if (!this.buffer.length) return;
    const bytes = this.buffer;
    this.buffer = [];
    // Numbers in a list's text are places for the numbers of each level.
    this.text(this.decode(bytes, this.state.dest === "leveltext" ? this.codepage : this.pageOf()));
  }

  character(text) {
    this.flush();
    this.text(text);
  }

  text(text) {
    const { state } = this;
    const collect = {
      text: () => this.addRun({ text }),
      fonttbl: () => { if (this.font) this.font.name += text; },
      colortbl: () => {
        for (const sign of text) {
          if (sign !== ";") continue;
          this.colors.push(this.color ?? null);
          this.color = null;
        }
      },
      stylesheet: () => { state.style.name += text; },
      collect: () => {
        state.collected.text += text;
        state.collected.char ??= state.char;
      },
      leveltext: () => { state.listLevel.text += text; },
      math: () => { state.math.text += text; },
    }[state.dest];
    collect?.();
  }

  addRun(run) {
    const { state } = this;
    if (state.dest !== "text" || state.char.hidden) return;
    const { runs } = state.story;
    const last = runs.at(-1);
    if (run.text && last?.text && last.char === state.char && last.link === state.link) {
      last.text += run.text;
      return;
    }
    runs.push({ ...run, char: state.char, link: state.link });
    state.ownChar = false;
  }

  setChar(name, value) {
    const { state } = this;
    if (state.char[name] === value) return;
    if (!state.ownChar) {
      state.char = { ...state.char };
      state.ownChar = true;
    }
    state.char[name] = value;
  }

  setPara(name, value) {
    const { state } = this;
    if (!state.ownPara) {
      state.para = { ...state.para };
      state.ownPara = true;
    }
    state.para[name] = value;
  }

  // Control words

  word(word, value) {
    const { state } = this;
    const { starred } = state;
    state.starred = false;
    this.fresh = false;
    // Unicode text may sit inside a group for readers that do not know it.
    if (state.dest === "skip" && word !== "ud") return;
    if (word === "u") {
      if (this.skip > 0) this.skip = 0;
      this.character(String.fromCharCode((value ?? 63) & 0xffff));
      this.skip = state.uc;
      return;
    }
    this.flush();
    if (state.dest === "math" && this.inMath(word, value)) return;
    if (this.destination(word, value) || this.inTable(word, value) || this.inContext(word, value)) return;
    if (this.formatChar(word, value) || this.formatPara(word, value) || this.formatRow(word, value) || this.formatBorder(word, value) || this.formatSection(word, value)) return;
    // A group that starts with \* and an unknown word is to be ignored.
    if (starred) state.dest = "skip";
  }

  /** Collects the text of this group and hands it over when the group ends. */
  collect(done) {
    const collected = { text: "" };
    Object.assign(this.state, { dest: "collect", collected, end: () => done(collected.text, collected.char) });
  }

  destination(word, value) {
    const { state } = this;
    if (SKIPPED.has(word)) {
      state.dest = "skip";
      return true;
    }
    if (Object.hasOwn(STORIES, word)) {
      const { section } = this;
      this.story((blocks) => { section.headers[word] = blocks; });
      return true;
    }
    const start = {
      fonttbl: () => { state.dest = "fonttbl"; },
      colortbl: () => { state.dest = "colortbl"; },
      stylesheet: () => {
        state.dest = "stylesheet";
        state.style = { name: "" };
      },
      listtable: () => { state.dest = "table"; },
      listoverridetable: () => { state.dest = "table"; },
      upr: () => {
        state.outer = state.dest;
        state.dest = "skip";
      },
      ud: () => { state.dest = state.outer ?? state.dest; },
      field: () => { state.field = { code: "" }; },
      fldinst: () => {
        const { field, story, char } = state;
        this.collect((text, own) => { if (field) this.fieldCode(field, text, story, own ?? char); });
      },
      fldrslt: () => {
        if (state.field?.done) state.dest = "skip";
        else if (state.field?.link) state.link = state.field.link;
      },
      bkmkstart: () => {
        const { story } = state;
        this.collect((name) => story.runs.push({ anchor: name.trim(), char: {} }));
      },
      atnauthor: () => { this.collect((name) => { this.comment = { author: name.trim() }; }); },
      atndate: () => { this.collect((date) => { this.comment = { ...this.comment, date: Number(date) }; }); },
      annotation: () => {
        const { story } = state;
        this.story((blocks) => {
          story.runs.push({ comment: { ...this.comment, blocks }, char: {} });
          this.comment = null;
        });
      },
      footnote: () => {
        const { story, char, link } = state;
        this.story((blocks) => story.runs.push({ note: blocks, char, link }));
      },
      pict: () => {
        const outer = state.dest === "text" ? state : null;
        const picture = { hex: [], scaleX: 100, scaleY: 100, crop: {} };
        const { shapeValue, story, char, link } = state;
        Object.assign(state, {
          dest: "pict",
          picture,
          end: () => {
            this.finishPicture(picture);
            if (shapeValue) shapeValue.picture = picture;
            else if (outer && !char.hidden) story.runs.push({ picture, char, link });
          },
        });
      },
      shp: () => {
        const shape = { props: {}, parts: [], place: {} };
        const { story, char, shape: parent, inGroup } = state;
        Object.assign(state, { shape, inGroup: false, shapeValue: null, end: () => (parent && inGroup ? parent.parts : story.runs).push(parent && inGroup ? shape : { shape, char }) });
        if (state.dest === "text") state.dest = "shape";
      },
      shpgrp: () => {
        // A group is a shape that holds others.
        const group = { props: {}, parts: [], place: state.shape?.place ?? {} };
        const parent = state.shape;
        if (!parent) return;
        Object.assign(state, { shape: group, inGroup: true, end: () => parent.parts.push(group) });
      },
      sn: () => {
        const { property } = state;
        this.collect((name) => { if (property) property.name = name; });
      },
      sp: () => {
        const { shape } = state;
        const property = { name: "", value: { text: "" } };
        Object.assign(state, { property, end: () => { if (shape) shape.props[property.name] = property.value.picture ?? property.value.text; } });
      },
      sv: () => {
        const value = state.property?.value ?? { text: "" };
        Object.assign(state, { dest: "collect", collected: value, shapeValue: value });
      },
      shptxt: () => {
        const { shape } = state;
        this.story((blocks) => { if (shape) shape.blocks = blocks; });
      },
      shpinst: () => {}, shppict: () => {}, nesttableprops: () => {}, object: () => {}, result: () => {}, listtext: () => { state.story.labelled = true; }, pntext: () => { state.story.labelled = true; },
      nonesttables: () => { state.dest = "skip"; },
      pn: () => { state.dest = "skip"; },
      mmath: () => {},
      moMathPara: () => { state.mathPara = { name: "oMathPara", text: "", children: [] }; },
      moMathParaPr: () => { if (state.mathPara) this.mathPart("oMathParaPr", state.mathPara); },
      moMath: () => {
        const { story, char, dest, mathPara: own } = state;
        const math = this.mathPart("oMath", { children: [] });
        state.end = () => { if (dest === "text" && !char.hidden) story.runs.push({ math, own, char }); };
      },
      cs: () => { if (state.dest === "stylesheet") state.style = { name: "" }; },
      ts: () => { if (state.dest === "stylesheet") state.style = { name: "" }; },
      ds: () => { if (state.dest === "stylesheet") state.style = { name: "" }; },
    };
    if (!Object.hasOwn(start, word)) return false;
    start[word](value);
    return true;
  }

  /** A part of an equation. The names are those of Word files with an "m" before them. */
  mathPart(name, parent) {
    const math = { name, text: "", children: [] };
    parent.children.push(math);
    Object.assign(this.state, { dest: "math", math });
    return math;
  }

  inMath(word, value) {
    const { state } = this;
    if (word === "line") {
      state.math.children.push({ name: "br", text: "", children: [] });
      return true;
    }
    if (!/^m[a-zA-Z]+$/.test(word) || SKIPPED.has(word)) return false;
    // The look of a run comes as numbers.
    const set = (name, text) => {
      const own = state.math.children.find((entry) => entry.name === "rPr");
      own?.children.push({ name, text, children: [] });
    };
    if (word === "mscr") set("scr", ["roman", "script", "fraktur", "double-struck", "sans-serif", "monospace"][value] ?? "roman");
    else if (word === "msty") set("sty", ["p", "b", "i", "bi"][value] ?? "i");
    else if (word === "mnor" || word === "mlit") set(word.slice(1), value === 0 ? "0" : "");
    else {
      const math = this.mathPart(word.slice(1), state.math);
      if (word === "mr") {
        math.children.push({ name: "rPr", text: "", children: [] });
        math.char = state.char;
      }
    }
    return true;
  }

  /** Text of its own: a header, a note or the inside of a shape. */
  story(done) {
    const { state } = this;
    const story = new Story();
    Object.assign(state, {
      dest: "text", story, char: {}, para: {}, row: null, link: null, field: null, shape: null, shapeValue: null, ownChar: false, ownPara: false,
      end: () => done(story.finish(state.para, state.char)),
    });
  }

  /** The font, style, colour and list tables. */
  inTable(word, value) {
    const { state } = this;
    if (state.dest === "fonttbl") {
      if (word === "f") {
        this.font = { name: "", codepage: undefined };
        this.fonts.set(value, this.font);
      } else if (word === "fcharset" && this.font) this.font.codepage = value === 2 ? 2 : CHARSETS[value];
      else if (word === "cpg" && this.font) this.font.codepage = value;
      else if (/^f(roman|swiss|modern)$/.test(word) && this.font) this.font.kind = { froman: "serif", fswiss: "sans-serif", fmodern: "monospace" }[word];
      return true;
    }
    if (state.dest === "colortbl") {
      if (["red", "green", "blue"].includes(word)) (this.color ??= { red: 0, green: 0, blue: 0 })[word] = Math.min(255, Math.max(0, value ?? 0));
      return true;
    }
    if (state.dest === "stylesheet") {
      if (word === "s") {
        const style = { name: "" };
        Object.assign(state, { style, end: () => { this.styles.set(value, { name: style.name.replace(/;\s*$/, "").trim(), outline: style.outline }); } });
      } else if (word === "outlinelevel") state.style.outline = value;
      return true;
    }
    if (state.dest === "table" || state.dest === "leveltext") {
      const enter = {
        list: () => { state.list = { levels: [] }; },
        listid: () => {
          if (state.list) this.lists.set(value, state.list);
          if (state.override) state.override.list = value;
        },
        listlevel: () => {
          state.listLevel = { text: "", format: 0, start: 1 };
          state.list?.levels.push(state.listLevel);
        },
        levelnfc: () => { if (state.listLevel) state.listLevel.format = value; },
        levelnfcn: () => { if (state.listLevel) state.listLevel.format = value; },
        levelstartat: () => { if (state.listLevel) state.listLevel.start = value; },
        leveltext: () => { if (state.listLevel) state.dest = "leveltext"; },
        listoverride: () => { state.override = {}; },
        ls: () => { if (state.override) this.overrides.set(value, state.override); },
      };
      if (Object.hasOwn(enter, word)) enter[word]();
      return true;
    }
    return false;
  }

  /** Words inside pictures and shapes. */
  inContext(word, value) {
    const { picture, shape, dest } = this.state;
    if (dest === "pict") {
      if (Object.hasOwn(PICTURES, word)) picture.kind = PICTURES[word];
      const names = { picw: "width", pich: "height", picwgoal: "goalWidth", pichgoal: "goalHeight", picscalex: "scaleX", picscaley: "scaleY" };
      if (Object.hasOwn(names, word)) picture[names[word]] = value;
      if (word.startsWith("piccrop") && SIDES[word[7]]) picture.crop[SIDES[word[7]]] = value;
      return true;
    }
    if (dest === "shape" && shape) {
      const place = { shpleft: "left", shptop: "top", shpright: "right", shpbottom: "bottom", shpwr: "wrap", shpwrk: "side", shpfblwtxt: "behind", shpfhdr: "header" };
      if (Object.hasOwn(place, word)) shape.place[place[word]] = value;
      const from = { shpbxpage: ["across", "page"], shpbxmargin: ["across", "margin"], shpbxcolumn: ["across", "margin"], shpbypage: ["down", "page"], shpbymargin: ["down", "margin"], shpbypara: ["down", "text"] };
      if (Object.hasOwn(from, word)) shape.place[from[word][0]] = from[word][1];
      return true;
    }
    return dest === "collect";
  }

  formatChar(word, value) {
    const { state } = this;
    if (Object.hasOwn(SWITCHES, word)) {
      if (SWITCHES[word]) this.setChar(SWITCHES[word], value !== 0);
      else this.setChar("script", null);
      return true;
    }
    if (Object.hasOwn(UNDERLINES, word)) {
      this.setChar("underline", value === 0 ? null : UNDERLINES[word]);
      return true;
    }
    if (Object.hasOwn(CHARACTERS, word)) {
      this.text(CHARACTERS[word]);
      return true;
    }
    const set = {
      plain: () => {
        state.char = {};
        state.ownChar = true;
      },
      f: () => this.setChar("font", value ?? 0),
      af: () => { if (state.char.script === "dbch") this.setChar("eastFont", value ?? 0); },
      loch: () => this.setChar("script", "loch"), hich: () => this.setChar("script", "hich"), dbch: () => this.setChar("script", "dbch"), ltrch: () => this.setChar("script", null),
      fs: () => this.setChar("size", value ?? 24),
      cf: () => this.setChar("color", value ?? 0),
      cb: () => this.setChar("back", value ?? 0), highlight: () => this.setChar("back", value ?? 0), chcbpat: () => this.setChar("back", value ?? 0),
      ulnone: () => this.setChar("underline", null),
      ulc: () => this.setChar("underlineColor", value ?? 0),
      super: () => this.setChar("shift", value === 0 ? null : "super"), sub: () => this.setChar("shift", value === 0 ? null : "sub"), nosupersub: () => this.setChar("shift", null),
      up: () => this.setChar("raise", value ?? 6), dn: () => this.setChar("raise", -(value ?? 6)),
      expndtw: () => this.setChar("spacing", value ?? 0),
      uc: () => { state.uc = Math.max(0, value ?? 1); },
      tab: () => this.addRun({ tab: true }),
      line: () => this.addRun({ line: true }), lbr: () => this.addRun({ line: true }),
      chpgn: () => this.addRun({ field: "page" }),
      page: () => this.pageBreak(),
      column: () => this.pageBreak("columnBreak"),
    };
    if (!Object.hasOwn(set, word)) return false;
    set[word]();
    return true;
  }

  formatPara(word, value) {
    const { state } = this;
    if (Object.hasOwn(PARAGRAPH, word)) {
      this.setPara(PARAGRAPH[word], value ?? 0);
      return true;
    }
    if (Object.hasOwn(ALIGN, word)) {
      this.setPara("align", ALIGN[word]);
      return true;
    }
    if (Object.hasOwn(TABS, word)) {
      state.tab = { ...state.tab, type: TABS[word] };
      return true;
    }
    if (/^tl(dot|mdot|hyph|ul|th|eq)$/.test(word)) {
      state.tab = { ...state.tab, leader: "." };
      return true;
    }
    const side = /^brdr([tblr])$/.exec(word)?.[1];
    if (side || word === "box") {
      const line = {};
      const names = side ? [SIDES[side]] : Object.values(SIDES);
      this.setPara("borders", { ...state.para.borders, ...Object.fromEntries(names.map((name) => [name, line])) });
      state.border = line;
      return true;
    }
    // Old files place a paragraph anywhere on the page.
    const frame = { posx: ["left"], posnegx: ["left"], posy: ["top"], posnegy: ["top"], absw: ["width"], absh: ["height"], phmrg: ["across", "margin"], phpg: ["across", "page"], phcol: ["across", "margin"], pvmrg: ["down", "margin"], pvpg: ["down", "page"], pvpara: ["down", "text"], posxc: ["align", "center"], posxr: ["align", "right"], posxl: ["align", "left"] };
    if (Object.hasOwn(frame, word)) {
      const [name, fixed] = frame[word];
      this.setPara("frame", { ...state.para.frame, [name]: fixed ?? value ?? 0 });
      return true;
    }
    const set = {
      pard: () => {
        state.para = {};
        state.ownPara = true;
        state.tab = null;
      },
      par: () => state.dest === "text" && state.story.endParagraph(state.para, state.char),
      sect: () => this.newSection(),
      intbl: () => this.setPara("table", true),
      itap: () => this.setPara("depth", value ?? 1),
      cell: () => state.dest === "text" && state.story.endCell(1, state.para, state.char),
      nestcell: () => state.dest === "text" && state.story.endCell(Math.max(2, levelOf(state.para)), state.para, state.char),
      row: () => this.endRow(1),
      nestrow: () => this.endRow(Math.max(2, levelOf(state.para))),
      tx: () => {
        this.setPara("tabs", [...(state.para.tabs ?? []), { at: value ?? 0, type: "left", ...state.tab }]);
        state.tab = null;
      },
      keepn: () => this.setPara("keep", value !== 0),
      pagebb: () => this.setPara("newPage", value !== 0),
      contextualspace: () => this.setPara("contextual", value !== 0),
      rtlpar: () => this.setPara("rtl", true), ltrpar: () => this.setPara("rtl", false),
    };
    if (!Object.hasOwn(set, word)) return false;
    set[word]();
    if (word === "par" || word === "cell" || word === "nestcell") state.ownPara = false;
    if (word === "par" || word === "cell" || word === "nestcell") state.ownChar = false;
    return true;
  }

  endRow(level) {
    const { state } = this;
    if (state.dest !== "text") return;
    const row = state.row ?? this.lastRow ?? newRow();
    this.lastRow = row;
    state.story.endRow(level, row);
  }

  formatRow(word, value) {
    const { state } = this;
    if (word === "trowd") {
      state.row = newRow();
      this.lastRow = state.row;
      return true;
    }
    if (!/^(tr|cl|cellx)/.test(word)) return false;
    const row = state.row ?? (state.row = newRow());
    const { next } = row;
    const border = /^(tr|cl)brdr([tblrhv])$/.exec(word);
    if (border) {
      const line = {};
      const name = { ...SIDES, h: "inside", v: "between" }[border[2]];
      const owner = border[1] === "tr" ? row : next;
      (owner.borders ??= {})[name] = line;
      state.border = line;
      return true;
    }
    const cellPadding = /^clpad([tblr])$/.exec(word);
    // Word has always written the top and left of a cell the wrong way round.
    if (cellPadding) (next.padding ??= {})[{ t: "left", l: "top", b: "bottom", r: "right" }[cellPadding[1]]] = value;
    const rowPadding = /^trpadd([tblr])$/.exec(word);
    if (rowPadding) row.padding[SIDES[rowPadding[1]]] = value;
    const set = {
      cellx: () => {
        row.cells.push({ ...next, right: value ?? 0 });
        row.next = {};
      },
      trleft: () => { row.left = value; }, trgaph: () => { row.gap = value; }, trrh: () => { row.height = value; }, trhdr: () => { row.heading = true; }, trkeep: () => { row.whole = true; },
      trqc: () => { row.align = "center"; }, trqr: () => { row.align = "right"; },
      clmgf: () => { next.across = "first"; }, clmrg: () => { next.across = "more"; },
      clvmgf: () => { next.down = "first"; }, clvmrg: () => { next.down = "more"; },
      clvertalc: () => { next.vertical = "middle"; }, clvertalb: () => { next.vertical = "bottom"; },
      clcbpat: () => { next.back = value; }, clcfpat: () => { next.fore = value; }, clshdng: () => { next.shading = value; },
    };
    set[word]?.();
    return true;
  }

  formatBorder(word, value) {
    const { border } = this.state;
    if (!word.startsWith("brdr") && word !== "brsp") return false;
    if (!border) return true;
    if (Object.hasOwn(LINES, word)) border.style = LINES[word];
    else if (/^brdr(thtn|tnth)/.test(word)) border.style = "double";
    else if (word === "brdremboss" || word === "brdrengrave") border.style = word === "brdremboss" ? "ridge" : "groove";
    else if (word === "brdrdashdotstr") border.style = "dashed";
    else if (word === "brdrw") border.width = value;
    else if (word === "brdrcf") border.color = value;
    else if (word === "brsp") border.space = value;
    return true;
  }

  formatSection(word, value) {
    const { section, state } = this;
    if (Object.hasOwn(PAGE, word)) {
      this.page[PAGE[word]] = Math.abs(value ?? 0);
      return true;
    }
    if (Object.hasOwn(SECTION, word)) {
      (section.page ??= { ...this.page })[SECTION[word]] = Math.abs(value ?? 0);
      return true;
    }
    if (Object.hasOwn(NUMBERS, word)) {
      section.numbers = NUMBERS[word];
      return true;
    }
    const set = {
      ansicpg: () => { this.codepage = value || 1252; },
      mac: () => { this.codepage = 10000; },
      deff: () => { this.defaultFont = value ?? 0; },
      deftab: () => { this.tabDistance = value || 720; },
      facingp: () => { this.facing = true; },
      sectd: () => {
        section.page = { ...this.page };
        section.titlePage = false;
        section.joined = false;
        section.restart = false;
        section.columns = null;
      },
      cols: () => { section.columns = { ...section.columns, count: Math.min(20, value ?? 1) }; },
      colsx: () => { section.columns = { ...section.columns, gap: value ?? 720 }; },
      linebetcol: () => { section.columns = { ...section.columns, line: true }; },
      colno: () => { section.columns = { ...section.columns, at: (value ?? 1) - 1 }; },
      colw: () => this.columnSize("width", value),
      colsr: () => this.columnSize("space", value),
      titlepg: () => { section.titlePage = true; },
      sbknone: () => { section.joined = true; },
      pgnrestart: () => { section.restart = true; },
    };
    if (!Object.hasOwn(set, word)) return false;
    if (state.dest === "text" || word !== "sectd") set[word]();
    return true;
  }

  newSection() {
    const { state } = this;
    if (state.dest !== "text" || state.story !== this.body) return;
    this.body.finish(state.para, state.char);
    this.body.blocks = [];
    this.section.page ??= { ...this.page };
    this.section = { ...this.section, page: { ...this.section.page }, headers: { ...this.section.headers }, restart: false, blocks: this.body.blocks };
    this.sections.push(this.section);
  }

  /** The size of one column, when they are not all the same. */
  columnSize(name, value) {
    const { section } = this;
    const { at = 0, sizes = [] } = section.columns ?? {};
    if (!(at >= 0 && at < 20)) return;
    const next = [...sizes];
    next[at] = { ...next[at], [name]: value ?? 0 };
    section.columns = { ...section.columns, sizes: next };
  }

  pageBreak(kind = "pageBreak") {
    const { state } = this;
    if (state.dest !== "text" || state.story !== this.body || levelOf(state.para)) return;
    if (this.body.runs.length) this.body.endParagraph(state.para, state.char);
    this.body.close(0);
    this.body.blocks.push({ [kind]: true });
    state.ownPara = false;
    state.ownChar = false;
  }

  // Fields and pictures

  fieldCode(field, text, story, char) {
    const code = text.trim();
    const [name = ""] = code.split(/[\s\\]/, 1);
    const kind = name.toUpperCase();
    if (kind === "HYPERLINK") {
      const anchor = /\\l\s+"?([^"\s]+)"?/i.exec(code)?.[1];
      const address = /^\S+\s+(?!\\)"?([^"]+?)"?(?:\s+\\|$)/.exec(code)?.[1];
      field.link = address ? address.replace(/\\\\/g, "\\") : anchor && `#${encodeURIComponent(anchor)}`;
    } else if (kind === "PAGEREF" || kind === "REF") {
      const target = /^\S+\s+"?([^"\s\\]+)/.exec(code)?.[1];
      if (/\\h/i.test(code) && target) field.link = `#${encodeURIComponent(target)}`;
    }
    const known = { PAGE: { field: "page" }, NUMPAGES: { field: "pages" }, SECTIONPAGES: { field: "pages" }, FORMCHECKBOX: { text: "☐" } }[kind];
    const symbol = kind === "SYMBOL" && Number(/^\S+\s+(0x[\da-f]+|\d+)/i.exec(code)?.[1]);
    if (known) story.runs.push({ ...known, char });
    else if (symbol) story.runs.push({ text: String.fromCharCode(symbol < 256 ? 0xf000 + symbol : symbol), char });
    field.done = Boolean(known || symbol);
  }

  finishPicture(picture) {
    if (!picture.binary) {
      const size = picture.hex.reduce((sum, [from, to]) => sum + to - from, 0);
      const out = new Uint8Array(size >> 1);
      let count = 0;
      let high = -1;
      for (const [from, to] of picture.hex) {
        for (let at = from; at < to; at += 1) {
          const code = this.bytes[at];
          const digit = code >= 97 ? code - 87 : code >= 65 ? code - 55 : code - 48;
          if (!(digit >= 0 && digit < 16)) continue;
          if (high < 0) high = digit;
          else {
            out[count++] = high * 16 + digit;
            high = -1;
          }
        }
      }
      picture.binary = out.subarray(0, count);
    }
    delete picture.hex;
  }
}

export const readRtf = (bytes) => new RtfReader(bytes).read();
