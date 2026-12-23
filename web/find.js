// Text search that ignores case and white space. PDF and HWP store a line as
// many small runs, so spaces and line breaks in the source are not reliable.

const BREAK = "\u0000";
// Some PDF files store a space as a control character.
const SKIPPED = /[\s\u0000-\u001f]/;

/** Joins items into searchable text and remembers where each character was. */
export function buildIndex(items, separate = false) {
  let text = "";
  const itemOf = [];
  const offsetOf = [];
  items.forEach((item, itemIndex) => {
    const source = item.str;
    for (let offset = 0; offset < source.length; offset += 1) {
      if (SKIPPED.test(source[offset])) continue;
      const lower = source[offset].toLowerCase();
      for (let copy = 0; copy < lower.length; copy += 1) {
        itemOf.push(itemIndex);
        offsetOf.push(offset);
      }
      text += lower;
    }
    if (separate || item.breakAfter) {
      text += BREAK;
      itemOf.push(itemIndex);
      offsetOf.push(source.length);
    }
  });
  return { text, itemOf, offsetOf };
}

export const normalizeQuery = (query) => query.replace(new RegExp(SKIPPED, "g"), "").toLowerCase();

/** Matches as { from: { item, offset }, to: { item, offset } }, `to` exclusive. */
export function findMatches(index, query, limit = Infinity) {
  const needle = normalizeQuery(query);
  const matches = [];
  if (!needle) return matches;
  let at = index.text.indexOf(needle);
  while (at !== -1 && matches.length < limit) {
    const last = at + needle.length - 1;
    matches.push({
      from: { item: index.itemOf[at], offset: index.offsetOf[at] },
      to: { item: index.itemOf[last], offset: index.offsetOf[last] + 1 },
    });
    at = index.text.indexOf(needle, last + 1);
  }
  return matches;
}

/** Paints match ranges with the CSS Custom Highlight API where it exists. */
export function paintRanges(all, current) {
  if (typeof Highlight === "undefined" || !CSS.highlights) return;
  CSS.highlights.set("find", new Highlight(...all));
  const active = new Highlight(...(current ? [current] : []));
  active.priority = 1;
  CSS.highlights.set("find-current", active);
}
