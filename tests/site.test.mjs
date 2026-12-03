import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8');
const pages = ['index.html', 'events.html', 'event.html', 'match.html', 'teams.html', 'team.html'];
const sw = read('sw.js');
const css = read('app.css');
const cache = /const CACHE = '([^']+)';/.exec(sw)[1];
const cacheParts = /-v(\d+\.\d+\.\d+)-(\d+)$/.exec(cache);

test('页面 ?v= 的版本与缓存后缀和 sw.js CACHE 完全一致', () => {
  assert.ok(cacheParts, `CACHE 名不合法：${cache}`);
  const suffix = `v=${cacheParts[1]}-${cacheParts[2]}`;
  for (const page of pages) {
    const refs = [...read(page).matchAll(/\?v=([\d.]+-\d+)/g)].map((m) => m[1]);
    assert.ok(refs.length > 0, `${page} 没有带版本后缀的资源`);
    for (const ref of refs) assert.equal(`v=${ref}`, suffix, `${page} 的资源版本与 CACHE 不一致`);
  }
});

test('[hidden] 有全局兜底，display 规则不能覆盖', () => {
  assert.match(css, /\[hidden\]\s*\{\s*display:\s*none\s*!important;\s*\}/);
});

test('六个页面最多一个静态 h1，且品牌不是 h1', () => {
  for (const page of pages) {
    const html = read(page);
    const count = (html.match(/<h1[\s>]/g) ?? []).length;
    assert.ok(count <= 1, `${page} 有 ${count} 个 h1`);
    assert.match(html, /<p class="brand-title">/, `${page} 品牌标题未改为 p`);
  }
  for (const page of ['index.html', 'events.html', 'teams.html']) {
    assert.equal((read(page).match(/<h1[\s>]/g) ?? []).length, 1, `${page} 需要页面级 h1`);
  }
});

test('主题底色在 HTML 与 manifest 中一致', () => {
  for (const page of pages) {
    assert.match(read(page), /<meta name="theme-color" content="#0f0f19"/, `${page} theme-color 不一致`);
  }
  const manifest = JSON.parse(read('manifest.webmanifest'));
  assert.equal(manifest.background_color, '#0f0f19');
  assert.equal(manifest.theme_color, '#0f0f19');
});

test('状态页签有 tablist/tab 角色，详情页不误标 aria-current', () => {
  const index = read('index.html');
  assert.match(index, /class="status-tabs" role="tablist"/);
  assert.equal((index.match(/role="tab"/g) ?? []).length, 4);
  for (const page of ['match.html', 'event.html', 'team.html']) {
    assert.doesNotMatch(read(page), /aria-current="page"/, `${page} 仍有错误的 aria-current`);
  }
});