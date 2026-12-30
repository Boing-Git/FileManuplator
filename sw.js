// Lets the page open and work without a connection. The page and its scripts
// come from the network when there is one, so an update shows at once; the big
// parts whose names carry their version come from the copy kept here.
// Other games and apps share this site, so only caches of this one are touched.
"use strict";
const CACHE = "filemanuplator-1";
const PAGE = ["./", "app.css", "web.css", "boot.js", "web.js", "effects.js", "app.js", "wasi.js", "engine-worker.js", "engine.wasm", "icon.svg", "manifest.webmanifest"];

addEventListener("install", (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(PAGE)).then(() => skipWaiting())));
addEventListener("activate", (e) =>
  e.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter((n) => n.startsWith("filemanuplator-") && n !== CACHE).map((n) => caches.delete(n))))
      .then(() => clients.claim()),
  ),
);
addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || !url.href.startsWith(registration.scope)) return;
  const versioned = /\/(pandoc-[\d.]+\.wasm\.gz|media-.*-[A-Z0-9]{8}\.js)$/.test(url.pathname);
  e.respondWith(versioned ? kept(e) : fresh(e));
});
async function kept(e) {
  const cache = await caches.open(CACHE);
  return (await cache.match(e.request)) ?? fetchAndKeep(e, cache);
}
async function fresh(e) {
  const cache = await caches.open(CACHE);
  try {
    return await fetchAndKeep(e, cache);
  } catch (error) {
    const copy = await cache.match(e.request, { ignoreSearch: true });
    if (copy) return copy;
    throw error;
  }
}
async function fetchAndKeep(e, cache) {
  const response = await fetch(e.request);
  if (response.ok && response.status === 200) e.waitUntil(cache.put(e.request, response.clone()).catch(() => {})); // a full disk is no reason to fail
  return response;
}
