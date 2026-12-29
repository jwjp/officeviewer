// Remembers where the reader stopped in the last documents. Kept on this
// device only, under a fingerprint: neither the name nor the text is stored.
const KEY = "officeview.places";
const MAX_DOCUMENTS = 50;
const SAMPLE = 64 * 1024;

function load() {
  try {
    const places = JSON.parse(localStorage.getItem(KEY));
    return Array.isArray(places) ? places : [];
  } catch {
    return [];
  }
}

function save(places) {
  try { localStorage.setItem(KEY, JSON.stringify(places)); } catch { /* Not kept. */ }
}

/** Names a document by its size, start and end. Null where the browser offers no hashes. */
export async function fingerprint(bytes) {
  if (!globalThis.crypto?.subtle) return null;
  const parts = new Uint8Array(await new Blob([`${bytes.length} `, bytes.subarray(0, SAMPLE), bytes.subarray(-SAMPLE)]).arrayBuffer());
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", parts));
  return [...hash.subarray(0, 12)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The place as { page, ratio }, or null. */
export function placeOf(id) {
  const [, page, ratio] = load().find((entry) => Array.isArray(entry) && entry[0] === id) ?? [];
  return Number.isInteger(page) && Number.isFinite(ratio) ? { page, ratio } : null;
}

export function keepPlace(id, { page, ratio }) {
  const others = load().filter((entry) => Array.isArray(entry) && entry[0] !== id);
  // Nothing has to be remembered about the beginning.
  const own = page > 0 || ratio > 0.05 ? [[id, page, Math.round(ratio * 1000) / 1000]] : [];
  save([...own, ...others].slice(0, MAX_DOCUMENTS));
}

export function forgetPlaces() {
  try { localStorage.removeItem(KEY); } catch { /* There is nothing to forget. */ }
}
