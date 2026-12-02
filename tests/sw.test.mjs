import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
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