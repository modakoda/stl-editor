// Offline cache: the whole build is stored on install, so one visit is enough to work offline.
// `vite build` fills in both placeholders (see vite.config.ts); VERSION changes with any file.
const VERSION = '__VERSION__';
const FILES = ['__FILES__'];
const PREFIX = 'stl-editor-'; // other apps can share this origin's cache storage
const CACHE = PREFIX + VERSION;

// No skipWaiting: tabs still running the previous build keep its files until they close.
self.addEventListener('install', (e) => {
  // no-cache: revalidate, so an expired-but-stored index.html can't be paired with new assets
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'no-cache' })))));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith(PREFIX) && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Pages come from the network when there is one; everything else from the cache first.
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith(req.mode === 'navigate'
    ? fetch(req).catch(() => caches.open(CACHE).then((c) => c.match('./', { ignoreVary: true })))
    // ignoreVary: servers that send `Vary: Origin` would otherwise miss for module scripts
    : caches.match(req, { ignoreVary: true }).then((hit) => hit || fetch(req)));
});
