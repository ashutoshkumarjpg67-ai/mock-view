// Service worker — bump VERSION on every deploy.
const VERSION = "v22";
const SHELL = "shell-" + VERSION;
const ASSETS = ["./", "index.html", "styles.css?v=22", "app.js?v=22", "config.js?v=22",
                "content-history.js?v=22", "manifest.webmanifest", "icon.svg"];
self.addEventListener("install", e => {
  e.waitUntil(caches.open(SHELL).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== SHELL).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET" || new URL(req.url).origin !== location.origin) return;
  const isShell = req.mode === "navigate" || /\.(html|js|css)(\?|$)/.test(req.url);
  if (isShell) {
    // Network-first (no-cache beats GitHub Pages' fixed max-age=600), cache fallback offline.
    e.respondWith(
      fetch(req, { cache: "no-cache" })
        .then(r => {
          if (r.ok) { const c = r.clone(); caches.open(SHELL).then(cache => cache.put(req, c)); }
          return r;
        })
        .catch(() => caches.match(req).then(m => m || caches.match("index.html")))
    );
  } else {
    // Icons/manifest: cache-first.
    e.respondWith(caches.match(req).then(m => m || fetch(req).then(r => {
      if (r.ok) { const c = r.clone(); caches.open(SHELL).then(cache => cache.put(req, c)); }
      return r;
    })));
  }
});
