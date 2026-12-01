const CACHE = 'cs2-schedule-v1.6.5-1';
const SHELL = [
  './',
  './index.html',
  './events.html',
  './event.html',
  './match.html',
  './teams.html',
  './team.html',
  './app.css?v=1.6.5-1',
  './app.js?v=1.6.5-1',
  './pages.js?v=1.6.5-1',
  './manifest.webmanifest',
  './icon.svg',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      // 同源还部署着番剧、轻小说、galgame 等项目，只清理本项目前缀的旧缓存。
      .then((keys) => Promise.all(
        keys.filter((key) => key.startsWith('cs2-schedule-') && key !== CACHE).map((key) => caches.delete(key)),
      ))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // 数据文件优先走网络，离线时回退缓存。
  if (url.pathname.includes('/data/') && url.pathname.endsWith('.json')) {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(request, copy)).catch(() => {});
          return response;
        })
        .catch(() => caches.match(request)),
    );
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => cached ?? fetch(request).then((response) => {
      const copy = response.clone();
      caches.open(CACHE).then((cache) => cache.put(request, copy)).catch(() => {});
      return response;
    })),
  );
});
