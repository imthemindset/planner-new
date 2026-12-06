/* Plann-C: service worker só para notificações (não guarda cache, para o app sempre abrir na versão mais nova) */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('push', e => {
  let j = {};
  try { j = e.data ? e.data.json() : {}; } catch { j = { data: { title: 'Plann-C', body: e.data ? e.data.text() : '' } }; }
  const n = j.notification || {}, d = j.data || {};
  const title = d.title || n.title || 'Plann-C';
  const opts = {
    body: d.body || n.body || '',
    icon: 'icons/icon-192.png',
    badge: 'icons/icon-192.png',
    tag: d.tag || 'plannc',
    data: { url: d.url || './' }
  };
  e.waitUntil(self.registration.showNotification(title, opts));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || './', self.registration.scope).href;
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of all) { if (c.url.startsWith(self.registration.scope)) { await c.focus(); try { c.navigate(url); } catch {} return; } }
    await self.clients.openWindow(url);
  })());
});
