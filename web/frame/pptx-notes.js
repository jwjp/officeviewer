// Reads what the speaker wrote for each slide, and the comments on it, both in
// the older form and in the one PowerPoint writes since 2021.
const elements = (node, name) => [...node.getElementsByTagNameNS("*", name)];
const child = (node, name) => [...node?.children ?? []].find((entry) => entry.localName === name);

const wordsOf = (body) => (body ? elements(body, "p") : []).map((paragraph) => elements(paragraph, "*")
  .map((node) => (node.localName === "t" ? node.textContent : node.localName === "br" ? "\n" : "")).join("")).join("\n").trim();

/** The part a link of a slide leads to. */
const partOf = (link) => `ppt/${link.getAttribute("Target").replace(/^(\/ppt\/|\.\.\/)/, "")}`;

/** `slides` are the paths of the slides in order; `read(path)` opens a part. */
export async function readNotes(files, slides, read) {
  const found = [];
  let authors;
  const authorOf = async (id) => {
    authors ??= new Map((await Promise.all(["ppt/commentAuthors.xml", "ppt/authors.xml"].map(read)))
      .flatMap((part) => (part ? [...elements(part, "cmAuthor"), ...elements(part, "author")] : []))
      .map((node) => [node.getAttribute("id"), node.getAttribute("name")]));
    return authors.get(id) ?? "";
  };
  for (const [page, path] of slides.entries()) {
    const rels = files.slideRels.get(path?.replace(/([^/]+)$/, "_rels/$1.rels"));
    if (!rels || !/notesSlide|comment/i.test(rels)) continue;
    const links = elements(new DOMParser().parseFromString(rels, "application/xml"), "Relationship");
    for (const link of links) {
      const kind = /\/(notesSlide|comments?)$/i.exec(link.getAttribute("Type") ?? "")?.[1];
      const part = kind && await read(partOf(link));
      if (!part) continue;
      if (kind === "notesSlide") {
        const body = elements(part, "sp").find((shape) => elements(shape, "ph")[0]?.getAttribute("type") === "body");
        const text = body && wordsOf(child(body, "txBody"));
        if (text) found.push({ kind: "speaker", text, page });
        continue;
      }
      for (const note of [...elements(part, "cm"), ...elements(part, "reply")]) {
        const text = child(note, "text")?.textContent.trim() || wordsOf(child(note, "txBody"));
        if (text) found.push({ text, page, author: await authorOf(note.getAttribute("authorId")), date: note.getAttribute("dt") ?? note.getAttribute("created") ?? "" });
      }
    }
  }
  return found;
}
