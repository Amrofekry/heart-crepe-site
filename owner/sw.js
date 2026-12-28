// Rings the owner's phone when an order arrives and the page is closed.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('push', (e) => e.waitUntil((async () => {
  let title = 'طلب جديد', body = 'افتح اللوحة عشان تأكده.';
  try {
    const res = await fetch('../api/admin/sync', { credentials: 'same-origin' });
    const waiting = (await res.json()).orders.filter((o) => o.status === 'new');
    const o = waiting.at(-1);
    if (o) body = `رقم ${o.id}: ${o.items.map((i) => `${i.qty} × ${i.name}`).join('، ')}`;
    else [title, body] = ['الإشعارات شغالة', 'مفيش طلبات مستنية دلوقتي.'];
  } catch { /* the short text is enough */ }
  await self.registration.showNotification(title, { body, icon: '../assets/icons/icon-192.png', badge: '../assets/icons/icon-192.png', tag: 'order', renotify: true, requireInteraction: true, vibrate: [300, 120, 300, 120, 600], lang: 'ar', dir: 'rtl' });
})()));
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil((async () => {
    const [page] = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    return page ? page.focus() : self.clients.openWindow('./');
  })());
});
