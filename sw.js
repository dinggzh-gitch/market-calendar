const CACHE_VERSION = 'market-calendar-v9';
const STATIC_ASSETS = [
  './',
  './index.html',
  './scripts/ui-enhancements.css',
  './scripts/ui-enhancements.js',
  './data/events.json',
  './data/live_pulse.json',
  './data/news_archive.json',
  './data/cycles_radar.json',
  './data/a_share_desk.json',
  './data/shared_notes.json',
  './data/news_taxonomy.json',
  './manifest.webmanifest',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION).then((cache) => cache.addAll(STATIC_ASSETS))
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k.startsWith('market-calendar-') && k !== CACHE_VERSION).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  // Ignore cache-busting query strings when saving and recovering offline copies.
  if ((url.pathname.includes('/data/') && url.pathname.endsWith('.json')) ||
      url.pathname.includes('/scripts/') ||
      url.pathname.endsWith('/') || url.pathname.endsWith('/index.html')) {
    const key = url.origin + url.pathname;
    const network = fetch(event.request);
    event.waitUntil(network.then(res => {
      if (!res.ok) return;
      const copy = res.clone();
      return caches.open(CACHE_VERSION).then(cache => cache.put(key, copy));
    }).catch(() => {}));
    event.respondWith(network.catch(() => caches.match(key)));
    return;
  }

  // Icons & manifest: Stale-While-Revalidate
  event.respondWith(
    caches.match(event.request).then((cached) => {
      const networkFetch = fetch(event.request)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE_VERSION).then((cache) => cache.put(event.request, copy));
          }
          return res;
        })
        .catch(() => cached);
      return cached || networkFetch;
    })
  );
});
