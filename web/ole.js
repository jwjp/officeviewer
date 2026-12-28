// Reads OLE compound files, the container of HWP 5 and of protected Office documents.

const FREE = 0xfffffffa;

/** The names in the file and a way to read a stream, or null when it is not such a file. */
export function openOle(bytes) {
  if (bytes.length < 512 || bytes[0] !== 0xd0 || bytes[1] !== 0xcf || bytes[2] !== 0x11 || bytes[3] !== 0xe0) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const sectorSize = 1 << view.getUint16(30, true);
  if (sectorSize !== 512 && sectorSize !== 4096) return null;
  const sectors = Math.ceil(bytes.length / sectorSize);
  const perSector = sectorSize / 4;
  const offsetOf = (sector) => (sector + 1) * sectorSize;
  const read32 = (at) => (at + 4 <= bytes.length ? view.getUint32(at, true) : FREE);

  // Where the table of sectors is. The header has room for 109 places, large files hold the others.
  const tables = [];
  for (let index = 0; index < 109; index += 1) tables.push(read32(76 + index * 4));
  let more = read32(68);
  for (let guard = 0; more < FREE && guard < sectors; guard += 1) {
    for (let index = 0; index < perSector - 1; index += 1) tables.push(read32(offsetOf(more) + index * 4));
    more = read32(offsetOf(more) + (perSector - 1) * 4);
  }
  const nextOf = (sector) => {
    const table = tables[Math.floor(sector / perSector)] ?? FREE;
    return table < FREE ? read32(offsetOf(table) + (sector % perSector) * 4) : FREE;
  };
  /** The sectors of a stream, one after the other. A loop in the file ends after `limit`. */
  const chain = (start, next, limit) => {
    const list = [];
    for (let sector = start; sector < FREE && list.length < limit; sector = next(sector)) list.push(sector);
    return list;
  };
  const join = (list, size, from, step, source = bytes) => {
    const out = new Uint8Array(Math.min(size, list.length * step));
    list.forEach((sector, index) => {
      if (index * step >= out.length) return;
      out.set(source.subarray(from(sector), from(sector) + Math.min(step, out.length - index * step)), index * step);
    });
    return out;
  };

  const entries = [];
  for (const sector of chain(read32(48), nextOf, Math.min(sectors, 4096))) {
    const start = offsetOf(sector);
    if (start + sectorSize > bytes.length) break;
    for (let at = start; at < start + sectorSize; at += 128) {
      const length = view.getUint16(at + 64, true);
      if (length < 2 || length > 64) continue;
      let name = "";
      for (let index = 0; index < length - 2; index += 2) name += String.fromCharCode(view.getUint16(at + index, true));
      entries.push({ name, kind: bytes[at + 66], start: read32(at + 116), size: read32(at + 120) });
    }
  }

  const readLarge = ({ start, size }) => join(chain(start, nextOf, Math.min(sectors, Math.ceil(size / sectorSize))), size, offsetOf, sectorSize);
  let small = null;
  return {
    names: entries.map((entry) => entry.name),
    read(name) {
      const entry = entries.find((item) => item.kind === 2 && item.name === name);
      if (!entry) return null;
      if (entry.size >= read32(56)) return readLarge(entry);
      // Small streams share the stream of the root and have a table of their own.
      const root = entries.find((item) => item.kind === 5);
      if (!root) return null;
      small ??= { data: readLarge(root), table: readLarge({ start: read32(60), size: read32(64) * sectorSize }) };
      const { data, table } = small;
      const next = new DataView(table.buffer);
      const list = chain(entry.start, (sector) => (sector * 4 + 4 <= table.length ? next.getUint32(sector * 4, true) : FREE), Math.ceil(entry.size / 64));
      return join(list, entry.size, (sector) => sector * 64, 64, data);
    },
  };
}
