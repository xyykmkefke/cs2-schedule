import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;

test('sw.js 只清理本项目前缀的缓存', () => {
  assert.match(sw, /const CACHE = 'cs2-schedule-v[\d.]+-\d+';/);
  // 同源还部署着番剧、轻小说、galgame：activate 必须按前缀过滤，不能删光所有非当前缓存。
  assert.match(sw, /startsWith\('cs2-schedule-'\)/);
  assert.doesNotMatch(sw, /filter\(\(key\) => key !== CACHE\)/);
});

test('sw.js 缓存名与预缓存版本同 package.json 一致', () => {
  assert.match(sw, new RegExp(`const CACHE = 'cs2-schedule-v${version.replace(/\./g, '\\.')}-\\d+';`));
  const precached = [...sw.matchAll(/\?v=([\d.]+)-\d+/g)].map((m) => m[1]);
  assert.ok(precached.length > 0, 'sw.js 没有带 ?v= 的预缓存条目');
  for (const value of precached) assert.equal(value, version);
});

test('页面引用的 ?v= 与当前版本一致', () => {
  const pages = ['index.html', 'events.html', 'event.html', 'match.html', 'teams.html', 'team.html'];
  for (const page of pages) {
    const html = fs.readFileSync(path.join(root, page), 'utf8');
    const refs = [...html.matchAll(/\?v=([\d.]+)-\d+/g)].map((m) => m[1]);
    assert.ok(refs.length > 0, `${page} 没有带 ?v= 的资源引用`);
    // 版本升了却漏改页面，会让老用户继续从 SW 缓存里拿旧脚本。
    for (const value of refs) assert.equal(value, version, `${page} 的 ?v= 与 package.json 版本不一致`);
  }
});

test('SW 预缓存与 manifest 图标指向的文件都存在', () => {
  const shell = sw.slice(sw.indexOf('const SHELL = ['), sw.indexOf('];', sw.indexOf('const SHELL = [')));
  const entries = [...shell.matchAll(/'\.\/([^']*)'/g)].map((m) => m[1].split('?')[0]).filter(Boolean);
  assert.ok(entries.length >= 7, `SHELL 条目过少：${entries.length}`);
  for (const entry of entries) {
    const target = entry.endsWith('/') ? path.join(root, 'index.html') : path.join(root, entry);
    assert.ok(fs.existsSync(target), `SHELL 条目不存在：${entry}`);
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.webmanifest'), 'utf8'));
  assert.equal(manifest.start_url, './');
  assert.equal(manifest.scope, './');
  for (const icon of manifest.icons ?? []) {
    assert.ok(fs.existsSync(path.join(root, icon.src)), `manifest 图标不存在：${icon.src}`);
  }
});

/** 在 vm 里加载 sw.js，用内存 Cache 与可控 fetch 观察真实行为。 */
function createSwHarness(network) {
  const store = new Map();
  const keyUrl = (key) => (typeof key === 'string' ? key : key.url);
  const cache = {
    put: async (key, response) => { store.set(keyUrl(key), response); },
    keys: async () => [...store.keys()].map((url) => ({ url })),
    delete: async (key) => store.delete(keyUrl(key)),
    addAll: async () => {},
  };
  const caches = {
    open: async () => cache,
    match: async (key) => store.get(keyUrl(key)),
    keys: async () => ['cs2-schedule-v1.6.5-1'],
    delete: async () => true,
  };
  const listeners = {};
  const self = {
    location: { origin: 'https://example.test' },
    addEventListener: (type, fn) => { listeners[type] = fn; },
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
  };
  const sandbox = {
    self,
    caches,
    URL,
    Response,
    console,
    fetch: (...args) => network(...args),
  };
  vm.runInNewContext(sw, sandbox);
  return {
    listeners,
    store,
    setNetwork(fn) { sandbox.fetch = (...args) => fn(...args); },
  };
}

function dispatchFetch(handler, url, mode = 'cors') {
  let response;
  handler({
    request: { method: 'GET', url, mode },
    respondWith(promise) { response = promise; },
  });
  return response;
}

test('sw.js 数据请求用去查询串的键缓存，只保留一条', async () => {
  const harness = createSwHarness(async () => new Response('{"v":1}', { status: 200 }));
  const handler = harness.listeners.fetch;
  await dispatchFetch(handler, 'https://example.test/data/schedule.json?t=1');
  await dispatchFetch(handler, 'https://example.test/data/schedule.json?t=2');
  assert.deepEqual([...harness.store.keys()], ['https://example.test/data/schedule.json']);
});

test('sw.js 离线时用去查询串的键回退数据', async () => {
  const harness = createSwHarness(async () => new Response('{"cached":true}', { status: 200 }));
  const handler = harness.listeners.fetch;
  await dispatchFetch(handler, 'https://example.test/data/schedule.json?t=1');
  harness.setNetwork(async () => { throw new Error('offline'); });
  const response = await dispatchFetch(handler, 'https://example.test/data/schedule.json?t=999');
  assert.equal(await response.text(), '{"cached":true}');
});

test('sw.js 离线导航按 pathname 命中预缓存页面', async () => {
  const harness = createSwHarness(async () => { throw new Error('offline'); });
  harness.store.set('https://example.test/event.html', new Response('<html>shell</html>'));
  const response = await dispatchFetch(
    harness.listeners.fetch,
    'https://example.test/event.html?id=pgl-major-singapore-2026',
    'navigate',
  );
  assert.equal(await response.text(), '<html>shell</html>');
});

test('sw.js 不缓存非 2xx 响应', async () => {
  const harness = createSwHarness(async () => new Response('missing', { status: 404 }));
  const handler = harness.listeners.fetch;
  const response = await dispatchFetch(handler, 'https://example.test/data/schedule.json');
  assert.equal(response.status, 404);
  assert.equal(harness.store.size, 0);
});

test('sw.js activate 清理旧版本遗留的带查询串数据缓存', async () => {
  const harness = createSwHarness(async () => new Response('x'));
  harness.store.set('https://example.test/data/schedule.json?t=1', new Response('old'));
  harness.store.set('https://example.test/data/schedule.json', new Response('new'));
  let pending;
  harness.listeners.activate({ waitUntil: (promise) => { pending = promise; } });
  await pending;
  assert.deepEqual([...harness.store.keys()], ['https://example.test/data/schedule.json']);
});