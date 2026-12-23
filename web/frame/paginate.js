// Word stores where its pages ended, but Google Docs and LibreOffice do not.
// Without that, a whole document arrives as one very tall page. This splits
// such pages between paragraphs, table rows, and the lines of long paragraphs.

/**
 * Groups blocks into pages. Each block has top, bottom, and optionally
 * `glued`: it must stay on the page of the block after it.
 * Returns the index of the first block of each page.
 */
export function pageStarts(blocks, available) {
  const starts = blocks.length ? [0] : [];
  for (let index = 1; index < blocks.length; index += 1) {
    const start = starts.at(-1);
    if (index <= start || blocks[index].bottom - blocks[start].top <= available) continue;
    let cut = index;
    while (cut > start + 1 && blocks[cut - 1].glued) cut -= 1;
    // A page made only of glued blocks has to break somewhere.
    if (blocks[cut - 1].glued) cut = index;
    starts.push(cut);
    index = cut;
  }
  return starts;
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

function blocksOf(article, isHeading, available) {
  const blocks = [];
  for (const node of article.children) {
    const { top, bottom } = node.getBoundingClientRect();
    if (node.tagName === "P" && bottom - top > available / 5 && !node.querySelector("img, svg, table")) {
      const lines = lineBlocks(node, { top, bottom });
      if (lines.length > 1) {
        blocks.push(...lines);
        continue;
      }
    }
    if (node.tagName !== "TABLE" || node.rows.length < 2) {
      blocks.push({ node, top, bottom, glued: isHeading(node) });
      continue;
    }
    let spanned = 0;
    [...node.rows].forEach((row, index) => {
      const box = row.getBoundingClientRect();
      for (const cell of row.cells) spanned = Math.max(spanned, index + cell.rowSpan);
      blocks.push({ node, row, top: box.top, bottom: box.bottom, glued: spanned > index + 1 });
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

/** `tolerance` is how far past the page height a page may run, as a ratio. */
export function splitLongPages(root, { isHeading, tolerance }) {
  for (const section of [...root.querySelectorAll("section.sheet")]) {
    const height = Number.parseFloat(getComputedStyle(section).minHeight);
    const article = section.querySelector(":scope > article");
    if (!article || !(height > 0) || section.offsetHeight <= height * (1 + tolerance) + 1) continue;
    if (Number.parseInt(getComputedStyle(article).columnCount, 10) > 1) continue;
    const available = height - (section.offsetHeight - article.offsetHeight);
    // Margins and notes that leave no real room would give endless pages.
    if (available < height * 0.2) continue;

    const blocks = blocksOf(article, isHeading, available);
    const starts = pageStarts(blocks, available);
    const taken = new Map();
    // Leading blocks move out, so the notes at the end stay on the last page.
    starts.slice(0, -1).forEach((from, page) => {
      const sheet = section.cloneNode(false);
      const body = article.cloneNode(false);
      for (const child of section.children) {
        if (child === article) sheet.append(body);
        else if (/^(HEADER|FOOTER)$/.test(child.tagName)) sheet.append(child.cloneNode(true));
      }
      let table = null;
      let source = null;
      const next = blocks[starts[page + 1]];
      for (const { node, row, line } of blocks.slice(from, starts[page + 1])) {
        if (line && node === next.node) {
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
      section.before(sheet);
      // Space around a paragraph is dropped where a page ends or starts.
      body.lastElementChild.style.marginBottom = "0";
      if (page) body.firstElementChild.style.marginTop = "0";
    });
    if (starts.length > 1) {
      article.firstElementChild.style.marginTop = "0";
      article.lastElementChild.style.marginBottom = "0";
    }
  }
  for (const section of root.querySelectorAll("section.sheet")) keepToPaper(section);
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
  const article = section.querySelector(":scope > article");
  if (article) article.style.minHeight = "0";
  section.style.height = minHeight;
}
