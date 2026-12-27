// The web version has a page for every language and format, and works offline. site/build.mjs marks
// its pages with data-site; the desktop app and the test server for web/ have no such mark.
const page = globalThis.document?.documentElement;

export const isSite = page?.dataset.site !== undefined;
/** Opened from the start menu or home screen: one window without the texts and links of the pages. */
export const isInstalled = isSite && matchMedia("(display-mode: standalone)").matches;
export const pageLanguage = isSite && !isInstalled ? page.lang : null;
const other = page?.dataset.other;

/** The first page has no language in its address, so it follows an earlier choice. */
export function followLanguage(chosen) {
  if (pageLanguage && page.dataset.home !== undefined && chosen && chosen !== pageLanguage) location.replace(other);
}

/** Moves to the same page in the other language. Returns false where there is none. */
export function openOtherLanguage() {
  if (!pageLanguage) return false;
  location.assign(other);
  return true;
}

export async function startSite(openFile) {
  if (!isSite) return;
  globalThis.launchQueue?.setConsumer(async ({ files }) => { if (files[0]) openFile(await files[0].getFile()); });
  try {
    await navigator.serviceWorker.register(new URL("./sw.js", import.meta.url));
    const { active } = await navigator.serviceWorker.ready;
    const keepEverything = () => active.postMessage("keep-everything");
    if (isInstalled) keepEverything();
    else addEventListener("appinstalled", keepEverything);
  } catch { /* It works online without it. */ }
}
