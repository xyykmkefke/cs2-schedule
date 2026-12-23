const CACHE = 'cs2-schedule-v1.8.6-3';
// 核心外壳失败会让离线站点不可用；图标/manifest 失败可以运行时补救。
// 单页化后只有 index.html 一个外壳；显示字体打包进预缓存，离线首屏不再回退系统字体。
const CORE = [
  './',
  './index.html',
  './app.css?v=1.8.6-3',
  './app.js?v=1.8.6-3',
  './fonts/barlow-condensed-latin-400-normal.woff2',
  './fonts/barlow-condensed-latin-700-normal.woff2',
];
const SHELL = [
  ...CORE,
  './fonts/barlow-condensed-latin-ext-400-normal.woff2',
  './fonts/barlow-condensed-latin-ext-700-normal.woff2',
  './manifest.webmanifest',
  './icon.svg',
  './icon-180.png',
  './icon-192.png',
  './icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      // 单项 404 或瞬时断网不应拖垮整次安装，但核心外壳全部失败时必须保留旧 SW，
      // 否则新 CACHE 为空、activate 还会清掉旧版本缓存。
      .then((cache) => Promise.allSettled(SHELL.map((url) => cache.add(url))))
      .then((results) => {
        const failed = SHELL.filter((_, index) => results[index].status === 'rejected');
        const coreFailed = failed.filter((url) => CORE.includes(url));
        if (coreFailed.length) {
          throw new Error(`核心资源预缓存失败 ${coreFailed.length}/${CORE.length}`);
        }
        if (failed.length) console.warn(`预缓存失败 ${failed.length}/${SHELL.length} 项，其余资源运行时补齐`);
      }),
  );
});

// 新版本装好后停在 waiting，等页面点「刷新」再接管：避免用户正在筛选/看比赛时被强换版，
// 换版后旧页面按 ?v=旧版本号请求的脚本已被 activate 清掉，会直接 404。
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      // 同源还部署着番剧、轻小说、galgame 等项目，只清理本项目前缀的旧缓存。
      .then((keys) => Promise.all(
        keys.filter((key) => key.startsWith('cs2-schedule-') && key !== CACHE).map((key) => caches.delete(key)),
      ))
      // 旧版本曾把数据请求（含错误的 404/500 与带 ?t= 的变体）写入缓存：
      // 全部清掉，数据走 network-first 会在下一次在线请求时重新回填。
      .then(() => caches.open(CACHE))
      .then((cache) => cache.keys().then((keys) => Promise.all(
        keys
          .filter((key) => new URL(key.url).pathname.includes('/data/'))
          .map((key) => cache.delete(key)),
      )))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // 数据文件优先走网络，离线或上游报错时回退缓存。
  if (url.pathname.includes('/data/') && url.pathname.endsWith('.json')) {
    // 刷新请求带 ?t= 时间戳：缓存键去掉查询串，避免每 10 分钟新增一条
    // 约 250KB 的条目，也让离线回退能命中上一次成功缓存。
    const cacheKey = `${url.origin}${url.pathname}`;
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            event.waitUntil(caches.open(CACHE).then((cache) => cache.put(cacheKey, copy)).catch(() => {}));
            return response;
          }
          // 429/5xx：有缓存就回退，避免限流或上游故障时页面直接报错。
          return caches.match(cacheKey).then((cached) => cached ?? response);
        })
        .catch(() => caches.match(cacheKey).then((cached) => cached ?? Response.error())),
    );
    return;
  }

  // Logo 文件名不含内容哈希：先回缓存保证秒开，同时后台拉新图并更新缓存。
  // 用 includes 而非 startsWith：GitHub Pages 项目站点路径是 /<repo>/data/logos/。
  if (url.pathname.includes('/data/logos/')) {
    event.respondWith(
      caches.match(request).then((cached) => {
        const network = fetch(request).then((response) => {
          if (response.ok) {
            const copy = response.clone();
            event.waitUntil(caches.open(CACHE).then((cache) => cache.put(request, copy)).catch(() => {}));
          }
          return response;
        }).catch(() => null);
        if (cached) {
          event.waitUntil(network.then(() => {}).catch(() => {}));
          return cached;
        }
        return network.then((response) => response ?? Response.error());
      }),
    );
    return;
  }

  // 页面导航：网络优先，1.5s 内没回来先给缓存外壳，拿到新 HTML 后按 pathname 回写。
  // 旧实现是 cache-first：发版后新 JS 已换、HTML 还是旧的，壳页与资源版本错配会直接报错。
  if (request.mode === 'navigate') {
    // 带 ?id= 等查询串时按 pathname 命中预缓存的页面外壳，hash 路由共用同一个外壳。
    const shellKey = `${url.origin}${url.pathname}`;
    event.respondWith(
      caches.match(shellKey).then((cached) => {
        const network = fetch(request).then((response) => {
          if (response.ok) {
            const copy = response.clone();
            event.waitUntil(caches.open(CACHE).then((cache) => cache.put(shellKey, copy)).catch(() => {}));
            return response;
          }
          // 部署中/回滚时的 502/404 不应盖掉可用的离线壳
          return cached || response;
        }).catch(() => cached || caches.match('./index.html').then((shell) => shell
          || new Response('', { status: 504, statusText: 'Offline' })));
        if (!cached) return network;
        const timer = new Promise((resolve) => setTimeout(() => resolve(cached), 1500));
        return Promise.race([network, timer]);
      }),
    );
    return;
  }

  // 其他资源（尤其 ?v=）保持精确匹配，避免旧版本脚本被错误命中。
  event.respondWith(
    caches.match(request).then((cached) => cached ?? fetch(request).then((response) => {
      if (response.ok) {
        const copy = response.clone();
        event.waitUntil(caches.open(CACHE).then((cache) => cache.put(request, copy)).catch(() => {}));
      }
      return response;
    })),
  );
});
