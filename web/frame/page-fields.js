// Page numbers in Word documents. The file only holds the numbers of the last
// page that was laid out, so they are counted again for the pages shown.
import { formatNumber } from "./numbering.js";
import { drawBorders, readBorders } from "./page-borders.js";

const WORD = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const elements = (node, name) => [...node.getElementsByTagNameNS("*", name)];
const attribute = (node, name) => [...(node?.attributes ?? [])].find((entry) => entry.localName === name)?.value;
const FORMATS = { lowerRoman: "i", upperRoman: "I", lowerLetter: "a", upperLetter: "A" };
const SWITCHES = { roman: "i", ROMAN: "I", Roman: "I", alphabetic: "a", ALPHABETIC: "A", arabic: "1", Arabic: "1", ARABIC: "1" };

export const hasPageFields = (text) => /\b(?:PAGE|NUMPAGES|SECTIONPAGES)\b/i.test(text) && /instrText|fldSimple/.test(text);

function readField(code) {
  const kind = /^\s*(PAGE|NUMPAGES|SECTIONPAGES)\b/i.exec(code)?.[1].toUpperCase();
  return kind && { kind, format: SWITCHES[/\\\*\s*(roman|alphabetic|arabic)\b/i.exec(code)?.[1]] };
}

/** Puts a mark and a run of its own in the place of each page number. `mark(field)` makes the mark. */
export function markPageFields(part, mark) {
  const put = (field, before, look, text) => {
    const [run, words] = ["w:r", "w:t"].map((name) => part.createElementNS(WORD, name));
    if (look) run.append(look.cloneNode(true));
    words.textContent = text || "1";
    run.append(words);
    before.before(mark(field), run);
  };
  const lookOf = (node) => [...node?.children ?? []].find((child) => child.localName === "rPr");

  for (const node of elements(part, "fldSimple")) {
    const field = readField(attribute(node, "instr") ?? "");
    if (!field) continue;
    put(field, node, lookOf(elements(node, "r")[0]), node.textContent);
    node.remove();
  }

  // Other fields are a row of runs: begin, code, separate, result, end. They can hold each other.
  const open = [];
  for (const node of [...part.getElementsByTagNameNS("*", "*")]) {
    const field = open.at(-1);
    if (node.localName === "instrText" && field) field.code += node.textContent;
    else if (node.localName === "t" && field?.results) field.results.push(node);
    else if (node.localName !== "fldChar") continue;
    const type = node.localName === "fldChar" && attribute(node, "fldCharType");
    if (type === "begin") open.push({ code: "", results: null, run: node.parentNode });
    else if (type === "separate" && field) field.results = [];
    else if (type === "end" && field) {
      open.pop();
      const found = readField(field.code);
      const run = node.parentNode;
      if (!found || run.localName !== "r") continue;
      const results = field.results ?? [];
      // The run with the end can also hold text after it, so the number goes before that run.
      put(found, run, lookOf(results[0]?.parentNode ?? field.run), results.map((result) => result.textContent).join(""));
      for (const result of results) result.remove();
    }
  }
}

/** Marks where sections with numbers of their own start. */
export function markSections(part, mark) {
  const sections = elements(part, "sectPr").filter((section) => ["body", "pPr"].includes(section.parentNode.localName));
  const numbers = sections.map((section) => {
    const type = [...section.children].find((child) => child.localName === "pgNumType");
    const start = Number.parseInt(attribute(type, "start") ?? "", 10);
    return { start: Number.isFinite(start) ? start : undefined, format: FORMATS[attribute(type, "fmt")] ?? "1", borders: readBorders(section) };
  });
  if (numbers.length < 2 && numbers.every(({ start, format, borders }) => start === undefined && format === "1" && !borders)) return;
  const paragraphs = elements(part, "p").filter((paragraph) => !paragraph.parentNode.closest("p"));
  let from = 0;
  sections.forEach((section, index) => {
    if (paragraphs[from]) {
      const settings = [...paragraphs[from].children].find((child) => child.localName === "pPr");
      if (settings) settings.after(mark(numbers[index]));
      else paragraphs[from].prepend(mark(numbers[index]));
    }
    from = paragraphs.indexOf(section.closest("p")) + 1 || paragraphs.length;
  });
}

/** Writes the numbers into the pages. `fields` and `sections` are what the marks stand for, by their names. */
export function numberPages(sheets, fields, sections) {
  let borders = null;
  for (const sheet of sheets) {
    const own = sheet.querySelector('span[id^="officeview-section-"]');
    if (own) ({ borders } = sections.get(own.id));
    if (borders) drawBorders(sheet, borders, Boolean(own));
  }
  let number = 0;
  let format = "1";
  let count = 0;
  const pages = sheets.map((sheet) => {
    const starts = [...sheet.querySelectorAll('span[id^="officeview-section-"]')];
    number += 1;
    if (starts.length) {
      // A section that starts further down the page counts from the next one.
      const first = sections.get(starts[0].id);
      const last = sections.get(starts.at(-1).id);
      number = first.start ?? number;
      ({ format } = last);
      count += 1;
      starts.forEach((start) => start.remove());
    }
    return { number, format, section: count };
  });
  sheets.forEach((sheet, index) => {
    const page = pages[index];
    for (const place of sheet.querySelectorAll('span[id^="officeview-field-"]')) {
      const field = fields.get(place.id);
      const run = place.nextElementSibling;
      if (field && run) {
        const value = { PAGE: page.number, NUMPAGES: sheets.length, SECTIONPAGES: pages.filter(({ section }) => section === page.section).length }[field.kind];
        run.textContent = formatNumber(value, field.format ?? (field.kind === "PAGE" ? page.format : "1"));
      }
      place.remove();
    }
  });
}
