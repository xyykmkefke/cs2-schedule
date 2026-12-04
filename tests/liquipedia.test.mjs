import test from 'node:test';
import assert from 'node:assert/strict';
import { LiquipediaClient } from '../scripts/liquipedia.mjs';

function stubFetch(impl) {
  const original = globalThis.fetch;
  globalThis.fetch = impl;
  return () => { globalThis.fetch = original; };
}

const jsonResponse = (body) => new Response(JSON.stringify(body), { status: 200 });

test('getWikitexts 解析规范化+重定向两跳', async (t) => {
  const restore = stubFetch(async () => jsonResponse({
    query: {
      normalized: [{ from: 'foo', to: 'Foo' }],
      redirects: [{ from: 'Foo', to: 'Bar' }],
      pages: [{ title: 'Bar', revisions: [{ slots: { main: { content: 'CONTENT' } } }] }],
    },
  }));
  t.after(restore);
  const client = new LiquipediaClient({ minIntervalMs: 0, retries: 0 });
  const map = await client.getWikitexts(['foo']);
  assert.equal(map.get('foo'), 'CONTENT');
});

test('getWikitexts 对 404 不重试', async (t) => {
  let calls = 0;
  const restore = stubFetch(async () => {
    calls += 1;
    return new Response('missing', { status: 404, statusText: 'Not Found' });
  });
  t.after(restore);
  const client = new LiquipediaClient({ minIntervalMs: 0, retries: 3 });
  await assert.rejects(client.getWikitexts(['x']), /HTTP 404/);
  assert.equal(calls, 1);
});

test('5xx 末次尝试不再 sleep，并取消错误响应体', async (t) => {
  let calls = 0;
  let cancelled = false;
  const restore = stubFetch(async () => {
    calls += 1;
    return {
      ok: false,
      status: 500,
      statusText: 'Server Error',
      headers: new Headers(),
      body: { cancel: async () => { cancelled = true; } },
    };
  });
  t.after(restore);
  const client = new LiquipediaClient({ minIntervalMs: 0, retries: 0 });
  const started = Date.now();
  await assert.rejects(client.getWikitexts(['x']), /HTTP 500/);
  assert.equal(calls, 1);
  assert.equal(cancelled, true);
  assert.ok(Date.now() - started < 1000);
});

test('429 末次尝试不再 sleep，并取消错误响应体', async (t) => {
  let cancelled = false;
  const restore = stubFetch(async () => ({
    ok: false,
    status: 429,
    statusText: 'Too Many Requests',
    headers: new Headers({ 'retry-after': '60' }),
    body: { cancel: async () => { cancelled = true; } },
  }));
  t.after(restore);
  const client = new LiquipediaClient({ minIntervalMs: 0, retries: 0 });
  const started = Date.now();
  await assert.rejects(client.getWikitexts(['x']), /HTTP 429/);
  assert.equal(cancelled, true);
  assert.ok(Date.now() - started < 1000);
});

test('resolveTeamNames 不把未解析的队伍写成已解析', async (t) => {
  const restore = stubFetch(async () => jsonResponse({
    parse: {
      text: '<span data-k="ghost">{{Team|ghost}}</span><span data-k="mouz"><a title="MOUZ" href="/counterstrike/MOUZ">MOUZ</a></span>',
    },
  }));
  t.after(restore);
  const client = new LiquipediaClient({ minIntervalMs: 0, retries: 0 });
  const result = await client.resolveTeamNames(['ghost', 'mouz']);
  assert.equal(result.has('ghost'), false);
  assert.deepEqual(result.get('mouz'), { name: 'MOUZ', page: 'MOUZ' });
});

test('listSubpages 达到上限时告警并返回已取到的子页', async (t) => {
  const urls = [];
  let pageNo = 0;
  const restore = stubFetch(async (url) => {
    urls.push(String(url));
    pageNo += 1;
    return jsonResponse({
      query: { allpages: Array.from({ length: 50 }, (_, i) => ({ title: `P/${pageNo}/${i}` })) },
      continue: { apcontinue: `next-${pageNo}` },
    });
  });
  t.after(restore);
  const client = new LiquipediaClient({ minIntervalMs: 0, retries: 0 });
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (message) => warnings.push(String(message));
  t.after(() => { console.warn = originalWarn; });
  const pages = await client.listSubpages('P');
  assert.equal(pages.length, 500);
  assert.match(warnings[0] ?? '', /已截断/);
  // 第二页必须带上一页返回的 continuation。
  assert.equal(new URL(urls[1]).searchParams.get('apcontinue'), 'next-1');
});

test('getImageUrls 请求 128px 缩略图', async (t) => {
  let requested = '';
  const restore = stubFetch(async (url) => {
    requested = String(url);
    return jsonResponse({
      query: { pages: [{ title: 'File:A.png', imageinfo: [{ thumburl: 'https://img/x.png' }] }] },
    });
  });
  t.after(restore);
  const client = new LiquipediaClient({ minIntervalMs: 0, retries: 0 });
  const urls = await client.getImageUrls(['A.png']);
  assert.equal(new URL(requested).searchParams.get('iiurlwidth'), '128');
  assert.equal(urls.get('A.png'), 'https://img/x.png');
});

test('getImageUrls 解析文件重定向', async (t) => {
  const restore = stubFetch(async () => jsonResponse({
    query: {
      pages: [{ title: 'File:B.png', imageinfo: [{ thumburl: 'https://img/b.png' }] }],
      redirects: [{ from: 'File:A.png', to: 'File:B.png' }],
    },
  }));
  t.after(restore);
  const client = new LiquipediaClient({ minIntervalMs: 0, retries: 0 });
  const urls = await client.getImageUrls(['A.png']);
  assert.equal(urls.get('A.png'), 'https://img/b.png');
});

test('#request 对 429 重试后成功', async (t) => {
  let calls = 0;
  const restore = stubFetch(async () => {
    calls += 1;
    if (calls <= 2) {
      return new Response('rate limited', { status: 429, headers: { 'retry-after': '0.01' } });
    }
    return jsonResponse({ query: { pages: [] } });
  });
  t.after(restore);
  const client = new LiquipediaClient({ minIntervalMs: 0, retries: 2 });
  const map = await client.getWikitexts(['x']);
  assert.equal(calls, 3);
  assert.ok(map instanceof Map);
});

test('长参数批量解析改走 POST', async (t) => {
  let captured;
  const restore = stubFetch(async (url, init) => {
    captured = { url: String(url), init };
    return jsonResponse({ parse: { text: '' } });
  });
  t.after(restore);
  const codes = Array.from({ length: 60 }, (_, i) => `verylongteamcode${i}x`);
  const client = new LiquipediaClient({ minIntervalMs: 0, retries: 0 });
  await client.resolveTeamNames(codes);
  assert.equal(captured.init.method, 'POST');
  assert.match(String(captured.init.body), /action=parse/);
  assert.equal(new URL(captured.url).searchParams.get('titles'), null);
});

test('getWikitexts 单批失败保留此前批次已解析页面', async (t) => {
  let calls = 0;
  const restore = stubFetch(async () => {
    calls += 1;
    if (calls === 1) {
      return jsonResponse({
        query: { pages: [{ title: 'T0', revisions: [{ slots: { main: { content: 'FIRST' } } }] }] },
      });
    }
    return new Response('boom', { status: 500 });
  });
  t.after(restore);
  const client = new LiquipediaClient({ minIntervalMs: 0, retries: 0 });
  const titles = Array.from({ length: 41 }, (_, i) => `T${i}`);
  const map = await client.getWikitexts(titles);
  assert.equal(map.get('T0'), 'FIRST');
  assert.equal(calls, 2);
});

test('#request 对 200+maxlag 退避重试', async (t) => {
  let calls = 0;
  const restore = stubFetch(async () => {
    calls += 1;
    if (calls === 1) return jsonResponse({ error: { code: 'maxlag', info: 'Waiting for db' } });
    return jsonResponse({ query: { pages: [] } });
  });
  t.after(restore);
  const client = new LiquipediaClient({ minIntervalMs: 0, retries: 1 });
  const map = await client.getWikitexts(['x']);
  assert.equal(calls, 2);
  assert.ok(map instanceof Map);
});

test('getImageUrls 单批失败保留其他批次已解析 URL', async (t) => {
  let calls = 0;
  const restore = stubFetch(async () => {
    calls += 1;
    if (calls === 1) {
      return jsonResponse({
        query: { pages: [{ title: 'File:A.png', imageinfo: [{ thumburl: 'https://img/a.png' }] }] },
      });
    }
    return new Response('boom', { status: 500 });
  });
  t.after(restore);
  const client = new LiquipediaClient({ minIntervalMs: 0, retries: 0 });
  const names = ['A.png', ...Array.from({ length: 40 }, (_, i) => `B${i}.png`)];
  const urls = await client.getImageUrls(names);
  assert.equal(urls.get('A.png'), 'https://img/a.png');
  assert.equal(calls, 2);
});