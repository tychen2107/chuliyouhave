const cacheName = 'chuliyou-release-3';
const assets = ['./', './index.html', './app.js', './model.js', './cloud.js', './theme.css',
  './manifest.webmanifest', './icon-192.png', './icon-512.png', './vendor/zxing.js'];
self.addEventListener('install', event => event.waitUntil(
  caches.open(cacheName).then(cache => cache.addAll(assets)).then(() => self.skipWaiting())
));
self.addEventListener('activate', event => event.waitUntil(
  caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith('chuliyou-') && key !== cacheName)
    .map(key => caches.delete(key)))).then(() => self.clients.claim())
));
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== location.origin || !url.href.startsWith(self.registration.scope)) return;
  event.respondWith(fetch(event.request).catch(async () => (await caches.match(event.request)) ||
    (event.request.mode === 'navigate' ? await caches.match('./index.html') : Response.error())));
});
self.addEventListener('push', event => {
  let data;
  try { data = event.data?.json(); } catch { return; }
  if (typeof data?.tag !== 'string') return;
  event.waitUntil(self.registration.showNotification('厝裡有', {
    body: '有一筆備品提醒，打開 App 查看。', icon: './icon-192.png', tag: data.tag
  }));
});
self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil(self.clients.matchAll({type: 'window', includeUncontrolled: true}).then(windows => {
    const app = windows.find(client => client.url.startsWith(self.registration.scope));
    return app ? app.focus() : self.clients.openWindow(self.registration.scope);
  }));
});
