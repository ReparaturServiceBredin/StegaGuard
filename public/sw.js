/* StegaGuard Service Worker: App-Shell-Cache + Benachrichtigungen.
   API-Aufrufe werden nie gecacht (Scans brauchen immer eine Online-Verbindung). */
const VERSION = 'sg-v7';
const SHELL = [
  '/', '/css/app.css', '/js/app.js', '/js/api.js', '/js/ui.js', '/js/map.js',
  '/js/views/login.js', '/js/views/employee.js', '/js/views/admin.js', '/js/views/dashboard.js',
  '/js/views/protocol.js', '/js/views/manage.js', '/js/views/objects.js', '/js/views/shared.js',
  '/js/views/employee-extra.js', '/js/views/signature.js', '/js/views/plan.js', '/js/views/customers.js',
  '/js/views/logbook.js', '/js/views/portal.js', '/js/views/staff.js', '/js/views/billing.js',
  '/js/views/terminal.js', '/js/views/keys.js', '/js/views/trackers.js',
  '/icons/icon.svg', '/icons/icon-192.png', '/manifest.webmanifest', '/brand/logo.png', '/brand/logo-light.png',
  '/vendor/leaflet/leaflet.css', '/vendor/leaflet/leaflet.js', '/vendor/html5-qrcode/html5-qrcode.min.js',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  // Navigationsanfragen (inkl. /s/<token>): Netzwerk zuerst, offline -> App-Shell
  if (e.request.mode === 'navigate') {
    e.respondWith(fetch(e.request).catch(() => caches.match('/')));
    return;
  }
  // Statische Dateien: Netzwerk zuerst, Cache als Rückfall (stets aktuelle Version nach Updates)
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(VERSION).then((c) => c.put(e.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(e.request))
  );
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const c of list) if ('focus' in c) return c.focus();
      return self.clients.openWindow('/');
    })
  );
});
