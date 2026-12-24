// Decides what a file is from its bytes. The extension is never trusted.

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

/** The text of a very small ZIP entry, or "" when it is missing or cannot be read. */
async function readSmallEntry(bytes, entry) {
  if (!entry || entry.packed > 1024 || entry.start + 30 > bytes.length) return "";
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

/** Stream names from the directory of an OLE compound file. */
export function readOleNames(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 512) return [];
  const sectorSize = 1 << view.getUint16(30, true);
  if (sectorSize !== 512 && sectorSize !== 4096) return [];
  const offsetOf = (sector) => (sector + 1) * sectorSize;
  const nextSector = (sector) => {
    const perSector = sectorSize / 4;
    const block = Math.floor(sector / perSector);
    if (block >= 109) return -1;
    const at = offsetOf(view.getUint32(76 + block * 4, true)) + (sector % perSector) * 4;
    return at + 4 <= bytes.length ? view.getUint32(at, true) : -1;
  };
  const names = [];
  let sector = view.getUint32(48, true);
  for (let guard = 0; guard < 256 && sector >= 0 && sector < 0xfffffffa; guard += 1) {
    const start = offsetOf(sector);
    if (start + sectorSize > bytes.length) break;
    for (let at = start; at < start + sectorSize; at += 128) {
      const length = view.getUint16(at + 64, true);
      if (length < 2 || length > 64) continue;
      let name = "";
      for (let index = 0; index < length - 2; index += 2) {
        name += String.fromCharCode(view.getUint16(at + index, true));
      }
      names.push(name);
    }
    sector = nextSector(sector);
  }
  return names;
}

/** Resolves to { format } for a supported document, otherwise { problem }. */
export async function detectFormat(bytes) {
  if (hasPdfHeader(bytes)) return { format: "pdf" };
  if (startsWith(bytes, "HWP Document File")) return { format: "hwp" };

  if (bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) {
    const names = new Set(readOleNames(bytes));
    if (names.has("FileHeader") && names.has("DocInfo")) return { format: "hwp" };
    if (names.has("EncryptedPackage")) return { problem: "encryptedOffice" };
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
      if (label.includes(".opendocument.text")) return { format: "odt" };
      if (label.includes(".opendocument.presentation")) return { format: "odp" };
      return { problem: label.includes(".spreadsheet") ? "spreadsheet" : "notYet" };
    }
    if (has((name) => /^xl\/workbook\./i.test(name))) return { problem: "spreadsheet" };
  }
  return { problem: "unknown" };
}
