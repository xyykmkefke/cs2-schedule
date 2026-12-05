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
  const suffix = `?v=${cacheParts[1]}-${cacheParts[2]}`;
  for (const page of pages) {
    const html = read(page);
    // 每个本地样式/脚本引用都必须带版本后缀，而不是“每页至少有一个”就放行。
    const refs = [...html.matchAll(/(?:href|src)="(app\.css|app\.js|pages\.js)(\?v=[^"]*)?"/g)];
    assert.ok(refs.length > 0, `${page} 没有本地资源引用`);
    for (const [, file, version] of refs) {
      assert.equal(version, suffix, `${page} 的 ${file} 版本不一致或缺失`);
    }
  }
});

test('每页必需资源齐全且带当前版本', () => {
  const suffix = `?v=${cacheParts[1]}-${cacheParts[2]}`;
  for (const page of pages) {
    const html = read(page);
    // 只校验“已有引用”的版本不够：删掉脚本或 manifest 链接也必须变红。
    assert.ok(html.includes(`href="app.css${suffix}"`), `${page} 缺少 app.css 或版本不对`);
    assert.match(html, /<link rel="manifest" href="manifest\.webmanifest"/, `${page} 缺少 manifest`);
    const script = page === 'index.html' ? 'app.js' : 'pages.js';
    assert.ok(html.includes(`src="${script}${suffix}"`), `${page} 缺少 ${script} 或版本不对`);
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

test('主题底色在 HTML、manifest 与 CSS 中一致', () => {
  for (const page of pages) {
    assert.match(read(page), /<meta name="theme-color" content="#0f0f19"/, `${page} theme-color 不一致`);
  }
  const manifest = JSON.parse(read('manifest.webmanifest'));
  assert.equal(manifest.background_color, '#0f0f19');
  assert.equal(manifest.theme_color, '#0f0f19');
  // 只比 manifest/状态栏挡不住 app.css 底色漂移，standalone 下会出现色带。
  assert.match(css, /--bg:\s*#0f0f19/);
});

test('状态页签有 tablist/tab 角色，详情页不误标 aria-current', () => {
  const index = read('index.html');
  assert.match(index, /class="status-tabs" role="tablist"/);
  assert.equal((index.match(/role="tab"/g) ?? []).length, 4);
  // 四个 tab 都要指向同一个 tabpanel。
  assert.equal((index.match(/aria-controls="match-list"/g) ?? []).length, 4);
  assert.match(index, /id="match-list"[^>]*role="tabpanel"/);
  for (const page of ['match.html', 'event.html', 'team.html']) {
    assert.doesNotMatch(read(page), /aria-current="page"/, `${page} 仍有错误的 aria-current`);
  }
  // 比赛详情属于赛程分区，active 不能再标在“赛事”上。
  const match = read('match.html');
  assert.match(match, /<a href="index.html" class="active">赛程<\/a>/);
  assert.doesNotMatch(match, /<a href="events.html" class="active">/);
});

test('战队页筛选结果有 role=status 反馈', () => {
  assert.match(read('teams.html'), /id="team-filter-status"[^>]*role="status"/);
  assert.match(read('pages.js'), /team-filter-status/);
});

test('旧卡片样式已删除，已结束 Logo 不再套灰度滤镜', () => {
  assert.doesNotMatch(css, /\.match-card\s*\{/);
  assert.doesNotMatch(css, /is-finished[^{}]*\{[^}]*filter:\s*grayscale/);
  assert.doesNotMatch(css, /\.map-halves\s*\{/);
});

test('触屏输入 16px 走 pointer coarse，抽屉打开时背景 inert', () => {
  assert.match(css, /@media \(pointer: coarse\)[\s\S]*?\.field input, \.field select \{ font-size: 16px; \}/);
  assert.match(read('app.js'), /setBackgroundInert\(true\)/);
  assert.match(read('app.js'), /setBackgroundInert\(false\)/);
  assert.match(read('index.html'), /aria-modal="true"/);
});

test('PWA 图标包含 PNG，尺寸与 manifest 一致，六页都有 apple-touch-icon', () => {
  const manifest = JSON.parse(read('manifest.webmanifest'));
  const pngIcons = (manifest.icons ?? []).filter((icon) => icon.type === 'image/png');
  assert.deepEqual(pngIcons.map((icon) => icon.sizes).sort(), ['192x192', '512x512']);
  // 只查文件存在挡不住截断/尺寸错误的 PNG，直接读 IHDR 宽高。
  const pngSize = (name) => {
    const buf = fs.readFileSync(path.join(root, name));
    assert.equal(buf.toString('ascii', 1, 4), 'PNG', `${name} 不是 PNG`);
    return `${buf.readUInt32BE(16)}x${buf.readUInt32BE(20)}`;
  };
  for (const icon of manifest.icons ?? []) {
    assert.ok(fs.existsSync(path.join(root, icon.src)), `图标不存在：${icon.src}`);
    if (icon.type === 'image/png') {
      assert.equal(pngSize(icon.src), icon.sizes, `${icon.src} 实际尺寸与 manifest 不一致`);
    }
  }
  assert.equal(pngSize('icon-180.png'), '180x180');
  for (const page of pages) {
    assert.match(read(page), /rel="apple-touch-icon" href="icon-180\.png"/, `${page} 缺 apple-touch-icon`);
  }
});

test('队伍抽屉不阻塞等待 events.json', () => {
  const src = read('app.js');
  const open = src.slice(src.indexOf('async function openTeam'), src.indexOf('function closeDrawer'));
  // 首屏点开抽屉只该等 teams.json，events 在后台补齐。
  assert.doesNotMatch(open, /Promise\.all\(\[ensureEvents\(\), ensureTeams\(\)\]\)/);
  assert.match(open, /await ensureTeams\(\)/);
  assert.match(open, /ensureEvents\(\)\.then/);
});

test('数据请求保留条件请求（no-cache），不再用 no-store 绕缓存', () => {
  // no-store 会让浏览器每次都重新下载数份数百 KB 的 JSON，serve/Pages 的 304 也无从生效。
  for (const file of ['app.js', 'pages.js']) {
    const src = read(file);
    assert.doesNotMatch(src, /cache:\s*'no-store'/, `${file} 仍在使用 no-store`);
    assert.match(src, /cache:\s*'no-cache'/, `${file} 未使用 no-cache`);
  }
});

test('轮询在后台标签页暂停，内容未变不重绘', () => {
  const src = read('app.js');
  // 后台不可见时不该继续拉数据、重建 170 场 DOM。
  assert.match(src, /if \(!document\.hidden\) load\(false\);/);
  // generatedAt 未变代表内容一致（stableGeneratedAt 会沿用旧值），可直接跳过重绘。
  assert.match(src, /data\.generatedAt === previousGeneratedAt/);
  assert.match(src, /if \(!bustCache && previousGeneratedAt/);
});

test('轮询拿到新数据时失效 events/teams 缓存', () => {
  const src = read('app.js');
  const guard = src.indexOf('data.generatedAt === previousGeneratedAt');
  // generatedAt 变了说明赛程内容变了，赛事面板与队伍抽屉必须按需重取，
  // 否则长开标签页会显示会话起点的旧赛事、新赛事甚至会查不到而被隐藏。
  assert.ok(guard > 0, '缺少 generatedAt 判定');
  assert.ok(src.indexOf('state.events = null;', guard) > guard, '新数据后未失效 events');
  assert.ok(src.indexOf('state.teams = null;', guard) > guard, '新数据后未失效 teams');
});

test('findTeam 用 Object.hasOwn 挡住原型键', () => {
  for (const file of ['app.js', 'pages.js']) {
    // 直接 teams[code] 会让 ?id=__proto__/constructor 命中原型链，渲染伪队伍页。
    assert.match(read(file), /Object\.hasOwn\(teams, code\)/, `${file} 未使用 hasOwn`);
    assert.doesNotMatch(read(file), /if \(code && teams\[code\]\) return/, `${file} 仍有裸属性访问`);
  }
});

test('比赛页与赛事列表页不再下载无关整包', () => {
  const src = read('pages.js');
  const section = (start, end) => {
    const from = src.indexOf(start);
    const to = src.indexOf(end);
    // 标记改名/缺失时 slice 会返回空串，doesNotMatch 就恒真了。
    assert.ok(from >= 0 && to > from, `缺少分区标记：${start} → ${end}`);
    return src.slice(from, to);
  };
  // 比赛行已带 tournamentId/tournamentName，不需要整份 events.json。
  assert.doesNotMatch(section('/* ---------- 比赛详情页', '/* ---------- 战队列表页'), /loadEvents\(\)/);
  // 赛事卡片字段 events.json 全都有，不需要 339KB 的 schedule.json。
  assert.doesNotMatch(section('/* ---------- 赛事列表页', '/* ---------- 赛事详情页'), /loadSchedule\(\)/);
});