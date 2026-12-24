import { renderAsync } from "docx-preview";
import JSZip from "jszip";
import { prepareDocx } from "./docx-prepare.js";
import { FlowView, settle } from "./flow-view.js";
import { splitLongPages } from "./paginate.js";
import { runFrame } from "./runtime.js";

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

runFrame(async (bytes, root, hooks) => {
  const view = new FlowView(root, hooks);
  const archive = await JSZip.loadAsync(bytes);
  const paged = await hasSavedPages(archive);
  if (await prepareDocx(archive)) bytes = await archive.generateAsync({ type: "uint8array" });
  const model = await renderAsync(bytes, view.body, view.styles, {
    className: "docx",
    inWrapper: false,
    ignoreLastRenderedPageBreak: false,
    // Embedded HTML parts are arbitrary web content; leave them out.
    renderAltChunks: false,
    renderComments: false,
  });
  const levels = headingLevels(model);
  const levelOf = (node) => levels.get([...node.classList].find((name) => levels.has(name)));
  for (const section of view.body.querySelectorAll("section.docx")) section.classList.add("sheet");
  await settle(view.body);
  splitLongPages(view.body, {
    isHeading: (node) => levelOf(node) !== undefined,
    // Word's own breaks win; only pages that clearly overflow are split again.
    tolerance: paged ? 0.15 : 0,
  });
  view.start();
  return { view, outline: view.outline(levelOf) };
});
