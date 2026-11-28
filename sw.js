/* Kwebbel offline: de hele app staat op het apparaat. */
const CACHE = 'kwebbel-v1.1.0';
const FILES = ['./', 'index.html', 'style.css', 'manifest.webmanifest', 'version.json', 'fonts/Nunito.woff2', 'vendor/qrcode.js', 'vendor/jsQR.js',
  'js/db.js', 'js/kcrypto.js', 'js/link.js', 'js/media.js', 'js/hub.js', 'js/app.js', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png', 'icons/maskable-512.png'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('kwebbel-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()).then(() => {
    return self.clients.matchAll({ type: 'window' }).then((cs) => cs.forEach((c) => c.postMessage({ type: 'kw-update', version: '1.1.0' })));
  }));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.startsWith('/v1/') || url.pathname.startsWith('/api/') || url.pathname.startsWith('/admin')) return;
  e.respondWith(caches.open(CACHE).then(async (c) => {
    const hit = await c.match(e.request, { ignoreSearch: true }) || (e.request.mode === 'navigate' ? await c.match('index.html') : null);
    const net = fetch(e.request).then((r) => { if (r && r.ok && r.type === 'basic') c.put(e.request, r.clone()); return r; }).catch(() => hit || Response.error());
    return hit || net;
  }));
});
self.addEventListener('push', (e) => {
  let data = { title: 'Kwebbel', body: 'Nieuw bericht' };
  try { if (e.data) data = Object.assign(data, e.data.json()); } catch (err) {}
  e.waitUntil((async () => {
    try { await self.clients.claim(); } catch (err) {}
    const cs = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const vis = cs.some((c) => c.visibilityState === 'visible' && c.focused);
    if (vis) return;
    await self.registration.showNotification(data.title || 'Kwebbel', {
      body: data.body || 'Nieuw bericht', icon: 'icons/icon-192.png', badge: 'icons/icon-192.png',
      tag: data.tag || 'kwebbel', renotify: true, data: { url: './' }
    });
  })());
});
self.addEventListener('notificationclick', (e) => { e.notification.close(); e.waitUntil(self.clients.matchAll({ type: 'window' }).then((cs) => (cs[0] ? cs[0].focus() : self.clients.openWindow('./')))); });
self.addEventListener('message', (e) => { if (e.data && e.data.type === 'kw-skip-wait') self.skipWaiting(); });
