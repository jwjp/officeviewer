// Fills web/vendor from the pinned npm packages. The result is not committed:
// the HWP engine alone is 30 MB, and this way a dependency update is one line.
import { build } from "esbuild";
import { cp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

const root = join(import.meta.dirname, "..");
const modules = join(root, "node_modules");
const vendor = join(root, "web", "vendor");

await rm(vendor, { recursive: true, force: true });

const copies = [
  ["pdfjs-dist/legacy/build/pdf.min.mjs", "pdfjs/pdf.min.mjs"],
  ["pdfjs-dist/legacy/build/pdf.worker.min.mjs", "pdfjs/pdf.worker.min.mjs"],
  ["pdfjs-dist/LICENSE", "pdfjs/LICENSE"],
  ["pdfjs-dist/cmaps", "pdfjs/cmaps"],
  ["pdfjs-dist/standard_fonts", "pdfjs/standard_fonts"],
  ["pdfjs-dist/iccs", "pdfjs/iccs"],
  ["@rhwp/core/rhwp.js", "rhwp/rhwp.js"],
  ["@rhwp/core/rhwp_bg.wasm", "rhwp/rhwp_bg.wasm"],
  ["@rhwp/core/LICENSE", "rhwp/LICENSE"],
  ["@rhwp/core/notices", "rhwp/notices"],
  ["@aiden0z/pptx-renderer/LICENSE", "licenses/pptx-renderer/LICENSE"],
  ["@aiden0z/pptx-renderer/THIRD_PARTY_NOTICES.md", "licenses/pptx-renderer/THIRD_PARTY_NOTICES.md"],
  ["@aiden0z/pptx-renderer/licenses", "licenses/pptx-renderer/licenses"],
  ["docx-preview/LICENSE", "licenses/docx-preview/LICENSE"],
  ["jszip/LICENSE.markdown", "licenses/jszip/LICENSE.markdown"],
  ["@noble/ciphers/LICENSE", "licenses/noble-ciphers/LICENSE"],
  ["@noble/hashes/LICENSE", "licenses/noble-hashes/LICENSE"],
];
// PDF scripts are never run, so the bundled script engine stays out.
for (const name of await readdir(join(modules, "pdfjs-dist/wasm"))) {
  if (!/quickjs/i.test(name)) copies.push([`pdfjs-dist/wasm/${name}`, `pdfjs/wasm/${name}`]);
}
for (const [from, to] of copies) {
  await mkdir(dirname(join(vendor, to)), { recursive: true });
  await cp(join(modules, from), join(vendor, to), { recursive: true });
}

// The worker that opens protected documents.
await build({
  entryPoints: [join(root, "web/unlock/worker.js")],
  outfile: join(vendor, "unlock.js"),
  bundle: true,
  format: "iife",
  minify: true,
  target: "es2022",
  legalComments: "eof",
  logLevel: "warning",
});

// The frames have an opaque origin, where module scripts would need CORS
// headers. Classic bundles load everywhere.
await build({
  entryPoints: Object.fromEntries(["docx", "odt", "rtf", "epub", "pptx", "odp"].map((name) => [name, join(root, `web/frame/${name}-entry.js`)])),
  outdir: join(vendor, "frame"),
  bundle: true,
  format: "iife",
  minify: true,
  target: "es2022",
  legalComments: "eof",
  logLevel: "warning",
});

const lock = JSON.parse(await readFile(join(root, "package-lock.json"), "utf8"));
const versions = ["pdfjs-dist", "@rhwp/core", "docx-preview", "@aiden0z/pptx-renderer", "jszip", "@noble/ciphers", "@noble/hashes"]
  .map((name) => `${name} ${lock.packages[`node_modules/${name}`].version}`);
await writeFile(join(vendor, "VERSIONS.txt"), `${versions.join("\n")}\n`);
console.log(versions.join("\n"));
