import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer, resolveRequestPath } from '../scripts/serve.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('304 判断在 readFile 之前，命中时不再读正文', async () => {
  const src = await fs.readFile(new URL('../scripts/serve.mjs', import.meta.url), 'utf8');
  const cond = src.indexOf('HTTP_DATE.test(since)');
  const read = src.indexOf('handle.readFile()');
  assert.ok(cond > 0 && read > cond, '条件请求必须在读取正文前判断');
});

test('resolveRequestPath 拒绝兄弟前缀目录与点目录', () => {
  assert.equal(resolveRequestPath(root, '/index.html'), path.join(root, 'index.html'));
  assert.equal(
    resolveRequestPath(root, '/data/schedule.json'),
    path.join(root, 'data', 'schedule.json'),
  );
  assert.equal(resolveRequestPath(root, '/../cs2-schedule-evil/x.txt'), null);
  assert.equal(resolveRequestPath(root, '/.git/config'), null);
  assert.equal(resolveRequestPath(root, '/'), path.join(root, 'index.html'));
});

test('预览服务器正常返回首页并拒绝穿越/点目录', async () => {
  const server = createServer(root);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const ok = await fetch(`http://127.0.0.1:${port}/index.html`);
    assert.equal(ok.status, 200);
    assert.match(ok.headers.get('content-type') ?? '', /text\/html/);

    const traversal = await fetch(`http://127.0.0.1:${port}/..%2f..%2fWindows%2fwin.ini`);
    assert.equal(traversal.status, 403);

    const dot = await fetch(`http://127.0.0.1:${port}/.git/config`);
    assert.equal(dot.status, 403);

    const lastModified = ok.headers.get('last-modified');
    assert.ok(lastModified, '缺少 Last-Modified');
    const conditional = await fetch(`http://127.0.0.1:${port}/index.html`, {
      headers: { 'If-Modified-Since': lastModified },
    });
    assert.equal(conditional.status, 304);

    // 客户端时间早于文件时间时必须返回 200；若实现写成“带了 IMS 就 304”会在这里变红。
    const stale = await fetch(`http://127.0.0.1:${port}/index.html`, {
      headers: { 'If-Modified-Since': new Date(0).toUTCString() },
    });
    assert.equal(stale.status, 200);

    // 非标准日期不能被 Date.parse 放行：0/9999-12-31 都不是合法 HTTP-date。
    for (const bad of ['0', '9999-12-31', 'garbage']) {
      const invalid = await fetch(`http://127.0.0.1:${port}/index.html`, {
        headers: { 'If-Modified-Since': bad },
      });
      assert.equal(invalid.status, 200, `非法 If-Modified-Since 不应命中 304：${bad}`);
    }

    // 数据 JSON 同样要走条件请求，避免每次导航重传数百 KB。
    const data = await fetch(`http://127.0.0.1:${port}/data/schedule.json`);
    assert.equal(data.status, 200);
    const dataModified = data.headers.get('last-modified');
    assert.ok(dataModified, '数据 JSON 缺少 Last-Modified');
    const dataConditional = await fetch(`http://127.0.0.1:${port}/data/schedule.json`, {
      headers: { 'If-Modified-Since': dataModified },
    });
    assert.equal(dataConditional.status, 304);

    // 静态预览服务器只服务读取；写方法必须 405 并声明 Allow。
    const post = await fetch(`http://127.0.0.1:${port}/package.json`, { method: 'POST' });
    assert.equal(post.status, 405);
    assert.match(post.headers.get('allow') ?? '', /GET/);
    const head = await fetch(`http://127.0.0.1:${port}/index.html`, { method: 'HEAD' });
    assert.equal(head.status, 200);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});