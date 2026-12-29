// Sheets and texts embedded in OpenDocument files. The picture saved with them
// is often in a form only LibreOffice reads, so they are drawn from their cells.
import { kid, kids, make, px } from "./opendocument.js";

const UNIT = 96 / 2540;
const MOST = { rows: 500, columns: 100 };

/** Which part of the object is seen, in pixels, and which sheet. */
function readView(settings) {
  const items = new Map([...settings?.getElementsByTagName("config:config-item") ?? []].map((node) => [node.getAttribute("config:name"), node.textContent]));
  const [left, top, width, height] = ["Left", "Top", "Width", "Height"].map((name) => (Number(items.get(`VisibleArea${name}`)) || 0) * UNIT);
  return { left, top, width, height, sheet: items.get("ActiveTable") };
}

const flatten = (node, name) => kids(node).flatMap((child) => (child.nodeName === name ? [child] : /^table:table-(header-)?(rows?|columns?)(-group)?$/.test(child.nodeName) ? flatten(child, name) : []));
const repeats = (node, kind) => Math.max(1, Number(node.getAttribute(`table:number-${kind}-repeated`)) || 1);

/** A copy with only the rows and columns that are seen, each written out. Gives where they start. */
function seenPart(source, styles, { left, top, right, bottom }) {
  const table = source.cloneNode(false);
  const sizeOf = (node, family, name) => px(styles.props(styles.chain(family, node.getAttribute("table:style-name")), family)[name]) ?? 0;
  const pick = (nodes, kind, from, to, most, measure) => {
    const picked = [];
    let [at, start, index] = [0, 0, 0];
    for (const node of nodes) {
      const isHidden = /^(collapse|filter)$/.test(node.getAttribute("table:visibility") ?? "");
      const size = isHidden ? 0 : measure(node);
      const count = repeats(node, kind);
      // Whole runs before the part that is seen are passed over at once.
      const passed = size ? Math.min(count, Math.max(0, Math.floor((from - at) / size + 0.01))) : isHidden ? count : 0;
      at += passed * size;
      if (!picked.length) start = at;
      for (let copy = passed; copy < count && at < to - 0.5 && picked.length < most; copy += 1) {
        picked.push({ node, index: index + copy });
        at += size;
      }
      index += count;
      if (at >= to - 0.5 || picked.length >= most) break;
    }
    return { picked, start };
  };
  const columns = pick(flatten(source, "table:table-column"), "columns", left, right, MOST.columns, (node) => sizeOf(node, "table-column", "style:column-width"));
  const rows = pick(flatten(source, "table:table-row"), "rows", top, bottom, MOST.rows, (node) => sizeOf(node, "table-row", "style:row-height"));
  const single = (node, kind, isDeep) => {
    const copy = node.cloneNode(isDeep);
    copy.removeAttribute(`table:number-${kind}-repeated`);
    return copy;
  };
  for (const { node } of columns.picked) table.append(single(node, "columns", false));
  for (const { node } of rows.picked) {
    const row = single(node, "rows", false);
    const cells = [];
    for (const cell of kids(node)) {
      for (let copy = Math.min(repeats(cell, "columns"), MOST.columns * 2); copy > 0; copy -= 1) cells.push(cell);
    }
    for (const { index } of columns.picked) if (cells[index]) row.append(single(cells[index], "columns", true));
    table.append(row);
  }
  return { table, left: columns.start, top: rows.start };
}

/** The object as an element that fills its frame, or null when it is of another kind. */
export async function embeddedPicture(Converter, { zip, folder, content, read, width, height }) {
  const body = kid(content, "office:body")?.firstElementChild;
  if (!(width > 0 && height > 0) || !["office:spreadsheet", "office:text"].includes(body?.nodeName)) return null;
  const converter = new Converter(zip, content, await read(zip, `${folder}/styles.xml`), body.nodeName);
  const view = readView(await read(zip, `${folder}/settings.xml`).catch(() => null));
  if (!(view.width > 0 && view.height > 0)) Object.assign(view, { left: 0, top: 0, width, height });
  const inner = make("span");
  let [left, top] = [0, 0];
  if (body.nodeName === "office:spreadsheet") {
    const sheets = kids(body, "table:table");
    const sheet = sheets.find((node) => node.getAttribute("table:name") === view.sheet) ?? sheets[0];
    if (!sheet) return null;
    const part = seenPart(sheet, converter.styles, { left: view.left, top: view.top, right: view.left + view.width, bottom: view.top + view.height });
    [left, top] = [part.left - view.left, part.top - view.top];
    // Cells give their text its look, as shapes of a presentation do.
    converter.shapeText = { chain: [] };
    const { cell: draw } = converter;
    converter.cell = function cell(source, row, chain) {
      draw.call(this, source, row, chain);
      const [made, looks, text] = [row.lastElementChild, this.styles.props(chain, "table-cell"), this.styles.props(chain, "paragraph")];
      if (!/^(top|middle)$/.test(looks["style:vertical-align"] ?? "")) made.style.verticalAlign = "bottom";
      if (looks["fo:wrap-option"] !== "wrap") made.style.whiteSpace = "pre";
      const isNumber = !["string", "boolean", null].includes(source.getAttribute("office:value-type"));
      for (const paragraph of made.children) {
        if (made.style.whiteSpace) paragraph.style.whiteSpace = "pre";
        // Rows are as high as the file says, so lines must not be higher than in a sheet.
        paragraph.style.lineHeight = "1.05";
        if (isNumber && (!text["fo:text-align"] || looks["style:text-align-source"] === "value-type")) paragraph.style.textAlign = "right";
      }
    };
    converter.table(part.table, converter.into(inner));
  } else {
    converter.blocks(body, converter.into(inner));
    inner.style.width = `${view.width}px`;
    // What is seen of a text starts at the corner of its page.
    const { props } = converter.layoutOf([...converter.styles.masters.keys()][0]);
    [left, top] = ["left", "top"].map((side) => px(props[`fo:margin-${side}`]) ?? px(props["fo:margin"]) ?? 0);
  }
  await Promise.all(converter.pictures);
  inner.style.cssText += `; display: block; position: absolute; left: 0; top: 0; transform-origin: 0 0; transform: scale(${width / view.width}, ${height / view.height}) translate(${left}px, ${top}px)`;
  const holder = make("span", "embedded");
  holder.style.cssText = "position: absolute; inset: 0; overflow: hidden; text-align: left";
  holder.append(inner);
  return holder;
}
