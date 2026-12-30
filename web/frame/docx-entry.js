import { renderAsync } from "docx-preview";
import JSZip from "jszip";
import { prepareDocx } from "./docx-prepare.js";
import { placeShapes, settleShapes } from "./docx-shapes.js";
import { readyTabs } from "./docx-tabs.js";
import { FlowView, problem, settle } from "./flow-view.js";
import { numberPages } from "./page-fields.js";
import { splitLongPages } from "./paginate.js";
import { runFrame } from "./runtime.js";
import { setTabs } from "./tabs.js";

/** Style class to outline level, from the built-in heading styles. */
function headingLevels(model) {
  const levels = new Map();
  for (const style of model?.stylesPart?.styles ?? []) {
    const level = /^heading (\d)$/i.exec(style.name ?? "")?.[1];
    if (level && style.cssName) levels.set(style.cssName, Number(level) - 1);
  }
  return levels;
}

async function hasSavedPages(archive) {
  const main = archive.file(/^word\/document\d*\.xml$/i)[0];
  return (await main?.async("string"))?.includes("lastRenderedPageBreak") ?? false;
}

/** Puts equations in their places, ties notes to their marks and gives rows and columns their settings. */
function fillPlaces(body, { math, alt, widths }) {
  for (const place of body.querySelectorAll('span[id^="officeview-head-"], span[id^="officeview-whole-"]')) {
    const row = place.closest("tr");
    if (row) row.dataset[place.id.includes("-head-") ? "heading" : "whole"] = "";
    place.remove();
  }
  for (const place of body.querySelectorAll('span[id^="officeview-widths-"]')) {
    const article = place.closest("section > article");
    if (article) article.dataset.widths = widths.get(place.id);
    place.remove();
  }
  for (const place of body.querySelectorAll('span[id^="officeview-alt-"]')) {
    const image = place.nextElementSibling?.querySelector("img");
    if (image) image.alt = alt.get(place.id) ?? "";
    place.remove();
  }
  for (const place of body.querySelectorAll('span[id^="officeview-math-"]')) {
    const holder = document.createElement("template");
    holder.innerHTML = math.get(place.id) ?? "";
    place.replaceWith(holder.content);
  }
  for (const place of body.querySelectorAll('span[id^="officeview-column-"]')) {
    const paragraph = place.closest("article > *");
    const range = new Range();
    if (paragraph) {
      range.setStartAfter(place);
      range.setEnd(paragraph, paragraph.childNodes.length);
      // A break at the end of a paragraph is for the one after it.
      const next = range.toString().trim() ? paragraph : paragraph.nextElementSibling;
      if (next) next.dataset.column = "";
    }
    place.remove();
  }
  let number = 0;
  for (const section of body.querySelectorAll("section.sheet")) {
    const list = section.querySelector(":scope > ol");
    const marks = [...section.querySelectorAll(':scope > article span[id^="officeview-note-"]')];
    // The renderer leaves out notes the file does not have. Then the order says nothing.
    if (!marks.length || list?.childElementCount !== marks.length) continue;
    list.dataset.notes = "";
    list.start = number + 1;
    marks.forEach((mark, index) => {
      number += 1;
      mark.dataset.note = mark.id;
      const note = list.children[index];
      note.dataset.noteFor = mark.id;
      note.value = number;
      const sign = mark.nextElementSibling?.querySelector("sup") ?? mark.nextElementSibling;
      if (/^\d+$/.test(sign?.textContent ?? "")) sign.textContent = String(number);
    });
  }
}

runFrame(async (bytes, root, hooks) => {
  const view = new FlowView(root, hooks);
  const archive = await JSZip.loadAsync(bytes);
  const paged = await hasSavedPages(archive);
  const { changed, math, alt, widths, fields, sections, tabs, tabDistance, shapes, notes } = await prepareDocx(archive);
  if (changed) bytes = await archive.generateAsync({ type: "uint8array" });
  const model = await renderAsync(bytes, view.body, view.styles, {
    className: "docx",
    inWrapper: false,
    ignoreLastRenderedPageBreak: false,
    // Embedded HTML parts are arbitrary web content; leave them out.
    renderAltChunks: false,
    renderComments: false,
  }).catch((error) => {
    // How the browser starts its report on broken XML.
    throw /^This page contains the following errors/.test(error?.message ?? error) ? problem("damaged") : error;
  });
  // What the renderer writes for a picture that is not in the file.
  for (const image of view.body.querySelectorAll('img[src="null"]')) image.removeAttribute("src");
  const levels = headingLevels(model);
  const levelOf = (node) => levels.get([...node.classList].find((name) => levels.has(name)));
  for (const section of view.body.querySelectorAll("section.docx")) section.classList.add("sheet");
  fillPlaces(view.body, { math, alt, widths });
  placeShapes(view.body, shapes);
  await settle(view.body);
  readyTabs(view.body, tabs);
  setTabs(view.body, tabDistance);
  splitLongPages(view.body, {
    isHeading: (node) => levelOf(node) !== undefined,
    // Word's own breaks win; only pages that clearly overflow are split again.
    tolerance: paged ? 0.15 : 0,
  });
  numberPages([...view.body.querySelectorAll("section.sheet")], fields, sections);
  for (const edge of view.body.querySelectorAll("header, footer")) setTabs(edge, tabDistance);
  settleShapes(view.body);
  view.start();
  return { view, outline: view.outline(levelOf), notes };
});
