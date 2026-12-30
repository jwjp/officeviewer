import { dateOf, readAbout } from "./about.js";
import { MAX_FILE_BYTES, detectFormat } from "./formats.js";
import { applyLanguage, switchLanguage, t } from "./i18n.js";
import { PagedView } from "./paged-view.js";
import { fingerprint, forgetPlaces, keepPlace, placeOf } from "./places.js";
import { reloadOf, shortcutOf } from "./shortcuts.js";
import { editInHanpen, isSite, openOtherLanguage, startSite } from "./site.js";

const $ = (id) => document.getElementById(id);
const invoke = window.__TAURI__?.core?.invoke;
const TITLE = document.title;
const FRAMED = ["docx", "odt", "rtf", "epub", "pptx", "odp"];
const SLIDES = ["pptx", "odp"];
const NOTES = { pdf: "notePdf", hwp: "noteHwp", hwpx: "noteHwp", docx: "noteDocx", odt: "noteOdt", rtf: "noteRtf", epub: "noteEpub", pptx: "notePptx", odp: "noteOdp" };

// The contents cover the document there. The same width is in app.css.
const NARROW = matchMedia("(max-width: 600px)");

let view = null;
let current = null;
let problem = null;
let openToken = 0;
let noticeTimer = 0;
let findTimer = 0;
let placeTimer = 0;

class Problem extends Error {
  constructor(key) {
    super(key);
    this.key = key;
  }
}

// Opening

async function openDocument(name, read) {
  const token = ++openToken;
  $("passwordDialog").close();
  closeDocument();
  showBusy(t("loading"));
  try {
    let bytes = await read();
    if (token !== openToken) return;
    if (bytes.length > MAX_FILE_BYTES) throw new Problem("tooLarge");
    const size = bytes.length;
    const id = await fingerprint(bytes).catch(() => null);
    let found = await detectFormat(bytes);
    if (token !== openToken) return;
    if (found.locked) {
      const { unlock } = await import("./engines/unlock.js");
      bytes = await unlock(bytes, found.locked, askPassword);
      if (token !== openToken) return;
      found = await detectFormat(bytes);
      if (token !== openToken) return;
    }
    if (!found.format) throw new Problem(found.problem ?? "encryptedOffice");
    if (found.format.startsWith("hwp")) showBusy(t("loadingHwp"));
    $("viewer").hidden = false;
    $("welcome").hidden = true;
    const place = id && !SLIDES.includes(found.format) ? placeOf(id) : null;
    const opened = await openView(found.format, bytes);
    if (token !== openToken) return opened.view.destroy();
    view = opened.view;
    current = { ...current, name, size, id, format: found.format, about: opened.about, read };
    showDocument(opened.outline ?? []);
    // Reading the notes of a long document takes a moment, and nobody waits for them.
    Promise.resolve(opened.notes).then((notes) => { if (token === openToken) showNotes(notes ?? []); }, (error) => console.warn("Notes could not be read", error));
    if (place) {
      view.setPlace(place);
      notify(t("resumed"));
    }
  } catch (error) {
    if (token !== openToken) return;
    closeDocument();
    if (error.code === "cancelled") showWelcome();
    else showProblem(error);
  } finally {
    if (token === openToken) $("busy").hidden = true;
  }
}

async function openView(format, bytes) {
  const hooks = {
    onPage: showPage,
    onZoom: showZoom,
    onFind: showFind,
    onLink: followLink,
    onKey: runAction,
    onTrail: ({ possible }) => { $("backButton").hidden = !possible; },
    onPlace: savePlace,
    onScroll: () => {
      clearTimeout(placeTimer);
      placeTimer = setTimeout(() => { if (view) savePlace(view.place()); }, 300);
    },
    onDrop: openDropped,
    onPageError: ({ page }) => notify(t("pageFailed", { page: page + 1 })),
  };
  if (FRAMED.includes(format)) {
    const { openFramed } = await import("./engines/framed.js");
    // The frame takes the bytes away.
    const about = await readAbout(bytes, format).catch(() => ({}));
    return { ...await openFramed(bytes, format, $("viewer"), hooks), about };
  }
  const options = { askPassword, onLink: followLink };
  const doc = format === "pdf"
    ? await (await import("./engines/pdf.js")).openPdf(bytes, options)
    : await (await import("./engines/hwp.js")).openHwp(bytes, options);
  const [outline, about] = await Promise.all([doc.outline().catch(() => []), doc.about().catch(() => ({}))]);
  return { view: new PagedView($("viewer"), doc, hooks), outline, about, notes: doc.notes() };
}

function savePlace(place) {
  if (current?.id && place && !SLIDES.includes(current.format)) keepPlace(current.id, place);
}

const openFile = (file) => openDocument(file.name, async () => {
  if (file.size > MAX_FILE_BYTES) throw new Problem("tooLarge");
  return new Uint8Array(await file.arrayBuffer());
});

async function chooseFile() {
  if (!invoke) return $("fileInput").click();
  try {
    const picked = await invoke("pick_document");
    if (picked) await openPath(picked);
  } catch (error) {
    showProblem(error);
  }
}

const openPath = ({ id, name }) => openDocument(name, async () => {
  try {
    return new Uint8Array(await invoke("read_document", { id }));
  } catch (error) {
    throw ["missing", "tooLarge"].includes(error) ? new Problem(error) : error;
  }
});

// The desktop app can find out where a dropped file is, which it needs to list it and to open it
// again after an update.
let dropped = null;
function openDropped(file) {
  const shell = invoke && window.chrome?.webview;
  if (!shell?.postMessageWithAdditionalObjects) return openFile(file);
  dropped = file;
  // Only text gets past the handler that Tauri has for these messages.
  shell.postMessageWithAdditionalObjects("drop", [file]);
}
window.addEventListener("shelldrop", ({ detail }) => (detail ? openPath(detail) : openFile(dropped)));

function closeDocument() {
  clearTimeout(placeTimer);
  view?.destroy();
  view = null;
  current = null;
  problem = null;
  $("viewer").replaceChildren();
  for (const id of ["viewer", "tools", "outline", "outlineButton", "notes", "notesButton", "presentButton", "rotateButton", "backButton", "problem", "welcome"]) $(id).hidden = true;
  for (const id of ["pagesButton", "outlineButton", "notesButton"]) $(id).setAttribute("aria-pressed", "false");
  $("findInput").value = "";
  $("findCount").textContent = "";
  $("fileName").textContent = "";
  $("fileName").hidden = true;
  document.title = TITLE;
}

// Screen state

function showDocument(outline) {
  $("tools").hidden = false;
  $("fileName").textContent = current.name;
  $("fileName").title = current.name;
  $("fileName").hidden = false;
  const frame = $("viewer").querySelector("iframe");
  if (frame) frame.title = current.name;
  else $("viewer").querySelector(".scroller").setAttribute("aria-label", current.name);
  document.title = `${current.name} - Officeview`;
  $("presentButton").hidden = !SLIDES.includes(current.format);
  $("editButton").hidden = !isSite || !current.format.startsWith("hwp");
  $("rotateButton").hidden = current.format !== "pdf";
  $("pagesButton").hidden = ["docx", "odt", "rtf", "epub"].includes(current.format);
  labelPages();
  $("outlineButton").hidden = outline.length === 0;
  $("outline").replaceChildren(...outline.map((entry) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = entry.title;
    button.style.paddingLeft = `${8 + Math.min(entry.level, 6) * 14}px`;
    button.addEventListener("click", () => {
      view?.goTo(entry.page);
      if (NARROW.matches) toggleList("outline", false);
    });
    return button;
  }));
  view.focus();
}

/** What the speaker or others wrote beside the text. */
function showNotes(notes) {
  current.notes = notes;
  $("notesButton").hidden = notes.length === 0;
  $("notes").replaceChildren(...notes.map(({ kind, text, author, date, page }) => {
    const button = document.createElement("button");
    button.type = "button";
    const about = document.createElement("small");
    about.textContent = kind === "speaker" ? t("speakerNotes", { page: page + 1 }) : [author, shortDate(dateOf(date))].filter(Boolean).join(" · ");
    button.append(about, text);
    button.addEventListener("click", () => {
      view?.goTo(page);
      if (NARROW.matches) toggleList("notes", false);
    });
    return button;
  }));
}

const shortDate = (date) => date?.toLocaleString(document.documentElement.lang, { dateStyle: "medium", timeStyle: "short" });

/** The contents and the notes share one place. */
function toggleList(name, visible) {
  for (const id of ["outline", "notes"]) {
    const isShown = visible && id === name;
    $(id).hidden = !isShown;
    $(`${id}Button`).setAttribute("aria-pressed", String(isShown));
  }
}

/** Books are counted in chapters. */
function labelPages() {
  const book = current?.format === "epub";
  $("pageInput").title = t(book ? "part" : "page");
  $("pageInput").setAttribute("aria-label", $("pageInput").title);
  $("infoPagesLabel").textContent = t(book ? "infoParts" : "infoPages");
}

async function showWelcome() {
  $("welcome").hidden = false;
  if (!invoke) return;
  const items = await invoke("recent_documents").catch(() => []);
  $("recent").hidden = items.length === 0;
  $("recentList").replaceChildren(...items.map((item) => {
    const row = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = item.name;
    button.title = item.folder;
    button.addEventListener("click", () => openPath(item));
    row.append(button);
    return row;
  }));
}

function showProblem(error) {
  problem = error;
  const known = Boolean(error.key);
  $("problem").hidden = false;
  $("welcome").hidden = true;
  $("problemText").textContent = t(known ? error.key : "failed");
  $("problemDetails").hidden = known;
  $("problemRaw").textContent = String(error?.message ?? error);
}

function showBusy(text) {
  $("busyText").textContent = text;
  $("busy").hidden = false;
}

function notify(text) {
  $("notice").textContent = text;
  $("notice").hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { $("notice").hidden = true; }, 5000);
}

function showPage({ page, count }) {
  current = { ...current, page, count };
  if (document.activeElement !== $("pageInput")) $("pageInput").value = String(page + 1);
  $("pageCount").textContent = `/ ${count}`;
}

function showZoom({ percent, mode }) {
  $("zoomNow").textContent = `${percent}%`;
  $("zoomSelect").value = mode === "custom" ? "now" : mode;
}

function showFind({ index, total, busy }) {
  $("findCount").textContent = !$("findInput").value.trim() ? ""
    : total ? `${index + 1}/${total}${busy ? "…" : ""}` : busy ? "…" : t("findNone");
}

// Dialogs

function askPassword(wasWrong) {
  const dialog = $("passwordDialog");
  $("passwordInput").value = "";
  $("passwordWrong").hidden = !wasWrong;
  dialog.returnValue = "";
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener("close", () => {
      const password = $("passwordInput").value;
      $("passwordInput").value = "";
      resolve(dialog.returnValue === "ok" ? password : null);
    }, { once: true });
  });
}

function followLink({ url, page, spot }) {
  if (Number.isInteger(page)) return view?.goTo({ page, spot });
  if ($("linkDialog").open) return undefined;
  let target = null;
  try { target = new URL(url); } catch { /* Relative links have no base here. */ }
  if (!target || !["http:", "https:", "mailto:"].includes(target.protocol)) return notify(t("linkBlocked"));
  $("linkUrl").textContent = target.href;
  $("linkDialog").showModal();
  return undefined;
}

function showInfo() {
  $("infoName").textContent = current.name;
  $("infoFormat").textContent = current.format.toUpperCase();
  $("infoSize").textContent = current.size < 1024 * 1024
    ? `${Math.max(1, Math.round(current.size / 1024))} KB`
    : `${(current.size / 1024 / 1024).toFixed(1)} MB`;
  $("infoPages").textContent = String(current.count);
  const { title, author, modified } = current.about ?? {};
  const facts = { infoTitle: title, infoAuthor: author, infoModified: shortDate(modified) };
  for (const [id, text] of Object.entries(facts)) {
    $(id).textContent = text ?? "";
    $(id).hidden = $(`${id}Label`).hidden = !text;
  }
  $("infoNote").textContent = t(NOTES[current.format]);
  $("infoDialog").showModal();
}

async function print() {
  if (!view) return;
  // Another document may be opened meanwhile. Then the screen belongs to that one.
  const printed = view;
  const progress = (page, count) => { if (view === printed) showBusy(`${t("printing")} ${page} / ${count}`); };
  showBusy(t("printing"));
  try {
    await printed.print(progress);
  } catch (error) {
    if (view !== printed) return;
    console.error(error);
    notify(t("printFailed"));
  } finally {
    if (view === printed) $("busy").hidden = true;
  }
}

// Controls

function runAction(action) {
  if (action === "open") return chooseFile();
  if (!view) return undefined;
  const actions = {
    find: () => { $("findInput").focus(); $("findInput").select(); },
    print,
    fit: () => view.setZoom("width"),
    zoomIn: () => view.zoomBy(1.2),
    zoomOut: () => view.zoomBy(1 / 1.2),
    findNext: () => view.findStep(1),
    findPrevious: () => view.findStep(-1),
    back: () => view.back(),
    present,
  };
  return Object.hasOwn(actions, action) ? actions[action]() : undefined;
}

function present() {
  if (SLIDES.includes(current?.format)) view.present().catch((error) => console.error(error));
}

const onClick = (id, action) => $(id).addEventListener("click", action);
onClick("openButton", chooseFile);
onClick("chooseButton", chooseFile);
onClick("zoomInButton", () => runAction("zoomIn"));
onClick("zoomOutButton", () => runAction("zoomOut"));
onClick("findNextButton", () => runAction("findNext"));
onClick("findPreviousButton", () => runAction("findPrevious"));
onClick("printButton", print);
onClick("editButton", () => {
  const { name, read } = current;
  if (!editInHanpen(name, read)) notify(t("popupBlocked"));
});
onClick("presentButton", present);
onClick("backButton", () => { runAction("back"); view?.focus(); });
onClick("rotateButton", () => view?.rotate());
onClick("infoButton", showInfo);
onClick("passwordCancel", () => $("passwordDialog").close(""));
onClick("clearRecentButton", async () => { await invoke("clear_recent"); forgetPlaces(); showWelcome(); });
onClick("linkOpen", () => {
  const url = $("linkUrl").textContent;
  $("linkDialog").close();
  if (invoke) invoke("open_link", { url }).catch(() => notify(t("linkBlocked")));
  else window.open(url, "_blank", "noopener,noreferrer");
});
onClick("pagesButton", ({ currentTarget }) => {
  const visible = currentTarget.getAttribute("aria-pressed") !== "true";
  currentTarget.setAttribute("aria-pressed", String(visible));
  view.setSide(visible);
});
onClick("outlineButton", () => toggleList("outline", $("outline").hidden));
onClick("notesButton", () => toggleList("notes", $("notes").hidden));
onClick("languageButton", () => {
  switchLanguage();
  if (!$("welcome").hidden && openOtherLanguage()) return;
  labelPages();
  if (current?.notes) showNotes(current.notes);
  if (problem) showProblem(problem);
});

$("zoomSelect").addEventListener("change", ({ target }) => {
  view.setZoom(Number(target.value) || target.value);
});
$("pageInput").addEventListener("change", ({ target }) => {
  const page = Number.parseInt(target.value, 10);
  if (page) view.goTo(page - 1);
  target.value = String((current.page ?? 0) + 1);
});
$("pageInput").addEventListener("keydown", (event) => { if (event.key === "Enter") event.target.blur(); });
$("pageInput").addEventListener("focus", ({ target }) => target.select());

$("findInput").addEventListener("input", ({ target }) => {
  clearTimeout(findTimer);
  findTimer = setTimeout(() => view?.find(target.value), 200);
});
$("findInput").addEventListener("keydown", (event) => {
  if (event.key !== "Enter" || event.isComposing) return;
  event.preventDefault();
  view?.findStep(event.shiftKey ? -1 : 1);
});
$("findForm").addEventListener("submit", (event) => event.preventDefault());

$("fileInput").addEventListener("change", ({ target }) => {
  if (target.files[0]) openFile(target.files[0]);
  target.value = "";
});
document.addEventListener("dragover", (event) => {
  event.preventDefault();
  document.body.classList.add("dragging");
});
document.addEventListener("dragleave", (event) => {
  if (!event.relatedTarget) document.body.classList.remove("dragging");
});
document.addEventListener("drop", (event) => {
  event.preventDefault();
  document.body.classList.remove("dragging");
  const file = event.dataTransfer?.files?.[0];
  if (file) openDropped(file);
});
document.addEventListener("keydown", (event) => {
  // Loading the page again would lose the document. In a browser that is up to the reader.
  const reload = invoke ? reloadOf(event) : null;
  if (reload) event.preventDefault();
  if (document.querySelector("dialog[open]")) return;
  const action = shortcutOf(event) ?? reload;
  // Without a way back in the document, the key belongs to the browser.
  if (action === "back" && $("backButton").hidden) return;
  if (!action || (!view && action !== "open")) return;
  event.preventDefault();
  runAction(action);
});

onClick("updateButton", async () => {
  try {
    await invoke("install_update");
  } catch (error) {
    console.error(error);
    notify(t("updateFailed"));
  }
});

// Checked quietly: being offline is normal for this app.
async function checkForUpdate() {
  const version = await invoke("prepare_update").catch(() => null);
  if (!version) return;
  $("updateButton").title = t("updateReady", { version });
  $("updateButton").hidden = false;
}

applyLanguage();
if (invoke) checkForUpdate();
const startup = invoke ? await invoke("startup_document").catch(() => null) : null;
if (startup) openPath(startup);
else if (!view) showWelcome();
startSite(openFile);
