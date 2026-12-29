// The title, author and date a document gives for itself. Only read from small
// XML parts, so the document does not have to be unpacked for it.
import { readZipEntries, readSmallEntry } from "./formats.js";

const LIMIT = 256 * 1024;

const textOf = (xml, ...names) => {
  for (const name of names) {
    const text = [...xml.getElementsByTagNameNS("*", name)].map((element) => element.textContent.trim()).find(Boolean);
    if (text) return text.slice(0, 500);
  }
  return undefined;
};

/** { title, author, modified } of a DOCX, PPTX, ODT, ODP or EPUB file, as far as they are there. */
export async function readAbout(bytes, format) {
  const entries = ["docx", "pptx", "odt", "odp", "epub"].includes(format) && readZipEntries(bytes);
  if (!entries) return {};
  const read = async (name) => new DOMParser().parseFromString(
    await readSmallEntry(bytes, entries.find((entry) => entry.name === name), LIMIT) || "<none/>", "application/xml");
  let name = { docx: "docProps/core.xml", pptx: "docProps/core.xml", odt: "meta.xml", odp: "meta.xml" }[format];
  if (format === "epub") {
    name = (await read("META-INF/container.xml")).getElementsByTagNameNS("*", "rootfile")[0]?.getAttribute("full-path");
  }
  const xml = await read(name);
  return {
    title: textOf(xml, "title"),
    author: textOf(xml, "creator", "initial-creator"),
    // In a book, dates say when it was published.
    modified: format === "epub" ? undefined : dateOf(textOf(xml, "modified", "date")),
  };
}

/** A date from ISO text or the form PDF uses (D:20261228093000+09'00'). */
export function dateOf(text) {
  if (!text) return undefined;
  const pdf = /^D:(\d{4})(\d\d)?(\d\d)?(\d\d)?(\d\d)?(\d\d)?(?:(Z)|([+-]\d\d)'?(\d\d)?)?/.exec(text);
  const [, year, month = "01", day = "01", hour = "00", minute = "00", second = "00", zulu, zone, rest = "00"] = pdf ?? [];
  const date = new Date(pdf ? `${year}-${month}-${day}T${hour}:${minute}:${second}${zone ? `${zone}:${rest}` : zulu ?? ""}` : text);
  return Number.isNaN(date.getTime()) ? undefined : date;
}
