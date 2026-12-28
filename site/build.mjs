// Builds the web version in dist/ from web/: one page per format and language, a sitemap and the
// service worker. The desktop app uses web/ as it is.
import { createHash } from "node:crypto";
import { cp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { textsOf } from "../web/i18n.js";
import { pages, shared, site } from "./pages.mjs";

const root = join(import.meta.dirname, "..");
const dist = join(root, "dist");
const LANGUAGES = ["en", "ko"];
const FRAMES = ["docx", "odt", "rtf", "epub", "pptx", "odp"];

const escape = (text) => text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
const hashOf = (body) => `sha256-${createHash("sha256").update(body).digest("base64")}`;
const addressOf = (page, language) => (language === "ko" ? "ko/" : "") + (page.path && `${page.path}/`);

function replaceOnce(text, search, value) {
  if (text.split(search).length !== 2) throw new Error(`Expected ${search} exactly once`);
  return text.replace(search, () => value);
}

await rm(dist, { recursive: true, force: true });
await cp(join(root, "web"), dist, { recursive: true });
// Bundled in vendor/unlock.js.
await rm(join(dist, "unlock"), { recursive: true });
for (const name of ["site.css", "manifest.webmanifest", "og-en.png", "og-ko.png", "icon-192.png", "icon-512.png"]) {
  await cp(join(root, "site", name), join(dist, name));
}

// Service workers skip frames with an opaque origin. Each document frame therefore becomes one text
// that engines/framed.js reads through the page, and the page allows exactly these scripts.
const scripts = [];
for (const name of FRAMES) {
  const file = join(dist, "frame", `${name}.html`);
  let html = (await readFile(file, "utf8")).replaceAll("\r\n", "\n");
  const code = (await readFile(join(dist, "vendor/frame", `${name}.js`), "utf8")).replaceAll("\r\n", "\n");
  if (/<\/script|<!--/i.test(code)) throw new Error(`${name}.js cannot be placed inside a page`);
  for (const [tag, href] of html.matchAll(/<link rel="stylesheet" href="([^"]+)" \/>/g)) {
    const css = await readFile(join(dist, "frame", href), "utf8");
    html = replaceOnce(html, tag, `<style>${css}</style>`);
  }
  html = replaceOnce(html, `<script defer src="../vendor/frame/${name}.js"></script>`, "");
  html = replaceOnce(html, "</body>", `<script>${code}</script></body>`);
  html = replaceOnce(html, "script-src 'self'; style-src 'self' 'unsafe-inline'", `script-src '${hashOf(code)}'; style-src 'unsafe-inline'`);
  scripts.push(`'${hashOf(code)}'`);
  await writeFile(file, html);
}
await rm(join(dist, "vendor/frame"), { recursive: true });
for (const name of await readdir(join(dist, "frame"))) if (!name.endsWith(".html")) await rm(join(dist, "frame", name));

const template = (await readFile(join(root, "web/index.html"), "utf8")).replaceAll("\r\n", "\n");
const list = (items) => `<ul>${items.map((item) => `<li>${escape(item)}</li>`).join("")}</ul>`;

function guideOf(page, language, up) {
  const own = page[language];
  const words = shared[language];
  const links = pages.filter((other) => other !== page)
    .map((other) => `<a href="${up}${addressOf(other, language)}">${escape(other.name ?? words.home)}</a>`);
  return `<section class="guide">
          <p>${escape(own.intro)}</p>
          <p>${escape(words.privacy)}</p>
          <h2>${words.can}</h2>${list(own.can)}
          <h2>${words.know}</h2>${list([...own.know, words.offline])}
          <h2>${words.more}</h2><nav aria-label="${words.more}">${links.join("")}</nav>
          <nav aria-label="GitHub"><a href="https://github.com/jwjp/officeviewer/releases/latest">${words.windows}</a><a href="https://github.com/jwjp/officeviewer">${words.source}</a></nav>
        </section>
      `;
}

for (const page of pages) {
  for (const language of LANGUAGES) {
    const own = page[language];
    const address = addressOf(page, language);
    const up = "../".repeat(address.split("/").length - 1) || "./";
    const other = addressOf(page, LANGUAGES.find((name) => name !== language));
    const texts = textsOf(language);
    let html = template;
    if (own.heading) {
      html = replaceOnce(html, '<h1 data-t="heading"></h1>', `<h1>${escape(own.heading)}</h1>\n          <p data-t="heading"></p>`);
      html = replaceOnce(html, '<p class="formats" data-t="formats"></p>', `<p class="formats">${page.name}</p>`);
    }
    html = html.replace(/(<[^<>]*\sdata-t="(\w+)"[^<>]*>)(?=<\/)/g, (_, tag, key) => tag + escape(texts[key]));
    html = replaceOnce(html, '<html lang="en">', `<html lang="${language}" data-site="${up}" data-other="${up}${other}"${address ? "" : " data-home"}>`);
    html = replaceOnce(html, "script-src 'self' 'wasm-unsafe-eval'", `script-src 'self' 'wasm-unsafe-eval' ${scripts.join(" ")}`);
    html = replaceOnce(html, "connect-src 'self' ipc: http://ipc.localhost", "media-src data: blob:; connect-src 'self'");
    html = html.replace(/<meta name="description"[^>]*>/, () => `<meta name="description" content="${escape(own.description)}" />`);
    html = replaceOnce(html, "<title>Officeview</title>", [
      `<title>${escape(own.title)}</title>`,
      `<link rel="canonical" href="${site}${address}" />`,
      ...LANGUAGES.map((name) => `<link rel="alternate" hreflang="${name}" href="${site}${addressOf(page, name)}" />`),
      `<link rel="alternate" hreflang="x-default" href="${site}${addressOf(page, "en")}" />`,
      '<meta property="og:type" content="website" />',
      '<meta property="og:site_name" content="Officeview" />',
      `<meta property="og:url" content="${site}${address}" />`,
      `<meta property="og:title" content="${escape(own.title)}" />`,
      `<meta property="og:description" content="${escape(own.description)}" />`,
      `<meta property="og:image" content="${site}og-${language}.png" />`,
      '<meta property="og:image:width" content="1200" />',
      '<meta property="og:image:height" content="630" />',
      '<meta name="twitter:card" content="summary_large_image" />',
      '<meta name="theme-color" content="#101c29" />',
      '<link rel="manifest" href="./manifest.webmanifest" />',
      '<link rel="apple-touch-icon" href="./icon-192.png" />',
      '<link rel="stylesheet" href="./site.css" />',
    ].join("\n    "));
    html = replaceOnce(html, '<div id="recent"', `${guideOf(page, language, up)}  <div id="recent"`);
    // Files next to the first page are one or two folders up from the others.
    html = html.replace(/(src|href)="\.\/([\w.-]+\.\w+)"/g, (_, name, file) => `${name}="${up}${file}"`);
    await mkdir(join(dist, address), { recursive: true });
    await writeFile(join(dist, address, "index.html"), html);
  }
}

await writeFile(join(dist, "sitemap.xml"), [
  '<?xml version="1.0" encoding="UTF-8"?>', '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
  ...pages.flatMap((page) => LANGUAGES.map((language) => `  <url><loc>${site}${addressOf(page, language)}</loc></url>`)),
  "</urlset>", "",
].join("\n"));

// What the service worker keeps: everything the viewer needs at once, and large parts on first use.
const files = (await readdir(dist, { recursive: true, withFileTypes: true }))
  .filter((entry) => entry.isFile())
  .map((entry) => relative(dist, join(entry.parentPath, entry.name)).replaceAll("\\", "/"))
  .filter((file) => !/licen[cs]e|notice|VERSIONS|sitemap|og-/i.test(file))
  .sort();
const isData = (file) => /^vendor\/(rhwp|pdfjs\/\w+)\//.test(file);
const listOf = async (names) => Object.fromEntries(await Promise.all(names.map(async (file) =>
  [file.replace(/(^|\/)index\.html$/, "$1"), hashOf(await readFile(join(dist, file)))])));
const core = JSON.stringify(await listOf(files.filter((file) => !isData(file))));
const data = JSON.stringify(await listOf(files.filter(isData)));
const short = (text) => createHash("sha256").update(text).digest("hex").slice(0, 12);
await writeFile(join(dist, "sw.js"), (await readFile(join(root, "site/sw.js"), "utf8"))
  .replace("__CORE__", short(core)).replace("__DATA__", short(data))
  .replace("__CORE_FILES__", () => core).replace("__DATA_FILES__", () => data));
console.log(`${pages.length * LANGUAGES.length} pages, ${files.length} files kept for offline use`);
