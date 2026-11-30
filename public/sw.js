const CACHE_SHELL = "jal-bharat-shell-v3c1";
const CACHE_STATIC = "jal-bharat-data-v3c1";
const CACHE_RUNTIME = "jal-bharat-runtime-v3c1";

const SHELL_ASSETS = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon.svg",
];

// Lightweight startup data & priority dossier packs (~4.6 MB total).
// Large lazy layers (dams_slim, glacial_lakes, districts, lod1 chunks) are cached on demand.
const STATIC_DATA_ASSETS = [
  "./maps/india_states.topo.json",
  "./maps/basins.topo.json",
  "./maps/rivers_major.topo.json",
  "./maps/ramsar.topo.json",
  "./maps/inter_basin_links.topo.json",
  "./data/hydro_index.json",
  "./data/transboundary_extensions.json",
  "./data/ramsar_extra.json",
  "./data/cities.json",
  "./data/glossary.json",
  "./data/spotlights.json",
  "./data/packs/index.json",
  "./data/packs/north_india.json",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    Promise.all([
      caches.open(CACHE_SHELL).then((cache) => cache.addAll(SHELL_ASSETS)),
      caches.open(CACHE_STATIC).then((cache) => cache.addAll(STATIC_DATA_ASSETS)),
    ])
  );
});

self.addEventListener("activate", (event) => {
  const keep = new Set([CACHE_SHELL, CACHE_STATIC, CACHE_RUNTIME]);
  event.waitUntil(
    caches.keys().then((names) =>
      Promise.all(names.map((name) => (keep.has(name) ? null : caches.delete(name))))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  const pathname = url.pathname;

  // Network-First for HTML/JS/CSS shell assets so updates roll out cleanly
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

  // Cache-First for versioned static startup maps & regional packs
  if (
    pathname.includes("/data/") ||
    pathname.endsWith("india_states.topo.json") ||
    pathname.endsWith("basins.topo.json") ||
    pathname.endsWith("rivers_major.topo.json") ||
    pathname.endsWith("ramsar.topo.json") ||
    pathname.endsWith("inter_basin_links.topo.json") ||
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

  // Cache-First on demand for lazy-loaded maps (dams_slim, glacial_lakes, districts, lod1_basins)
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
