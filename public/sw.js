self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (event) => {
  if (event.request.mode !== 'navigate' || new URL(event.request.url).origin !== self.location.origin) return;
  event.respondWith(fetch(event.request).catch(() => new Response('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Heat &amp; Water</title><h1>You’re offline</h1><p>Reconnect and reopen Heat &amp; Water to view your usage.</p></html>', { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } })));
});
self.addEventListener('push', (event) => {
  let message;
  try { message = event.data.json(); } catch { message = {}; }
  event.waitUntil(self.registration.showNotification(message.title || 'Heat & Water', { body: 'Open Heat & Water to view details.', tag: message.id || 'meter', icon: '/icon-192.png' }));
});
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (clients) => {
    const app = clients.find((client) => new URL(client.url).origin === self.location.origin);
    if (app) { app.postMessage('activity'); return app.focus(); }
    return self.clients.openWindow('/#activity');
  }));
});
