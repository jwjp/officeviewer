// Puts the installer, its signature, latest.json and checksums in release/.
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const config = JSON.parse(await readFile(join(root, "src-tauri/tauri.conf.json"), "utf8"));
const { version } = config;
const name = `Officeview_${version}_x64-setup.exe`;
const built = join(root, "src-tauri/target/release/bundle/nsis", name);
const signature = (await readFile(`${built}.sig`, "utf8")).trim();

// Both are base64 text files whose second line holds the algorithm (2 bytes)
// and the key id (8 bytes). Installed apps reject any other key.
const keyId = (text) =>
  Buffer.from(Buffer.from(text, "base64").toString().split("\n")[1], "base64").subarray(2, 10).toString("hex");
if (keyId(signature) !== keyId(config.plugins.updater.pubkey)) {
  throw new Error("The installer was signed with a key that installed apps do not trust");
}

const release = join(root, "release");
await rm(release, { recursive: true, force: true });
await mkdir(release);
await copyFile(built, join(release, name));
await copyFile(`${built}.sig`, join(release, `${name}.sig`));
await writeFile(join(release, "latest.json"), `${JSON.stringify({
  version,
  notes: "See the release notes on GitHub.",
  platforms: {
    "windows-x86_64": { url: `https://github.com/jwjp/officeviewer/releases/download/v${version}/${name}`, signature },
  },
}, null, 2)}\n`);
const hash = createHash("sha256").update(await readFile(built)).digest("hex");
await writeFile(join(release, "SHA256SUMS.txt"), `${hash}  ${name}\n`);
console.log(`Officeview ${version} is ready in release/`);
