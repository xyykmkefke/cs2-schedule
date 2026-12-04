import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer, resolveRequestPath } from '../scripts/serve.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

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
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});