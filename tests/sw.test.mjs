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