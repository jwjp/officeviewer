import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, relative, isAbsolute } from "node:path";

const root = join(import.meta.dirname, "..", process.env.ROOT || "web");
const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webmanifest": "application/manifest+json",
  ".xml": "application/xml",
  ".wasm": "application/wasm",
};
const port = Number(process.env.PORT || 4174);

createServer(async (request, response) => {
  try {
    const name = decodeURIComponent(new URL(request.url, "http://127.0.0.1").pathname);
    const path = normalize(join(root, name.endsWith("/") ? `${name}index.html` : name));
    const inside = relative(root, path);
    if (inside.startsWith("..") || isAbsolute(inside)) throw new Error("outside");
    const body = await readFile(path);
    response.writeHead(200, { "content-type": types[extname(path)] || "application/octet-stream" });
    response.end(body);
  } catch {
    response.writeHead(404).end();
  }
}).listen(port, "127.0.0.1", () => console.log(`http://127.0.0.1:${port}`));
