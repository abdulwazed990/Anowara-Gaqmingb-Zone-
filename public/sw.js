/* Service Worker for ANOWARA GAMING ZONE — Real Background Web Push & Vibration */

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  let payload = {
    title: 'ANOWARA GAMING ZONE — Alarm!',
    body: 'A PlayStation station timer has completed. Tap to open POS.',
    tag: 'agz-alarm',
    url: '/#admin',
    stationId: '',
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      payload = { ...payload, ...parsed };
    } catch {
      const text = event.data.text();
      if (text) payload.body = text;
    }
  }

  const uniqueTag = payload.tag || `agz-alarm-${Date.now()}`;
  const options = {
    body: payload.body,
    icon: '/pwa-192x192.png',
    badge: '/pwa-192x192.png',
    tag: uniqueTag,
    renotify: true,
    requireInteraction: true,
    silent: false,
    vibrate: [800, 150, 800, 150, 1000, 150, 800],
    timestamp: Date.now(),
    data: {
      url: payload.url || '/#admin',
      stationId: payload.stationId || '',
    },
  };

  event.waitUntil(self.registration.showNotification(payload.title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || '/#admin';
  const stationId = (event.notification.data && event.notification.data.stationId) || '';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          client.focus();
          client.postMessage({ type: 'AGZ_NOTIFICATION_CLICK', stationId, url: targetUrl });
          return;
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
    })
  );
});
