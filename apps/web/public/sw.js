// CHRISTO CAFE no longer uses a service worker. Browsers that installed the worker of an older
// version check this address for updates: this replacement deletes the old caches, removes
// itself and reloads open CHRISTO CAFE pages so they load straight from the server.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.map((key) => caches.delete(key)));
    await self.registration.unregister();
    const clients = await self.clients.matchAll({ type: 'window' });
    for (const client of clients) client.navigate(client.url);
  })());
});
