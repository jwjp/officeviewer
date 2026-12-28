// Word stores where its pages ended, but Google Docs and LibreOffice do not.
// Without that, a whole document arrives as one very tall page. This splits
// such pages between paragraphs, table rows, and the lines of long paragraphs
// and rows, repeats the heading rows of tables, fills columns one after the
// other, and puts notes on the page of their mark.
//
// A page holds bands, the <article> elements of its section: stretches of text
// with the same number of columns.

const NO_NOTES = (notes) => notes;

/**
 * How far text that starts at block `from` reaches in `room`: the index after
 * the last block that fits, or `from` when none does and the page is not
 * `fresh`. A block has top, bottom, and optionally `glued` (it must stay with
 * the block after it), `notes` (the height of its notes), `least` (as much of
 * them as has to be on the page of the block), `head` (the room of heading
 * rows that are repeated above it) and `breaks` (it starts a column). `cost`
 * turns the height of notes into the room they take.
 */
export function fill(blocks, from, room, { fresh = true, cost = NO_NOTES, columns = false } = {}) {
  const start = blocks[from].top - (blocks[from].head ?? 0);
  const least = ({ least, notes }) => least ?? notes ?? 0;
  let notes = blocks[from].notes ?? 0;
  if (!fresh && blocks[from].bottom - start + cost(least(blocks[from])) > room) return from;
  for (let index = from + 1; index < blocks.length; index += 1) {
    if (columns && blocks[index].breaks) return index;
    if (blocks[index].bottom - start + cost(notes + least(blocks[index])) <= room) {
      notes += blocks[index].notes ?? 0;
      continue;
    }
    let cut = index;
    while (cut > from + 1 && blocks[cut - 1].glued) cut -= 1;
    if (!blocks[cut - 1].glued) return cut;
    // A page made only of glued blocks has to break somewhere.
    return fresh ? index : from;
  }
  return blocks.length;
}

/** The index of the first block of each page, for text in one column. */
export function pageStarts(blocks, available) {
  const starts = [];
  for (let from = 0; from < blocks.length; from = fill(blocks, from, available)) starts.push(from);
  return starts;
}

const tall = (blocks, [from, to]) => blocks[to - 1].bottom - blocks[from].top + (blocks[from].head ?? 0);
const sumOf = (blocks, name) => blocks.reduce((sum, block) => sum + (block[name] ?? block.notes ?? 0), 0);

/**
 * Where a place in the text of one column is in another column. Columns of
 * different widths have their own blocks, as lines end at other words.
 */
function translate(blocks, index, others) {
  if (blocks === others) return index;
  if (index >= blocks.length) return others.length;
  const { order, offset = 0 } = blocks[index];
  let found = 0;
  others.forEach((block, at) => {
    if (block.order < order || (block.order === order && (block.offset ?? 0) <= offset)) found = at;
  });
  return found;
}

/** `sets` holds the blocks of each column. All are the same when the columns have one width. */
function fillColumns(sets, from, room, fresh) {
  const columns = [];
  let at = from;
  for (const [index, blocks] of sets.entries()) {
    if (index) at = translate(sets[index - 1], at, blocks);
    if (at >= blocks.length) break;
    const to = fill(blocks, at, room, { fresh, cost: () => 0, columns: true });
    if (to === at) break;
    columns.push([at, to]);
    at = to;
  }
  return columns;
}

const isDone = (sets, columns) => columns.length > 0 && columns.at(-1)[1] === sets[columns.length - 1].length;

/** The lowest height at which the rest of the text still fits, so that the columns end together. */
function balance(sets, from, room, best) {
  let low = 0;
  let high = room;
  for (let step = 0; step < 14; step += 1) {
    const middle = (low + high) / 2;
    const columns = fillColumns(sets, from, middle, false);
    if (isDone(sets, columns)) {
      best = columns;
      high = middle;
    } else low = middle;
  }
  return best;
}

/** Notes that wait for a place. A note has the heights of its `units`, which can be on different pages. */
class NoteQueue {
  waiting = [];
  seen = new Set();

  add(blocks) {
    for (const { marks, notes } of blocks) {
      for (const note of marks ?? (notes ? [{ units: [notes] }] : [])) {
        if (note.id !== undefined && this.seen.has(note.id)) continue;
        this.seen.add(note.id);
        this.waiting.push({ ...note, at: 0 });
      }
    }
  }

  /** The height of what fits in `room`, at least one unit. */
  reserve(room) {
    let sum = 0;
    for (const { units, at } of this.waiting) {
      for (const height of units.slice(at)) {
        if (sum && sum + height > room) return sum;
        sum += height;
      }
    }
    return sum;
  }

  /** Takes the units that fit in `room`: { id, from, to }. */
  take(room, atLeastOne = false) {
    const taken = [];
    let left = room;
    let any = !atLeastOne;
    while (this.waiting.length) {
      const note = this.waiting[0];
      const from = note.at;
      while (note.at < note.units.length && (note.units[note.at] <= left + 0.5 || !any)) {
        left -= note.units[note.at];
        note.at += 1;
        any = true;
      }
      if (note.at > from) taken.push({ id: note.id, from, to: note.at });
      if (note.at < note.units.length) break;
      this.waiting.shift();
    }
    return taken;
  }
}

/**
 * Lays out bands of { blocks, columns, sets, balanced, lead } on pages. `lead`
 * is the space above a band that follows another one; `rule` the room of the
 * line above notes; `sets` the blocks of each column when their widths differ.
 * Gives { parts, notes } for each page: parts are { band, columns: [[from, to]] },
 * notes { id, from, to } in units of the note.
 */
export function layoutPages(bands, available, rule = 0) {
  const pages = [];
  const queue = new NoteQueue();
  let page;
  let used;
  let noted;
  const cost = (notes) => (noted + notes ? noted + notes + rule : 0);
  const open = () => {
    page = { parts: [], notes: [] };
    pages.push(page);
    used = 0;
    // What is left of notes comes first, but leaves room for text.
    noted = queue.reserve(available * 0.6);
  };
  const close = () => {
    const room = available - used - rule;
    // On a page that its text makes too tall already, notes stay with their marks.
    page.notes = queue.take(used > available ? Infinity : room, !page.parts.length);
  };
  const next = () => {
    close();
    open();
  };
  open();
  for (const [index, { blocks, columns: count = 1, sets = Array(count).fill(blocks), balanced = false, lead = 0 }] of bands.entries()) {
    let from = 0;
    while (from < sets[0].length) {
      const fresh = !page.parts.length;
      const gap = fresh || from ? 0 : lead;
      const room = available - used - gap;
      const textOf = (columns) => columns.flatMap(([start, end], at) => sets[at].slice(start, end));
      let columns;
      if (count === 1) {
        const to = fill(blocks, from, room, { fresh, cost });
        columns = to > from ? [[from, to]] : [];
      } else {
        // Every column gives up the room of the notes below them all.
        let height = room - cost(0);
        for (let tries = 0; tries < 8; tries += 1) {
          columns = fillColumns(sets, from, height, fresh);
          const left = room - cost(sumOf(textOf(columns), "least"));
          if (height <= left || (fresh && left <= 0)) break;
          height = left;
        }
        if (balanced && isDone(sets, columns)) columns = balance(sets, from, height, columns);
      }
      if (!columns.length) {
        next();
        continue;
      }
      const text = textOf(columns);
      page.parts.push({ band: index, columns });
      used += gap + Math.max(...columns.map((column, at) => tall(sets[at], column)));
      noted += sumOf(text, "notes");
      queue.add(text);
      if (isDone(sets, columns)) break;
      from = translate(sets[columns.length - 1], columns.at(-1)[1], sets[0]);
      next();
    }
  }
  close();
  while (queue.waiting.length) {
    open();
    close();
  }
  return pages;
}

/** Where each line of a paragraph starts: { top, node, offset }, and `count`, the characters before it. */
function linesOf(paragraph) {
  const lines = [];
  let count = 0;
  const range = new Range();
  const topAt = (node, offset) => {
    range.setStart(node, offset);
    range.setEnd(node, offset + 1);
    // Collapsed white space has no box and belongs to the line before it.
    return range.getClientRects()[0]?.top ?? -Infinity;
  };
  const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (!node.length) continue;
    const lastTop = Math.max(topAt(node, 0), topAt(node, node.length - 1));
    let offset = 0;
    for (;;) {
      // Mixed font sizes on one line start at slightly different heights.
      const next = (lines.at(-1)?.top ?? -Infinity) + 6;
      if (lastTop <= next) break;
      let low = offset;
      let high = node.length - 1;
      while (low < high) {
        const middle = (low + high) >> 1;
        if (topAt(node, middle) > next) high = middle;
        else low = middle + 1;
      }
      lines.push({ top: topAt(node, low), node, offset: low, count: count + low });
      offset = low;
    }
    count += node.length;
  }
  return lines;
}

function lineBlocks(paragraph, { top, bottom }) {
  const lines = linesOf(paragraph);
  return lines.map((line, index) => ({
    node: paragraph,
    line,
    offset: line.count,
    top: index ? line.top : top,
    bottom: lines[index + 1]?.top ?? bottom,
    // Keep at least two lines together at either end.
    glued: lines.length > 3 && (index === 0 || index === lines.length - 2),
  }));
}

/**
 * Cuts the content of `root` into blocks. `notes` gives the units of the note
 * each mark stands for. Without `rows`, a table row stays in one piece.
 * `tables` keeps what is known of tables when the text is measured again.
 */
function blocksOf(root, { isHeading = () => false, available, notes = new Map(), rows = true, long = available / 5, tables = new Map() }) {
  const settings = { isHeading, available, notes, rows, long, tables };
  const blocks = [];
  let breaks = false;
  let order = 0;
  const add = (block, marks = []) => {
    const own = marks.map((mark) => ({ id: mark.dataset.note, units: notes.get(mark.dataset.note) }));
    const sum = (units) => units.reduce((total, height) => total + height, 0);
    if (own.length) {
      block.marks = own;
      block.notes = own.reduce((total, { units }) => total + sum(units), 0);
      // Two lines of a long note are enough to start it.
      block.least = own.reduce((total, { units }) => total + sum(units.slice(0, 2)), 0);
    }
    blocks.push({ ...block, order, ...(breaks && { breaks }) });
    breaks = false;
  };
  const marksIn = (node) => (notes.size ? [...node.querySelectorAll("[data-note]")].filter((mark) => notes.has(mark.dataset.note)) : []);
  for (const node of root.children) {
    order += 1;
    const { top, bottom } = node.getBoundingClientRect();
    if ("column" in node.dataset) breaks = true;
    if (node.tagName === "TABLE" && node.rows.length > (rows ? 0 : 1)) {
      for (const { marks, ...block } of tableBlocks(node, settings, marksIn)) add(block, marks);
      continue;
    }
    const marks = marksIn(node);
    if (node.tagName === "P" && bottom - top > long && !node.querySelector("img, svg, table")) {
      const lines = lineBlocks(node, { top, bottom });
      if (lines.length > 1) {
        const own = lines.map(() => []);
        for (const mark of marks) {
          const at = mark.getBoundingClientRect().bottom - 2;
          own[Math.max(0, lines.findLastIndex((entry) => entry.top <= at))].push(mark);
        }
        lines.forEach((line, index) => add(line, own[index]));
        continue;
      }
    }
    add({ node, top, bottom, glued: isHeading(node) }, marks);
  }
  return blocks;
}

// Tables

/** The cells of a table with their place in the grid. Cells that are not shown are left out. */
function readTable(node) {
  const rows = [...node.rows];
  const filled = rows.map(() => []);
  const cells = [];
  rows.forEach((row, index) => {
    let column = 0;
    for (const element of row.cells) {
      if (element.style.display === "none") continue;
      while (filled[index][column]) column += 1;
      const cell = { element, row: index, end: Math.min(rows.length, index + element.rowSpan), column, items: null, at: 0 };
      for (let down = index; down < cell.end; down += 1) for (let across = 0; across < element.colSpan; across += 1) filled[down][column + across] = cell;
      cells.push(cell);
    }
  });
  let headings = 0;
  while (headings < rows.length && "heading" in rows[headings].dataset) headings += 1;
  // Only headings that stand on their own can be repeated.
  if (headings === rows.length || cells.some((cell) => cell.row < headings && cell.end > headings)) headings = 0;
  return { node, rows, cells, filled, headings, started: false };
}

/** One block for each row, or several for a tall one. A `cut` block ends inside its row. */
function tableBlocks(node, settings, marksIn) {
  if (!settings.tables.has(node)) settings.tables.set(node, readTable(node));
  const table = settings.tables.get(node);
  const boxes = table.rows.map((row) => row.getBoundingClientRect());
  let head = table.headings ? boxes[table.headings - 1].bottom - boxes[0].top : 0;
  if (head > settings.available * 0.4) {
    head = 0;
    table.headings = 0;
  }
  const isTall = (height) => settings.rows && height > settings.available / 3;
  const itemsOf = (cell) => {
    cell.items ??= blocksOf(cell.element, { ...settings, notes: new Map(), long: 0 });
    return cell.items;
  };
  for (const cell of table.cells) {
    if (cell.end > cell.row + 1 && isTall(boxes[cell.end - 1].bottom - boxes[cell.row].top)) itemsOf(cell);
  }
  const blocks = [];
  let spanned = 0;
  table.rows.forEach((row, index) => {
    const { top, bottom } = boxes[index];
    // Rows that share a cell stay together when one page can hold them.
    for (const cell of table.cells) {
      if (cell.row === index && boxes[cell.end - 1].bottom - top <= settings.available) spanned = Math.max(spanned, cell.end);
    }
    const extra = { ...(index >= table.headings && head && { head }) };
    const glued = index < table.headings || spanned > index + 1;
    const marks = marksIn(row);
    const pieces = index >= table.headings && isTall(bottom - top) && !("whole" in row.dataset && bottom - top <= settings.available)
      ? piecesOf(table, index, boxes[index], itemsOf) : [];
    let from = -Infinity;
    for (const piece of pieces) {
      const own = marks.filter((mark) => {
        const at = mark.getBoundingClientRect().bottom - 2;
        return at > from && at <= piece.cut;
      });
      blocks.push({ node, table, row: index, ...piece, ...extra, marks: own });
      from = piece.cut;
    }
    const start = pieces.length ? pieces.at(-1).next : top;
    blocks.push({ node, table, row: index, offset: index, top: start, bottom, glued, ...extra, marks: marks.filter((mark) => !pieces.length || mark.getBoundingClientRect().bottom - 2 > from) });
  });
  return blocks;
}

/**
 * The places where a tall row can end a page: after a line or paragraph of its
 * longest cell. Lines of the other cells that are not complete there go to the
 * next page, so a piece starts where the first of them does.
 */
function piecesOf(table, index, box, itemsOf) {
  const cells = table.cells.filter((cell) => cell.row <= index && cell.end > index);
  const contents = cells.map((cell) => itemsOf(cell).filter((item) => item.bottom > box.top + 1));
  const longest = contents.reduce((best, items) => ((items.at(-1)?.bottom ?? 0) > (best.at(-1)?.bottom ?? 0) ? items : best), []);
  if (longest.length < 2) return [];
  const { paddingTop, paddingBottom } = getComputedStyle(cells[contents.indexOf(longest)].element);
  const [above, below] = [Number.parseFloat(paddingTop), Number.parseFloat(paddingBottom)];
  const pieces = [];
  let { top } = box;
  for (const item of longest.slice(0, -1)) {
    if (item.glued || item.bottom >= box.bottom) continue;
    const cut = item.bottom;
    const rest = contents.flat().filter((other) => other.bottom > cut + 0.5);
    const next = Math.min(...rest.map((other) => other.top)) - above;
    pieces.push({ top, bottom: cut + below, cut, next });
    top = next;
  }
  return pieces;
}

const lineOf = (width, style, color) => (style === "none" || style === "hidden" || !Number.parseFloat(width) ? null : `${width} ${style} ${color}`);

/** Reads the lines of a table before it is taken apart. Also of the tables in its cells. */
function readLines(table) {
  for (const cell of table.cells) {
    const style = getComputedStyle(cell.element);
    cell.above = lineOf(style.borderTopWidth, style.borderTopStyle, style.borderTopColor);
    cell.below = lineOf(style.borderBottomWidth, style.borderBottomStyle, style.borderBottomColor);
    for (const inner of new Set(cell.items?.map((item) => item.table).filter(Boolean))) readLines(inner);
  }
}

/** A copy without what may be in the document only once. */
function copyOf(node, deep = false) {
  const copy = node.cloneNode(deep);
  for (const element of [copy, ...copy.querySelectorAll("*")]) {
    element.removeAttribute("id");
    element.removeAttribute("data-note");
  }
  return copy;
}

/** Moves `blocks` of a table into `body`, as a table of their own unless they are all of it. */
function moveTable(blocks, body, next, taken) {
  const { table, node, row: first } = blocks[0];
  const last = blocks.at(-1).row;
  const { cut } = blocks.at(-1);
  const isOver = next?.node !== node;
  if (isOver && !table.started) {
    body.append(node);
    return;
  }
  const part = table.started ? copyOf(node) : node.cloneNode(false);
  for (const columns of node.querySelectorAll(":scope > colgroup")) part.append(columns.cloneNode(true));
  if (table.started && first >= table.headings) {
    for (const row of table.repeated ?? []) {
      const copy = copyOf(row, true);
      copy.classList.add("repeated");
      copy.setAttribute("aria-hidden", "true");
      part.append(copy);
    }
  }
  if (!table.started && table.headings) table.repeated = table.rows.slice(0, table.headings).map((row) => row.cloneNode(true));

  const lines = [];
  for (let index = first; index <= last; index += 1) {
    const source = table.rows[index];
    // A row that goes on leaves its cells for the next page.
    const goesOn = index === last && cut !== undefined;
    if (goesOn) {
      const line = copyOf(source);
      line.style.height = "";
      lines.push(line);
    } else {
      const wasCut = index === first && table.cut !== undefined;
      if (wasCut && source.style.height) source.style.height = `${blocks.findLast(({ row }) => row === first).bottom - blocks[0].top}px`;
      lines.push(source);
    }
  }
  part.append(...lines);

  const end = last + 1;
  const bottom = cut ?? blocks.at(-1).bottom;
  for (const cell of table.cells) {
    if (cell.end <= first || cell.row >= end) continue;
    const goesOn = cell.end > end || (cell.end === end && cut !== undefined);
    const line = lines[Math.max(cell.row, first) - first];
    const { element } = cell;
    let place = element;
    if (goesOn) {
      place = cell.at || !cell.items ? copyOf(element) : element.cloneNode(false);
      if (cell.items) {
        let to = cell.at;
        while (to < cell.items.length && cell.items[to].bottom <= bottom + 0.5) to += 1;
        moveBlocks(cell.items.slice(cell.at, to), place, cell.items[to], taken);
        cell.at = to;
      } else place.replaceChildren(...element.childNodes);
      if (element.parentElement === line) element.replaceWith(place);
    } else if (cell.at) {
      moveBlocks(cell.items.slice(cell.at), place, null, taken);
      place.firstElementChild?.style.setProperty("margin-top", "0");
    }
    place.rowSpan = Math.min(cell.end, end) - Math.max(cell.row, first);
    if (place.parentElement !== line) {
      const after = table.cells.filter((other) => other.column > cell.column).sort((a, b) => a.column - b.column)
        .map((other) => [other.shown, other.element].find((entry) => entry?.parentElement === line)).find(Boolean);
      line.insertBefore(place, after ?? null);
    }
    // Neighbours share a line that often only one of them has.
    if (cell.row < first || (cell.row === first && table.started)) {
      const edge = cell.above ?? table.filled[cell.row - 1]?.[cell.column]?.below;
      if (edge) place.style.borderTop = edge;
    }
    if (cell.end >= end && !isOver) {
      const edge = cell.below ?? table.filled[cell.end]?.[cell.column]?.above;
      if (edge) place.style.borderBottom = edge;
    }
    cell.shown = place;
  }
  table.started = true;
  table.cut = cut;
  body.append(part);
  if (isOver) node.remove();
}

// Moving

/** Moves the text before `line` into a copy of the paragraph. */
function takeLines(paragraph, line, taken) {
  // Offsets were measured before earlier pages took their part.
  const before = taken.get(line.node) ?? 0;
  const range = new Range();
  range.setStart(paragraph, 0);
  range.setEnd(line.node, line.offset - before);
  taken.set(line.node, line.offset);
  const part = paragraph.cloneNode(false);
  part.append(range.extractContents());
  paragraph.classList.add("continued");
  return part;
}

/** Moves blocks into `body`. `next` is the block after them, if there is one. */
function moveBlocks(blocks, body, next, taken) {
  for (let at = 0; at < blocks.length;) {
    const { node, table, line } = blocks[at];
    let end = at + 1;
    while (end < blocks.length && blocks[end].node === node) end += 1;
    if (table) moveTable(blocks.slice(at, end), body, next, taken);
    else if (line && node === next?.node) body.append(takeLines(node, next.line, taken));
    else body.append(node);
    at = end;
  }
}

const outerHeight = (element) => {
  const { marginTop, marginBottom } = getComputedStyle(element);
  return element.offsetHeight + Number.parseFloat(marginTop) + Number.parseFloat(marginBottom);
};

/**
 * The blocks of each note, and the height of what comes with them. A long note
 * can go on on the next page, a short one stays in one piece.
 */
function measureNotes(holder, available) {
  const notes = new Map();
  let sum = 0;
  for (const note of holder?.querySelectorAll("[data-note-for]") ?? []) {
    const height = outerHeight(note);
    sum += height;
    let blocks = [];
    let units = [height];
    if (height > available * 0.15) {
      const parts = blocksOf(note, { available, long: 0, rows: false });
      if (parts.length > 1) {
        const top = note.getBoundingClientRect().top;
        blocks = parts;
        units = parts.map((part, index) => (parts[index + 1]?.top ?? top + height) - (index ? part.top : top));
      }
    }
    notes.set(note.dataset.noteFor, { note, blocks, units });
  }
  return { notes, rule: holder ? Math.max(0, outerHeight(holder) - sum) : 0 };
}

/** Moves the units `from` to `to` of a note into `holder`. */
function moveNote({ note, blocks, units }, { from, to }, holder, taken) {
  if (from === 0 && to === units.length) {
    holder.append(note);
    return;
  }
  const part = from ? copyOf(note) : note.cloneNode(false);
  if (from) part.classList.add("continued");
  moveBlocks(blocks.slice(from, to), part, blocks[to], taken);
  holder.append(part);
  if (to === units.length) note.remove();
}

/** The columns of a band: { count, columns: [{ width, gap }], rule }. `gap` is the space after a column. */
function columnsOf(article) {
  const { columnCount, columnGap, columnRule, width } = getComputedStyle(article);
  const own = article.dataset.widths && JSON.parse(article.dataset.widths);
  if (own?.length > 1) return { count: own.length, columns: own.map(([size, space]) => ({ width: size, gap: space })), rule: columnRule, uneven: true };
  const count = Number.parseInt(columnCount, 10) || 1;
  const gap = Number.parseFloat(columnGap) || 0;
  const each = (Number.parseFloat(width) - gap * (count - 1)) / count;
  return { count, columns: Array.from({ length: count }, (_, index) => ({ width: each, gap: index < count - 1 ? gap : 0 })), rule: columnRule };
}

/** Text in one column of this width, to be measured. */
function narrow(article, width) {
  article.style.columnCount = "auto";
  article.style.width = `${width}px`;
}

/** The blocks of each column. Columns of one width share them. */
function setsOf(article, { count, columns, uneven }, settings) {
  if (count === 1) return [blocksOf(article, settings)];
  if (!uneven) {
    narrow(article, columns[0].width);
    return Array(count).fill(blocksOf(article, settings));
  }
  const tables = new Map();
  const known = new Map();
  return columns.map(({ width }) => {
    const key = Math.round(width);
    if (!known.has(key)) {
      narrow(article, width);
      known.set(key, blocksOf(article, { ...settings, rows: false, tables }));
    }
    return known.get(key);
  });
}

/** One page of a band, with the blocks that belong there. */
function fillShell(article, { count, columns: sizes, rule }, sets, columns, taken) {
  const shell = article.cloneNode(false);
  columns.forEach(([from, to], at) => {
    const blocks = sets[at];
    let body = shell;
    if (count > 1) {
      const { width, gap } = sizes[at];
      body = document.createElement("div");
      body.className = "column";
      const before = at && !/^0px|none/.test(rule) ? sizes[at - 1].gap / 2 : 0;
      body.style.cssText = `flex: 0 0 ${width + before}px; min-width: 0; box-sizing: border-box; margin-right: ${gap}px`;
      if (before) body.style.cssText += `; border-left: ${rule}; margin-left: ${-before}px; padding-left: ${before}px`;
      shell.append(body);
    }
    moveBlocks(blocks.slice(from, to), body, blocks[to], taken);
    // Space around a paragraph is dropped where a page or column ends or starts.
    if (from && body.firstElementChild) body.firstElementChild.style.marginTop = "0";
    if (to < blocks.length && body.lastElementChild) body.lastElementChild.style.marginBottom = "0";
  });
  if (count > 1) Object.assign(shell.style, { width: "", columnCount: "", display: "flex", columnGap: "0" });
  return shell;
}

/**
 * `tolerance` is how far past the page height a page may run, as a ratio.
 * Notes are in a [data-notes] element of the section, each with the name of its
 * mark in `data-note-for`. Marks carry it in `data-note`. Heading rows of
 * tables have `data-heading`, rows that should not be cut `data-whole`, and
 * bands with columns of different widths `data-widths`.
 */
export function splitLongPages(root, { isHeading, tolerance }) {
  for (const section of [...root.querySelectorAll("section.sheet")]) {
    const height = Number.parseFloat(getComputedStyle(section).minHeight);
    const bands = [...section.querySelectorAll(":scope > article")];
    if (!bands.length || !(height > 0)) continue;
    const settings = bands.map(columnsOf);
    const long = section.offsetHeight > height * (1 + tolerance) + 1;
    // Columns are filled here too, unless the file says where its pages end.
    const filled = settings.some(({ count, uneven }) => uneven || (tolerance === 0 && count > 1));
    if (!long && !filled) continue;

    const holder = section.querySelector(":scope > [data-notes]");
    const textHeight = bands.reduce((sum, article) => sum + article.offsetHeight, 0);
    const around = section.offsetHeight - textHeight - (holder ? outerHeight(holder) : 0);
    const available = long ? height - around : spaceForText(section, bands, holder);
    // Margins and notes that leave no real room would give endless pages.
    if (available < height * 0.2) continue;

    const { notes, rule } = measureNotes(holder, available);
    const units = new Map([...notes].map(([id, note]) => [id, note.units]));
    const tops = bands.map((article) => article.getBoundingClientRect());
    const measured = bands.map((article, index) => {
      const sets = setsOf(article, settings[index], { isHeading, available, notes: units });
      const [blocks] = sets;
      // The space between bands: margins that belong to neither of them.
      const lead = index ? Math.max(0, tops[index].top - tops[index - 1].bottom) + Math.max(0, (blocks[0]?.top ?? 0) - article.getBoundingClientRect().top) : 0;
      // Word ends the columns of the last text together only when more follows.
      const balanced = "balanced" in article.dataset || index < bands.length - 1;
      return { blocks, sets, columns: settings[index].count, balanced, lead };
    });
    const pages = layoutPages(measured, available, rule);
    for (const { sets } of measured) {
      for (const table of new Set(sets[0].map((block) => block.table).filter(Boolean))) readLines(table);
    }

    // The original section becomes the last page.
    const taken = new Map();
    const edges = [...section.children].filter((child) => /^(HEADER|FOOTER)$/.test(child.tagName));
    const copies = (name) => edges.filter((edge) => edge.tagName === name).map((edge) => edge.cloneNode(true));
    pages.forEach((page, index) => {
      const shells = page.parts.map(({ band, columns }) => fillShell(bands[band], settings[band], measured[band].sets, columns, taken));
      // A page can hold nothing but the rest of a note.
      if (!shells.length) shells.push(document.createElement("article"));
      const isLast = index === pages.length - 1;
      const marks = isLast ? holder : holder?.cloneNode(false);
      for (const part of page.notes) moveNote(notes.get(part.id), part, marks, taken);
      if (isLast) {
        for (const article of bands) article.remove();
        const before = [...section.children].find((child) => child.tagName !== "HEADER") ?? null;
        for (const shell of shells) section.insertBefore(shell, before);
      } else {
        const sheet = section.cloneNode(false);
        sheet.append(...copies("HEADER"), ...shells, ...(marks ? [marks] : []), ...copies("FOOTER"));
        section.before(sheet);
      }
      if (marks && !marks.childElementCount) marks.remove();
    });
  }
  for (const section of root.querySelectorAll("section.sheet")) keepToPaper(section);
}

/** The room between the header and the footer or notes of a page that is not full. */
function spaceForText(section, bands, holder) {
  const [first, last] = [bands[0].getBoundingClientRect(), bands.at(-1).getBoundingClientRect()];
  const { paddingBottom } = getComputedStyle(section);
  const footer = [...section.children].findLast((child) => child.tagName === "FOOTER");
  const end = footer ? footer.getBoundingClientRect().top - Number.parseFloat(getComputedStyle(footer).marginTop)
    : section.getBoundingClientRect().bottom - Number.parseFloat(paddingBottom);
  return Math.max(end - first.top, last.bottom - first.top + (holder ? outerHeight(holder) : 0));
}

/**
 * Rows and lines can grow by a few pixels when they move or are zoomed. That
 * much fits in the bottom margin, and a page taller than its paper would
 * print as two. Pages that really are longer keep growing.
 */
function keepToPaper(section) {
  const { minHeight, paddingBottom } = getComputedStyle(section);
  const extra = section.offsetHeight - Number.parseFloat(minHeight);
  if (!(extra <= Number.parseFloat(paddingBottom) * 0.75)) return;
  for (const article of section.querySelectorAll(":scope > article")) article.style.minHeight = "0";
  section.style.height = minHeight;
}
