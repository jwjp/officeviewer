// Decides what a file is from its bytes. The extension is never trusted.
import { openOle } from "./ole.js";

export const MAX_FILE_BYTES = 200 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 20000;
const MAX_ZIP_UNPACKED = 1024 * 1024 * 1024;

const startsWith = (bytes, text, at = 0) =>
  [...text].every((char, index) => bytes[at + index] === char.charCodeAt(0));

function hasPdfHeader(bytes) {
  // Readers accept a header that starts anywhere in the first 1024 bytes.
  const end = Math.min(bytes.length - 4, 1024);
  for (let at = 0; at < end; at += 1) if (startsWith(bytes, "%PDF-", at)) return true;
  return false;
}

/** Names and declared sizes from the ZIP central directory, or null. */
export function readZipEntries(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const lowest = Math.max(0, bytes.length - 22 - 65535);
  let end = bytes.length - 22;
  while (end >= lowest && view.getUint32(end, true) !== 0x06054b50) end -= 1;
  if (end < lowest || end < 0) return null;
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const entries = [];
  const decoder = new TextDecoder();
  for (let index = 0; index < count; index += 1) {
    if (at + 46 > bytes.length || view.getUint32(at, true) !== 0x02014b50) return null;
    const nameLength = view.getUint16(at + 28, true);
    entries.push({
      name: decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength)),
      method: view.getUint16(at + 10, true),
      packed: view.getUint32(at + 20, true),
      size: view.getUint32(at + 24, true),
      start: view.getUint32(at + 42, true),
    });
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return entries;
}

/** The text of a small ZIP entry, or "" when it is missing or cannot be read. */
export async function readSmallEntry(bytes, entry, limit = 1024) {
  if (!entry || entry.packed > limit || entry.start + 30 > bytes.length) return "";
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const from = entry.start + 30 + view.getUint16(entry.start + 26, true) + view.getUint16(entry.start + 28, true);
  const data = bytes.slice(from, from + entry.packed);
  if (entry.method === 0) return new TextDecoder().decode(data);
  if (entry.method !== 8) return "";
  try {
    return await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).text();
  } catch {
    return "";
  }
}

/**
 * Resolves to { format } for a supported document, { locked } with the kind of
 * protection for one that needs a password first, otherwise { problem }.
 */
export async function detectFormat(bytes) {
  if (hasPdfHeader(bytes)) return { format: "pdf" };
  if (startsWith(bytes, "HWP Document File")) return { format: "hwp" };

  const ole = openOle(bytes);
  if (ole) {
    const names = new Set(ole.names);
    if (names.has("FileHeader") && names.has("DocInfo")) return { format: "hwp" };
    if (names.has("EncryptedPackage")) return { locked: "office" };
    if (names.has("WordDocument")) return { problem: "legacyDoc" };
    if (names.has("PowerPoint Document")) return { problem: "legacyPpt" };
    if (names.has("Workbook") || names.has("Book")) return { problem: "spreadsheet" };
    return { problem: "unknown" };
  }

  if (startsWith(bytes, "{\\rtf")) return { format: "rtf" };

  if (startsWith(bytes, "PK")) {
    const entries = readZipEntries(bytes);
    if (!entries) return { problem: "damaged" };
    const unpacked = entries.reduce((sum, entry) => sum + entry.size, 0);
    if (entries.length > MAX_ZIP_ENTRIES || unpacked > MAX_ZIP_UNPACKED) {
      return { problem: "tooLargeUnpacked" };
    }
    const has = (test) => entries.some((entry) => test(entry.name));
    if (has((name) => /^Contents\/(section\d+|header)\.xml$/i.test(name))) return { format: "hwpx" };
    if (has((name) => /^word\/document\d*\.xml$/i.test(name))) return { format: "docx" };
    if (has((name) => /^ppt\/presentation\.xml$/i.test(name))) return { format: "pptx" };
    if (has((name) => name === "META-INF/container.xml")) return { format: "epub" };
    // This entry should come first and uncompressed, but files that were packed again often differ.
    const label = await readSmallEntry(bytes, entries.find((entry) => entry.name === "mimetype"));
    if (label.startsWith("application/vnd.oasis.opendocument.")) {
      const format = label.includes(".opendocument.text") ? "odt" : label.includes(".opendocument.presentation") ? "odp" : null;
      const manifest = format && await readSmallEntry(bytes, entries.find((entry) => entry.name === "META-INF/manifest.xml"), 4 * 1024 * 1024);
      if (format) return manifest.includes("encryption-data") ? { locked: "odf" } : { format };
      return { problem: label.includes(".spreadsheet") ? "spreadsheet" : "notYet" };
    }
    if (has((name) => /^xl\/workbook\./i.test(name))) return { problem: "spreadsheet" };
  }
  return { problem: "unknown" };
}
