// Template for dist/sw.js; site/build.mjs fills in the names and the file lists.
// A new version waits until every tab is closed, so an open page never loses its own files.
const CORE = "officeview-core-__CORE__";
// The HWP engine and the PDF data are large and change rarely, so they are kept apart, on first use.
const DATA = "officeview-data-__DATA__";
const core = __CORE_FILES__;
const data = __DATA_FILES__;
const scope = self.registration.scope;

// The hash keeps a half-finished deployment from being stored.
const requestFor = (path, integrity) => new Request(new URL(path, scope), { cache: "no-cache", integrity });

async function loadData(path) {
  const cache = await caches.open(DATA);
  const kept = await cache.match(new URL(path, scope));
  if (kept) return kept;
  const response = await fetch(requestFor(path, data[path]));
  if (response.ok) await cache.put(new URL(path, scope), response.clone()).catch(() => { /* No room. */ });
  return response;
}

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CORE).then((cache) => cache.addAll(Object.entries(core).map(([path, hash]) => requestFor(path, hash)))));
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith("officeview-") && name !== CORE && name !== DATA) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

// Sent by the installed app, which should open every format without a connection.
self.addEventListener("message", (event) => {
  if (event.data !== "keep-everything") return;
  event.waitUntil((async () => {
    for (const path of Object.keys(data)) await loadData(path);
  })().catch(() => { /* Tried again at the next start. */ }));
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET" || !request.url.startsWith(scope)) return;
  const path = request.url.slice(scope.length).replace(/[?#].*$/, "");
  if (Object.hasOwn(core, path)) {
    event.respondWith(caches.open(CORE).then((cache) => cache.match(new URL(path, scope))).then((kept) => kept ?? fetch(request)));
  } else if (Object.hasOwn(data, path)) {
    event.respondWith(loadData(path).catch(() => fetch(request)));
  }
});
