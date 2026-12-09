// Service worker: precaches the whole app so it works offline, then serves
// stale-while-revalidate so edits show up on the next load without having to
// bump a version. All paths are relative to the worker's scope, so it works
// at a domain root and in a subfolder.
const CACHE = 'ambient-pads-v1';
const ASSETS = [
  './',
  './index.html',
  './style.css',
  './app.js',
  './audio/engine.js',
  './manifest.webmanifest',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  const urls = ASSETS.map((path) => new URL(path, self.registration.scope).href);
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(urls)).then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const cached = await cache.match(request, { ignoreSearch: true });
      const refresh = fetch(request)
        .then((response) => {
          if (response.ok) cache.put(request, response.clone());
          return response;
        })
        .catch(() => cached);
      if (cached) {
        event.waitUntil(refresh);
        return cached;
      }
      return refresh;
    }),
  );
});
