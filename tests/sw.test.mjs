import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const cacheName = /const CACHE = '([^']+)';/.exec(sw)[1];
const origin = 'https://example.test';

test('sw.js 只清理本项目前缀的缓存', () => {
  assert.match(sw, /const CACHE = 'cs2-schedule-v[\d.]+-\d+';/);
  // 同源还部署着番剧、轻小说、galgame：activate 必须按前缀过滤，不能删光所有非当前缓存。
  assert.match(sw, /startsWith\('cs2-schedule-'\)/);
  assert.doesNotMatch(sw, /filter\(\(key\) => key !== CACHE\)/);
});

test('sw.js 缓存名与预缓存版本同 package.json 一致', () => {
  assert.match(sw, new RegExp(`const CACHE = 'cs2-schedule-v${version.replace(/\./g, '\\.')}-\\d+';`));
  const cacheSuffix = /-v[\d.]+-(\d+)$/.exec(cacheName)?.[1];
  assert.ok(cacheSuffix, `CACHE 缺少 -N 后缀：${cacheName}`);
  const expected = `${version}-${cacheSuffix}`;
  // 版本必须连 -N 缓存后缀一起比，只比 x.y.z 会漏掉 -3/-4 不一致。
  const precached = [...sw.matchAll(/\?v=([\d.]+-\d+)/g)].map((m) => m[1]);
  assert.ok(precached.length > 0, 'sw.js 没有带 ?v= 的预缓存条目');
  for (const value of precached) assert.equal(value, expected);
  // CORE 的样式/脚本必须带当前版本后缀，否则首次离线打开会缺资源。
  // 字体无版本后缀，单独由文件存在性测试覆盖。
  const core = sw.slice(sw.indexOf('const CORE = ['), sw.indexOf('];', sw.indexOf('const CORE = [')));
  for (const name of ['app.css', 'app.js']) {
    assert.ok(core.includes(`./${name}?v=${expected}'`), `CORE 缺少带版本的 ${name}`);
  }
});

test('页面引用的 ?v= 与当前版本一致', () => {
  const pages = ['index.html'];
  for (const page of pages) {
    const html = fs.readFileSync(path.join(root, page), 'utf8');
    const refs = [...html.matchAll(/\?v=([\d.]+)-\d+/g)].map((m) => m[1]);
    assert.ok(refs.length > 0, `${page} 没有带 ?v= 的资源引用`);
    // 版本升了却漏改页面，会让老用户继续从 SW 缓存里拿旧脚本。
    for (const value of refs) assert.equal(value, version, `${page} 的 ?v= 与 package.json 版本不一致`);
  }
});

test('SW 预缓存与 manifest 图标指向的文件都存在', () => {
  const coreStart = sw.indexOf('const CORE = [');
  const core = sw.slice(coreStart, sw.indexOf('];', coreStart));
  const shellStart = sw.indexOf('const SHELL = [');
  const shell = sw.slice(shellStart, sw.indexOf('];', shellStart));
  const entries = [...`${core}${shell}`.matchAll(/'\.\/([^']*)'/g)]
    .map((m) => m[1].split('?')[0])
    .filter(Boolean);
  assert.ok(entries.length >= 7, `SHELL 条目过少：${entries.length}`);
  for (const entry of entries) {
    const target = entry.endsWith('/') ? path.join(root, 'index.html') : path.join(root, entry);
    assert.ok(fs.existsSync(target), `SHELL 条目不存在：${entry}`);
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.webmanifest'), 'utf8'));
  assert.equal(manifest.start_url, './');
  assert.equal(manifest.scope, './');
  // icons 为空时逐个 existsSync 会零迭代，必须先断言存在图标。
  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length > 0, 'manifest 缺少 icons');
  for (const icon of manifest.icons) {
    assert.ok(fs.existsSync(path.join(root, icon.src)), `manifest 图标不存在：${icon.src}`);
    // manifest 声明的图标必须真的进预缓存，而不是只存在于磁盘。
    assert.ok(entries.includes(icon.src), `manifest 图标未预缓存：${icon.src}`);
  }
  assert.ok(entries.includes('icon-180.png'), 'apple-touch-icon 未预缓存');
});

/** 在 vm 里加载 sw.js，用多缓存内存 Cache、可注入的 fetch 观察真实行为。 */
function createSwHarness(network) {
  const stores = new Map();
  const keyOf = (key) => (typeof key === 'string' ? key : key.url);
  const cacheFor = (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const store = stores.get(name);
    return {
      put: async (key, response) => { store.set(keyOf(key), response); },
      add: async (key) => {
        const response = await network(key);
        if (!response.ok) throw new Error(`add failed ${key} ${response.status}`);
        store.set(keyOf(key), response);
      },
      addAll: async (keys) => { for (const key of keys) await cacheFor(name).add(key); },
      match: async (key) => store.get(keyOf(key)),
      keys: async () => [...store.keys()].map((url) => ({ url })),
      delete: async (key) => store.delete(keyOf(key)),
    };
  };
  const caches = {
    open: async (name) => cacheFor(name),
    match: async (key) => {
      for (const store of stores.values()) {
        const hit = store.get(keyOf(key));
        if (hit) return hit;
      }
      return undefined;
    },
    keys: async () => [...stores.keys()],
    delete: async (name) => stores.delete(name),
  };
  const listeners = {};
  const pending = [];
  let current = network;
  const self = {
    location: { origin },
    addEventListener: (type, fn) => { listeners[type] = fn; },
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
  };
  vm.runInNewContext(sw, {
    self,
    caches,
    URL,
    Response,
    console,
    // SW 里 1.5s 网络竞速用到 setTimeout：vm 沙箱补上浏览器全局，否则导航分支直接 ReferenceError
    setTimeout,
    clearTimeout,
    fetch: (...args) => current(...args),
  });
  return {
    listeners,
    stores,
    pending,
    cacheFor,
    setNetwork(fn) { current = (...args) => fn(...args); },
  };
}

function dispatchFetch(harness, url, mode = 'cors') {
  let response;
  harness.listeners.fetch({
    request: { method: 'GET', url, mode },
    respondWith(promise) { response = promise; },
    waitUntil(promise) { harness.pending.push(promise); },
  });
  return response;
}

async function flush(harness) {
  while (harness.pending.length) await Promise.all(harness.pending.splice(0));
}

function dispatchLifecycle(harness, type) {
  let promise;
  harness.listeners[type]({ waitUntil(value) { promise = value; } });
  return promise;
}

test('sw.js 对 logo 先回缓存并在后台更新', async () => {
  const harness = createSwHarness(async () => new Response('new', { status: 200 }));
  const url = `${origin}/data/logos/navi.png`;
  const cache = harness.cacheFor(cacheName);
  await cache.put(url, new Response('old', { status: 200 }));
  const response = await dispatchFetch(harness, url);
  // 缓存优先：旧图立刻返回，不阻塞首屏。
  assert.equal(await response.text(), 'old');
  await flush(harness);
  // 后台已用新图更新缓存，换 Logo 后不再永久旧图。
  const updated = await cache.match(url);
  assert.equal(await updated.text(), 'new');
});

test('sw.js logo SWR 在项目站点路径下也生效', async () => {
  const harness = createSwHarness(async () => new Response('new', { status: 200 }));
  // GitHub Pages 项目站点真实路径带 /cs2-schedule 前缀。
  const url = `${origin}/cs2-schedule/data/logos/navi.png`;
  const cache = harness.cacheFor(cacheName);
  await cache.put(url, new Response('old', { status: 200 }));
  const response = await dispatchFetch(harness, url);
  assert.equal(await response.text(), 'old');
  await flush(harness);
  const updated = await cache.match(url);
  assert.equal(await updated.text(), 'new');
});

test('sw.js logo 404 不写入缓存并原样返回', async () => {
  const harness = createSwHarness(async () => new Response('missing', { status: 404 }));
  const url = `${origin}/data/logos/x.png`;
  const response = await dispatchFetch(harness, url);
  assert.equal(response.status, 404);
  await flush(harness);
  // 否则 cache-first 会把这个 404 永久返回给页面。
  assert.equal(await harness.cacheFor(cacheName).match(url), undefined);
});

test('sw.js 静态资源 500 不写入缓存', async () => {
  const harness = createSwHarness(async () => new Response('boom', { status: 500 }));
  const url = `${origin}/app.js?v=1.6.5-4`;
  const response = await dispatchFetch(harness, url);
  assert.equal(response.status, 500);
  await flush(harness);
  assert.equal(await harness.cacheFor(cacheName).match(url), undefined);
});

test('sw.js 数据请求用去查询串的键缓存，只保留一条', async () => {
  const harness = createSwHarness(async () => new Response('{"v":1}', { status: 200 }));
  await dispatchFetch(harness, `${origin}/data/schedule.json?t=1`);
  await flush(harness);
  await dispatchFetch(harness, `${origin}/data/schedule.json?t=2`);
  await flush(harness);
  assert.deepEqual([...(harness.stores.get(cacheName)?.keys() ?? [])], [`${origin}/data/schedule.json`]);
});

test('sw.js 离线时用去查询串的键回退数据', async () => {
  const harness = createSwHarness(async () => new Response('{"cached":true}', { status: 200 }));
  await dispatchFetch(harness, `${origin}/data/schedule.json?t=1`);
  await flush(harness);
  harness.setNetwork(async () => { throw new Error('offline'); });
  const response = await dispatchFetch(harness, `${origin}/data/schedule.json?t=999`);
  assert.equal(await response.text(), '{"cached":true}');
});

test('sw.js 上游 5xx 时回退上一次成功缓存', async () => {
  const harness = createSwHarness(async () => new Response('{"cached":true}', { status: 200 }));
  await dispatchFetch(harness, `${origin}/data/schedule.json?t=1`);
  await flush(harness);
  harness.setNetwork(async () => new Response('boom', { status: 500 }));
  const response = await dispatchFetch(harness, `${origin}/data/schedule.json?t=2`);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), '{"cached":true}');
  await flush(harness);
  // 回退旧缓存时绝不能把 500 正文写进缓存（下一步离线会喂给页面）。
  const cached = await harness.cacheFor(cacheName).match(`${origin}/data/schedule.json`);
  assert.equal(cached.status, 200);
});

test('sw.js 已有缓存时 404 不覆盖旧数据', async () => {
  const harness = createSwHarness(async () => new Response('{"cached":true}', { status: 200 }));
  await dispatchFetch(harness, `${origin}/data/schedule.json?t=1`);
  await flush(harness);
  harness.setNetwork(async () => new Response('missing', { status: 404 }));
  const response = await dispatchFetch(harness, `${origin}/data/schedule.json?t=2`);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), '{"cached":true}');
  const cached = await harness.cacheFor(cacheName).match(`${origin}/data/schedule.json`);
  assert.equal(cached.status, 200);
});

test('sw.js 不缓存非 2xx 响应', async () => {
  const harness = createSwHarness(async () => new Response('missing', { status: 404 }));
  const response = await dispatchFetch(harness, `${origin}/data/schedule.json`);
  await flush(harness);
  assert.equal(response.status, 404);
  assert.equal(harness.stores.size, 0);
});

test('sw.js 离线导航按 pathname 命中预缓存外壳（hash 路由共用同一个外壳）', async () => {
  const harness = createSwHarness(async () => { throw new Error('offline'); });
  await harness.cacheFor(cacheName).put(`${origin}/`, new Response('<html>shell</html>'));
  const response = await dispatchFetch(
    harness,
    `${origin}/?from=share`,
    'navigate',
  );
  assert.equal(await response.text(), '<html>shell</html>');
});

test('sw.js 其他资源保持 ?v= 精确匹配，不命中旧版本', async () => {
  const harness = createSwHarness(async () => { throw new Error('offline'); });
  await harness.cacheFor(cacheName).put(`${origin}/app.js?v=1.6.5-1`, new Response('old-js'));
  const hit = await dispatchFetch(harness, `${origin}/app.js?v=1.6.5-1`);
  assert.equal(await hit.text(), 'old-js');
  // 旧版本号不得命中同名前缀，离线时应直接失败而不是回退旧脚本。
  await assert.rejects(dispatchFetch(harness, `${origin}/app.js?v=1.6.4-1`));
});

test('sw.js 运行时缓存非 data 静态资源', async () => {
  const harness = createSwHarness(async () => new Response('js-body'));
  const response = await dispatchFetch(harness, `${origin}/app.js?v=1.6.5-2`);
  await flush(harness);
  assert.equal(await response.text(), 'js-body');
  assert.ok(harness.stores.get(cacheName)?.has(`${origin}/app.js?v=1.6.5-2`));
});

test('sw.js install 单项失败不阻断整次安装', async () => {
  const harness = createSwHarness(async (url) => (
    String(url).includes('icon.svg')
      ? new Response('missing', { status: 404 })
      : new Response('ok', { status: 200 })
  ));
  await dispatchLifecycle(harness, 'install');
  // SHELL 共 13 项，icon.svg 404，其余 12 项仍应进入缓存。
  assert.equal(harness.stores.get(cacheName)?.size, 12);
});

test('sw.js install 核心资源失败时拒绝安装，保留旧缓存', async () => {
  const harness = createSwHarness(async (url) => (
    String(url).endsWith('index.html')
      ? new Response('missing', { status: 404 })
      : new Response('ok', { status: 200 })
  ));
  await harness.cacheFor(cacheName).put(`${origin}/old.html`, new Response('old'));
  await assert.rejects(dispatchLifecycle(harness, 'install'), /核心资源预缓存失败/);
  assert.ok(harness.stores.get(cacheName)?.has(`${origin}/old.html`));
});

test('sw.js activate 清理旧版本与全部 data 缓存，保留兄弟项目', async () => {
  const harness = createSwHarness(async () => new Response('x'));
  const current = harness.cacheFor(cacheName);
  await current.put(`${origin}/data/schedule.json?t=1`, new Response('old'));
  await current.put(`${origin}/data/schedule.json`, new Response('old-2'));
  await current.put(`${origin}/app.js?v=1.6.5-1`, new Response('js'));
  await current.put(`${origin}/event.html`, new Response('html'));
  await harness.cacheFor('cs2-schedule-v1.6.4-1').put(`${origin}/app.js`, new Response('old'));
  await harness.cacheFor('yuc-gl-1').put(`${origin}/x`, new Response('yuc'));

  await dispatchLifecycle(harness, 'activate');

  assert.deepEqual([...harness.stores.keys()].sort(), [cacheName, 'yuc-gl-1'].sort());
  assert.deepEqual(
    [...(harness.stores.get(cacheName)?.keys() ?? [])].sort(),
    [`${origin}/app.js?v=1.6.5-1`, `${origin}/event.html`].sort(),
  );
});
