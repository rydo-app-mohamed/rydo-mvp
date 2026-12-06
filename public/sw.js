// Rydo service worker: makes the app installable and keeps the shell usable when the network drops.
const CACHE = 'rydo-v7'; // bumped 2026-12-06 so a new deploy always drops the old cached build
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

self.addEventListener('message', e => { if (e.data === 'skipWaiting') self.skipWaiting(); });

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

// ---- Captain push: a real notification with sound, even when the app is closed or the phone is locked ----
self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (x) { try { d = { body: e.data ? e.data.text() : '' }; } catch (y) { d = {}; } }
  const title = d.title || 'رايدو';
  const opts = {
    body: d.body || '', icon: '/icons/icon-192.png', badge: '/icons/icon-180.png',
    tag: d.tag || 'rydo-ride', renotify: true, requireInteraction: true,
    vibrate: [600, 300, 600, 300, 600], silent: false,
    dir: 'rtl', lang: 'ar',
    data: { url: d.url || '/driver.html', rideId: d.rideId || '', kind: d.kind || '' }
  };
  // The receipt records whether the phone's own notification system accepted the notification, so a captain who sees
  // nothing can tell us whether the push never arrived or the phone refused to display it.
  e.waitUntil((async () => {
    let res = 'shown', err = '';
    try { await self.registration.showNotification(title, opts); }
    catch (x) { res = 'refused'; err = String((x && x.message) || x).slice(0, 120); }
    try {
      const c = await caches.open('rydo-push-log');
      await c.put('/push-' + Date.now(), new Response(JSON.stringify({ at: Date.now(), kind: d.kind || '', rideId: d.rideId || '', title, res, err })));
    } catch (x) {}
  })());
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || '/driver.html';
  e.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then(cs => {
    for (const c of cs) { if (c.url.indexOf(location.origin) === 0 && 'focus' in c) return c.focus(); }
    return clients.openWindow(url);
  }));
});
