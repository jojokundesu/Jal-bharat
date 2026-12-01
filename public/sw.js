const CACHE_SHELL = "jal-bharat-v2.2-shell";
const CACHE_STATIC = "jal-bharat-v2.2-data";
const CACHE_RUNTIME = "jal-bharat-v2.2-runtime";

const IS_LOCAL_OR_NATIVE =
  self.location.hostname === "localhost" ||
  self.location.hostname === "127.0.0.1" ||
  self.location.protocol === "capacitor:" ||
  self.location.protocol === "file:";

const SHELL_ASSETS = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon.svg",
];

const STATIC_DATA_ASSETS = [
  "./maps/states.topo.json",
  "./maps/basins.topo.json",
  "./maps/rivers_major.topo.json",
  "./maps/ramsar.topo.json",
  "./maps/interbasin_links.topo.json",
  "./data/hydro_index.json",
  "./data/transboundary_extensions.json",
  "./data/ramsar_extra.json",
  "./data/cities.json",
  "./data/glossary.json",
  "./data/spotlights.json",
  "./data/packs/index.json",
  "./data/packs/north_india.json",
];

async function addAssetsResiliently(cacheName, urls) {
  const cache = await caches.open(cacheName);
  await Promise.allSettled(
    urls.map(async (u) => {
      const res = await fetch(u);
      if (res.ok) await cache.put(u, res);
    })
  );
}

self.addEventListener("install", (event) => {
  if (IS_LOCAL_OR_NATIVE) {
    self.skipWaiting();
    return;
  }
  event.waitUntil(
    Promise.all([
      addAssetsResiliently(CACHE_SHELL, SHELL_ASSETS),
      addAssetsResiliently(CACHE_STATIC, STATIC_DATA_ASSETS),
    ])
  );
});

self.addEventListener("activate", (event) => {
  if (IS_LOCAL_OR_NATIVE) {
    event.waitUntil(
      caches
        .keys()
        .then((names) => Promise.all(names.map((n) => caches.delete(n))))
        .then(() => self.registration.unregister())
    );
    return;
  }
  const keep = new Set([CACHE_SHELL, CACHE_STATIC, CACHE_RUNTIME]);
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.map((name) => (keep.has(name) ? null : caches.delete(name)))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

self.addEventListener("fetch", (event) => {
  if (IS_LOCAL_OR_NATIVE) return;
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  const pathname = url.pathname;

  if (
    req.mode === "navigate" ||
    pathname.endsWith(".html") ||
    pathname.endsWith(".js") ||
    pathname.endsWith(".css") ||
    pathname.endsWith("/")
  ) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            void caches.open(CACHE_SHELL).then((c) => c.put(req, copy));
          }
          return res;
        })
        .catch(() => caches.match(req).then((cached) => cached || caches.match("./index.html")))
    );
    return;
  }

  if (
    pathname.includes("/data/") ||
    pathname.endsWith("states.topo.json") ||
    pathname.endsWith("basins.topo.json") ||
    pathname.endsWith("rivers_major.topo.json") ||
    pathname.endsWith("ramsar.topo.json") ||
    pathname.endsWith("interbasin_links.topo.json") ||
    pathname.includes("/icons/")
  ) {
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((res) => {
          if (res.ok) {
            const copy = res.clone();
            void caches.open(CACHE_STATIC).then((c) => c.put(req, copy));
          }
          return res;
        });
      })
    );
    return;
  }

  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) return cached;
      return fetch(req).then((res) => {
        if (res.ok) {
          const copy = res.clone();
          void caches.open(CACHE_RUNTIME).then((c) => c.put(req, copy));
        }
        return res;
      });
    })
  );
});
