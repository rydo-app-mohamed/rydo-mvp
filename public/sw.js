// Rydo service worker: makes the app installable and keeps the shell usable when the network drops.
const CACHE = 'rydo-v4';
const SHELL = ['/index.html', '/rider.html', '/driver.html', '/terms.html', '/privacy.html', '/offline.html',
  '/shared.css', '/common.js', '/manifest.webmanifest',
  '/icons/icon-192.png', '/icons/icon-512.png', '/icons/icon-180.png', '/favicon.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL).catch(() => {})).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;      // map tiles, fonts: straight to the network
  if (url.pathname.startsWith('/api/')) return;    // never cache live data

  // pages: network first, then the cached copy of that page, then the offline page
  if (req.mode === 'navigate') {
    e.respondWith(
      fetch(req)
        .then(res => { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)).catch(() => {}); return res; })
        .catch(() => caches.match(req).then(hit => hit || caches.match(url.pathname) || caches.match('/offline.html')))
    );
    return;
  }

  // images and the manifest: cache first (they rarely change)
  if (/\.(png|ico|webmanifest)$/.test(url.pathname)) {
    e.respondWith(caches.match(req).then(hit => hit || fetch(req).then(res => {
      const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)).catch(() => {});
      return res;
    }).catch(() => caches.match('/offline.html'))));
    return;
  }

  // css and js: network first, so an update lands as soon as there is a connection
  e.respondWith(
    fetch(req)
      .then(res => { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)).catch(() => {}); return res; })
      .catch(() => caches.match(req).then(hit => hit || caches.match('/offline.html')))
  );
});
