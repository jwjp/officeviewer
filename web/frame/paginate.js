// Word stores where its pages ended, but Google Docs and LibreOffice do not.
// Without that, a whole document arrives as one very tall page. This splits
// such pages between paragraphs, table rows, and the lines of long paragraphs,
// fills columns one after the other, and puts notes on the page of their mark.
//
// A page holds bands, the <article> elements of its section: stretches of text
// with the same number of columns.

/**
 * How far text that starts at block `from` reaches in `room`: the index after
 * the last block that fits, or `from` when none does and the page is not
 * `fresh`. A block has top, bottom, and optionally `glued` (it must stay with
 * the block after it), `notes` (the height of its notes) and `breaks` (it
 * starts a column). `cost` turns the height of notes into the room they take.
 */
export function fill(blocks, from, room, { fresh = true, cost = (notes) => notes, columns = false } = {}) {
  let notes = blocks[from].notes ?? 0;
  if (!fresh && blocks[from].bottom - blocks[from].top + cost(notes) > room) return from;
  for (let index = from + 1; index < blocks.length; index += 1) {
    if (columns && blocks[index].breaks) return index;
    notes += blocks[index].notes ?? 0;
    if (blocks[index].bottom - blocks[from].top + cost(notes) <= room) continue;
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

const tall = (blocks, [from, to]) => blocks[to - 1].bottom - blocks[from].top;
const notesIn = (blocks, from, to) => blocks.slice(from, to).reduce((sum, block) => sum + (block.notes ?? 0), 0);

function fillColumns(blocks, from, count, room, fresh) {
  const columns = [];
  for (let at = from; columns.length < count && at < blocks.length;) {
    const to = fill(blocks, at, room, { fresh, cost: () => 0, columns: true });
    if (to === at) break;
    columns.push([at, to]);
    at = to;
  }
  return columns;
}

/** The lowest height at which the rest of the text still fits, so that the columns end together. */
function balance(blocks, from, count, room, best) {
  let low = 0;
  let high = room;
  for (let step = 0; step < 14; step += 1) {
    const middle = (low + high) / 2;
    const columns = fillColumns(blocks, from, count, middle, false);
    if (columns.at(-1)?.[1] === blocks.length) {
      best = columns;
      high = middle;
    } else low = middle;
  }
  return best;
}

/**
 * Lays out bands of { blocks, columns, balanced, lead } on pages. `lead` is the
 * space above a band that follows another one; `rule` the room of the line
 * above notes. Gives the parts of each page: { band, columns: [[from, to]] }.
 */
export function layoutPages(bands, available, rule = 0) {
  const pages = [[]];
  let used = 0;
  let noted = 0;
  const cost = (notes) => (noted + notes ? noted + notes + rule : 0);
  const next = () => {
    pages.push([]);
    used = 0;
    noted = 0;
  };
  for (const [index, { blocks, columns: count = 1, balanced = false, lead = 0 }] of bands.entries()) {
    let from = 0;
    while (from < blocks.length) {
      const fresh = !pages.at(-1).length;
      const gap = fresh || from ? 0 : lead;
      const room = available - used - gap;
      let columns;
      if (count === 1) {
        const to = fill(blocks, from, room, { fresh, cost });
        columns = to > from ? [[from, to]] : [];
      } else {
        // Every column gives up the room of the notes below them all.
        let height = room - cost(0);
        for (let tries = 0; tries < 8; tries += 1) {
          columns = fillColumns(blocks, from, count, height, fresh);
          const left = room - cost(notesIn(blocks, from, columns.at(-1)?.[1] ?? from));
          if (height <= left || (fresh && left <= 0)) break;
          height = left;
        }
        if (balanced && columns.at(-1)?.[1] === blocks.length) columns = balance(blocks, from, count, height, columns);
      }
      if (!columns.length) {
        next();
        continue;
      }
      const to = columns.at(-1)[1];
      pages.at(-1).push({ band: index, columns });
      used += gap + Math.max(...columns.map((column) => tall(blocks, column)));
      noted += notesIn(blocks, from, to);
      from = to;
      if (from < blocks.length) next();
    }
  }
  return pages;
}

/** Where each line of a paragraph starts: { top, node, offset }. */
function linesOf(paragraph) {
  const lines = [];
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
      lines.push({ top: topAt(node, low), node, offset: low });
      offset = low;
    }
  }
  return lines;
}

function lineBlocks(paragraph, { top, bottom }) {
  const lines = linesOf(paragraph);
  return lines.map((line, index) => ({
    node: paragraph,
    line,
    top: index ? line.top : top,
    bottom: lines[index + 1]?.top ?? bottom,
    // Keep at least two lines together at either end.
    glued: lines.length > 3 && (index === 0 || index === lines.length - 2),
  }));
}

/** `notes` gives the height of the note each mark stands for. */
function blocksOf(article, { isHeading, available, notes }) {
  const blocks = [];
  let breaks = false;
  const add = (block) => {
    blocks.push(breaks ? { ...block, breaks } : block);
    breaks = false;
  };
  const marksIn = (node) => (notes.size ? [...node.querySelectorAll("[data-note]")].filter((mark) => notes.has(mark.dataset.note)) : []);
  const heightOf = (marks) => marks.reduce((sum, mark) => sum + notes.get(mark.dataset.note), 0);
  for (const node of article.children) {
    const { top, bottom } = node.getBoundingClientRect();
    if ("column" in node.dataset) breaks = true;
    const marks = marksIn(node);
    if (node.tagName === "P" && bottom - top > available / 5 && !node.querySelector("img, svg, table")) {
      const lines = lineBlocks(node, { top, bottom });
      if (lines.length > 1) {
        for (const mark of marks) {
          const at = mark.getBoundingClientRect().bottom - 2;
          const line = lines.findLast((entry) => entry.top <= at) ?? lines[0];
          line.notes = (line.notes ?? 0) + notes.get(mark.dataset.note);
        }
        lines.forEach(add);
        continue;
      }
    }
    if (node.tagName !== "TABLE" || node.rows.length < 2) {
      add({ node, top, bottom, glued: isHeading(node), notes: heightOf(marks) });
      continue;
    }
    let spanned = 0;
    [...node.rows].forEach((row, index) => {
      const box = row.getBoundingClientRect();
      for (const cell of row.cells) spanned = Math.max(spanned, index + cell.rowSpan);
      add({ node, row, top: box.top, bottom: box.bottom, glued: spanned > index + 1, notes: marks.length ? heightOf(marksIn(row)) : 0 });
    });
  }
  return blocks;
}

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
  let table = null;
  let source = null;
  for (const { node, row, line } of blocks) {
    if (line && node === next?.node) {
      if (source !== node) body.append(takeLines(node, next.line, taken));
      source = node;
      continue;
    }
    if (!row) {
      body.append(node);
      continue;
    }
    if (source !== node) {
      source = node;
      table = node.cloneNode(false);
      for (const columns of node.querySelectorAll(":scope > colgroup")) table.append(columns.cloneNode(true));
      body.append(table);
    }
    table.append(row);
    if (!node.rows.length) node.remove();
  }
}

const outerHeight = (element) => {
  const { marginTop, marginBottom } = getComputedStyle(element);
  return element.offsetHeight + Number.parseFloat(marginTop) + Number.parseFloat(marginBottom);
};

/** The height of each note, and of what comes with them. */
function measureNotes(holder) {
  const heights = new Map();
  if (!holder) return { heights, rule: 0 };
  for (const note of holder.querySelectorAll("[data-note-for]")) heights.set(note.dataset.noteFor, outerHeight(note));
  return { heights, rule: Math.max(0, outerHeight(holder) - [...heights.values()].reduce((sum, height) => sum + height, 0)) };
}

/**
 * `tolerance` is how far past the page height a page may run, as a ratio.
 * Notes are in a [data-notes] element of the section, each with the name of its
 * mark in `data-note-for`. Marks carry it in `data-note`.
 */
export function splitLongPages(root, { isHeading, tolerance }) {
  for (const section of [...root.querySelectorAll("section.sheet")]) {
    const height = Number.parseFloat(getComputedStyle(section).minHeight);
    const bands = [...section.querySelectorAll(":scope > article")];
    if (!bands.length || !(height > 0)) continue;
    const settings = bands.map((article) => {
      const { columnCount, columnGap, columnRule, width } = getComputedStyle(article);
      const count = Number.parseInt(columnCount, 10) || 1;
      const gap = Number.parseFloat(columnGap) || 0;
      return { count, gap, rule: columnRule, width: (Number.parseFloat(width) - gap * (count - 1)) / count };
    });
    const long = section.offsetHeight > height * (1 + tolerance) + 1;
    // Columns are filled here too, unless the file says where its pages end.
    const filled = tolerance === 0 && settings.some(({ count }) => count > 1);
    if (!long && !filled) continue;

    const holder = section.querySelector(":scope > [data-notes]");
    const notes = measureNotes(holder);
    const textHeight = bands.reduce((sum, article) => sum + article.offsetHeight, 0);
    const around = section.offsetHeight - textHeight - (holder ? outerHeight(holder) : 0);
    const available = long ? height - around : spaceForText(section, bands, holder);
    // Margins and notes that leave no real room would give endless pages.
    if (available < height * 0.2) continue;

    bands.forEach((article, index) => {
      if (settings[index].count === 1) return;
      article.style.columnCount = "auto";
      article.style.width = `${settings[index].width}px`;
    });
    let end = null;
    const measured = bands.map((article, index) => {
      const blocks = blocksOf(article, { isHeading, available, notes: notes.heights });
      const lead = blocks.length && end !== null ? Math.max(0, blocks[0].top - end) : 0;
      end = blocks.at(-1)?.bottom ?? end;
      // Word ends the columns of the last text together only when more follows.
      const balanced = "balanced" in article.dataset || index < bands.length - 1;
      return { blocks, columns: settings[index].count, balanced, lead };
    });
    const pages = layoutPages(measured, available, notes.rule);
    const taken = new Map();
    const sheets = pages.map((parts, page) => {
      const last = page === pages.length - 1;
      const text = parts.map(({ band, columns }) => {
        const { blocks } = measured[band];
        const { count, gap, rule, width } = settings[band];
        const shell = bands[band].cloneNode(false);
        const bodies = columns.map(([from, to], at) => {
          let body = shell;
          if (count > 1) {
            body = document.createElement("div");
            body.className = "column";
            body.style.cssText = `flex: 0 0 ${width}px; min-width: 0`;
            if (at && !/^0px|none/.test(rule)) body.style.cssText += `; border-left: ${rule}; margin-left: ${-gap / 2}px; padding-left: ${gap / 2}px; flex-basis: ${width + gap / 2}px; box-sizing: border-box`;
            shell.append(body);
          }
          moveBlocks(blocks.slice(from, to), body, blocks[to], taken);
          // Space around a paragraph is dropped where a page or column ends or starts.
          if (from && body.firstElementChild) body.firstElementChild.style.marginTop = "0";
          if (to < blocks.length && body.lastElementChild) body.lastElementChild.style.marginBottom = "0";
          return body;
        });
        if (count > 1) {
          shell.style.width = "";
          shell.style.columnCount = "";
          shell.style.display = "flex";
          shell.style.columnGap = `${gap}px`;
        }
        return { shell, bodies };
      });
      return { last, shells: text.map(({ shell }) => shell) };
    });

    // The original section becomes the last page and keeps the notes of the end.
    const edges = [...section.children].filter((child) => /^(HEADER|FOOTER)$/.test(child.tagName));
    for (const { last, shells } of sheets) {
      let marks = holder;
      if (last) {
        for (const article of bands) article.remove();
        const before = [...section.children].find((child) => child.tagName !== "HEADER") ?? null;
        for (const shell of shells) section.insertBefore(shell, before);
      } else {
        const sheet = section.cloneNode(false);
        marks = holder?.cloneNode(false);
        sheet.append(...edges.filter((edge) => edge.tagName === "HEADER").map((edge) => edge.cloneNode(true)), ...shells,
          ...(marks ? [marks] : []), ...edges.filter((edge) => edge.tagName === "FOOTER").map((edge) => edge.cloneNode(true)));
        section.before(sheet);
        if (marks) for (const mark of shells.flatMap((shell) => [...shell.querySelectorAll("[data-note]")])) {
          const note = holder.querySelector(`[data-note-for="${CSS.escape(mark.dataset.note)}"]`);
          if (note) marks.append(note);
        }
      }
      if (marks && !marks.childElementCount) marks.remove();
    }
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
