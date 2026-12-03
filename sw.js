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
      // 旧版本把带 ?t= 的数据请求整体当作缓存键，升级后清理这些查询串变体，
      // 否则老用户会一直保留几十 MB 的历史条目。
      .then(() => caches.open(CACHE))
      .then((cache) => cache.keys().then((keys) => Promise.all(
        keys.filter((key) => {
          const url = new URL(key.url);
          return url.pathname.includes('/data/') && url.search !== '';
        }).map((key) => cache.delete(key)),
      )))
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
    // 刷新请求带 ?t= 时间戳：缓存键去掉查询串，避免每 10 分钟新增一条
    // 约 250KB 的条目，也让离线回退能命中上一次成功缓存。
    const cacheKey = `${url.origin}${url.pathname}`;
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE).then((cache) => cache.put(cacheKey, copy)).catch(() => {});
          }
          return response;
        })
        .catch(() => caches.match(cacheKey).then((cached) => cached ?? Response.error())),
    );
    return;
  }

  // 页面导航带 ?id= 等查询串时按 pathname 命中预缓存的页面外壳；
  // 其他资源（尤其 ?v=）保持精确匹配，避免旧版本脚本被错误命中。
  const matchKey = request.mode === 'navigate' ? `${url.origin}${url.pathname}` : request;
  event.respondWith(
    caches.match(matchKey).then((cached) => cached ?? fetch(request).then((response) => {
      if (response.ok) {
        const copy = response.clone();
        caches.open(CACHE).then((cache) => cache.put(request, copy)).catch(() => {});
      }
      return response;
    })),
  );
});
