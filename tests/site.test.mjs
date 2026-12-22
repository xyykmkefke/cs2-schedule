import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8');
const exists = (name) => fs.existsSync(path.join(root, name));
const sw = read('sw.js');
const css = read('app.css');
const appJs = read('app.js');
const index = read('index.html');
const cache = /const CACHE = '([^']+)';/.exec(sw)[1];
const cacheParts = /-v(\d+\.\d+\.\d+)-(\d+)$/.exec(cache);
const suffix = `?v=${cacheParts[1]}-${cacheParts[2]}`;

/* ---------- 单页外壳与版本对账 ---------- */

test('单页化已落地：五个旧页面与 pages.js 不复存在', () => {
  for (const name of ['events.html', 'event.html', 'match.html', 'teams.html', 'team.html', 'pages.js']) {
    assert.ok(!exists(name), `${name} 仍存在，应已删除`);
  }
  // 旧 ?id= 深链全面退役：任何源码与外壳都不得再生成或解析这种形态。
  for (const source of [index, appJs, sw]) {
    assert.doesNotMatch(source, /[a-z]+\.html\?id=/, '仍残留 ?id= 旧链接');
  }
});

test('index.html 资源引用的 ?v= 与 sw.js CACHE 一致', () => {
  assert.ok(cacheParts, `CACHE 名不合法：${cache}`);
  const refs = [...index.matchAll(/(?:href|src)="(app\.css|app\.js)(\?v=[^"]*)?"/g)];
  assert.ok(refs.length > 0, 'index.html 没有本地资源引用');
  for (const [, file, version] of refs) {
    assert.equal(version, suffix, `index.html 的 ${file} 版本不一致或缺失`);
  }
});

test('index.html 必需资源齐全（样式 / 脚本 / manifest / 触达图标）', () => {
  assert.ok(index.includes(`href="app.css${suffix}"`), '缺少 app.css 或版本不对');
  assert.ok(index.includes(`src="app.js${suffix}"`), '缺少 app.js 或版本不对');
  assert.match(index, /<link rel="manifest" href="manifest\.webmanifest"/);
  assert.match(index, /rel="apple-touch-icon" href="icon-180\.png"/);
});

test('[hidden] 有全局兜底，display 规则不能覆盖', () => {
  assert.match(css, /\[hidden\]\s*\{\s*display:\s*none\s*!important;\s*\}/);
});

test('单页只有一个静态 h1，且品牌不是 h1', () => {
  const count = (index.match(/<h1[\s>]/g) ?? []).length;
  assert.equal(count, 1, `index.html 应只有 1 个 h1，实际 ${count}`);
  assert.match(index, /<p class="brand-title">/);
});

test('主题底色在 HTML、manifest 与 CSS 中一致', () => {
  assert.match(index, /<meta name="theme-color" content="#0c0d10"/, 'theme-color 不一致');
  const manifest = JSON.parse(read('manifest.webmanifest'));
  assert.equal(manifest.background_color, '#0c0d10');
  assert.equal(manifest.theme_color, '#0c0d10');
  // 只比 manifest/状态栏挡不住 app.css 底色漂移，standalone 下会出现色带。
  assert.match(css, /--bg:\s*#0c0d10/);
});

/* ---------- 导播切镜与视图语义 ---------- */

test('导播切镜：四个镜头按钮用 aria-current，赛程视图含状态页签', () => {
  // 镜头按钮是 button（单页内切换视图），不再是跨页 <a>。
  const nav = index.slice(index.indexOf('class="site-nav"'), index.indexOf('</nav>'));
  const buttons = [...nav.matchAll(/data-route="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(buttons, ['#/', '#/events', '#/teams', '#/fav']);
  assert.match(nav, /aria-current="true"/, '默认镜头未标 aria-current');
  assert.ok(!nav.includes('events.html') && !nav.includes('teams.html'), '导航仍指向旧页面');
});

test('状态页签有 tablist/tab 角色，指向 match-list 面板', () => {
  assert.match(index, /class="status-tabs" role="tablist"/);
  assert.equal((index.match(/role="tab"/g) ?? []).length, 4);
  assert.equal((index.match(/aria-controls="match-list"/g) ?? []).length, 4);
  assert.match(index, /id="match-list"[^>]*role="tabpanel"/);
});

test('六个视图容器齐全，战队筛选结果有 role=status 反馈', () => {
  for (const view of ['schedule', 'events', 'event', 'teams', 'team', 'match']) {
    assert.match(index, new RegExp(`id="view-${view}"[^>]*hidden`), `缺少视图容器 view-${view}`);
  }
  assert.match(index, /id="team-filter-status"[^>]*role="status"/);
  assert.match(appJs, /team-filter-status/);
});

test('旧卡片样式已删除，已结束 Logo 不再套灰度滤镜', () => {
  assert.doesNotMatch(css, /\.match-card\s*\{/);
  assert.doesNotMatch(css, /is-finished[^{}]*\{[^}]*filter:\s*grayscale/);
  assert.doesNotMatch(css, /\.map-halves\s*\{/);
});

/* ---------- 新视觉语言与可访问性 ---------- */

test('现代克制视觉：单一琥珀强调、中性分级色、圆角层次与动效 token', () => {
  for (const token of ['--tier-s', '--tier-a', '--tier-b', '--win']) {
    assert.match(css, new RegExp(`${token}:\\s*#`), `缺少 ${token}`);
  }
  // 色彩收敛：分级色与胜方不再使用绿 / 蓝 / 紫（原 --tier-a / --tier-b / --win 旧值已退役）。
  assert.doesNotMatch(css, /#3ddc84|#9b7bd9|#4a9ee8|#8aefb8/i, '仍残留多色分级色或荧光绿');
  // 现代层次：允许 10px 圆角 + 极浅阴影（旧宪章零圆角/无阴影已按 2026-12-21 规范放宽）。
  assert.match(css, /--radius-l:\s*10px/, '缺少 10px 圆角 token');
  assert.match(css, /border-radius:\s*var\(--radius-l\)/, '面板/行未使用 10px 圆角');
  assert.match(css, /--ease:\s*cubic-bezier\(\s*\.?0?\.2\s*,\s*0\s*,\s*0\s*,\s*1\s*\)/, '缺少 --ease token');
  assert.match(css, /--dur-1:\s*140ms/);
  assert.match(css, /--dur-2:\s*220ms/);
  // 旧死 token 不许复活，硬编码紫色系也不许（P3-8）。
  assert.doesNotMatch(css, /--info:|--warn:/);
  assert.doesNotMatch(css, /#a78bfa|#f5a623/);
});

test('焦点可见 + 减少动态效果 + 条带动效', () => {
  assert.match(css, /:focus-visible[^{]*\{[^}]*outline:\s*2px solid/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*animation-duration:\s*0\.01ms/);
  assert.match(css, /@keyframes band-in/);
});

test('触屏输入放大与移动端 44px 触控', () => {
  assert.match(css, /@media \(pointer: coarse\)/);
  const mobile = css.slice(css.lastIndexOf('@media (max-width: 640px)'));
  assert.match(mobile, /min-height:\s*44px/);
});

test('打包的 Barlow Condensed 拉丁子集真实存在并被引用', () => {
  for (const file of [
    'fonts/barlow-condensed-latin-400-normal.woff2',
    'fonts/barlow-condensed-latin-700-normal.woff2',
  ]) {
    const target = path.join(root, file);
    assert.ok(fs.existsSync(target), `字体缺失：${file}`);
    // woff2 魔数：wOF2
    const head = fs.readFileSync(target).subarray(0, 4).toString('ascii');
    assert.equal(head, 'wOF2', `${file} 不是合法 woff2`);
  }
  assert.match(css, /@font-face[\s\S]*'Barlow Condensed'/);
  assert.match(sw, /fonts\/barlow-condensed-latin-700-normal\.woff2/, '显示字体未进预缓存');
});

/* ---------- 行为守卫 ---------- */

test('外链协议白名单：pageUrl 直写 href 必须经 safeLink（P3-3）', () => {
  assert.match(appJs, /function safeLink\(url\)/);
  assert.match(appJs, /\^https\?:/);
  // 渲染层使用 safeLink 的结果，而不是直接把数据字段插进 href。
  assert.match(appJs, /const liquipedia = safeLink\(match\.pageUrl\)/);
});

test('数据缓存带 TTL，不再永久有效（P3-9）', () => {
  assert.match(appJs, /const DATA_TTL\s*=/);
  assert.match(appJs, /Date\.now\(\) - store\.fetchedAt\[kind\] < DATA_TTL/);
  assert.match(appJs, /function invalidate\(kind\)/);
});

test('收藏切换不整页重绘，键盘焦点不丢（P3-6）', () => {
  const handler = appJs.slice(appJs.indexOf("event.target.closest('.fav-btn')"), appJs.indexOf('/** 收藏切换的就地 DOM 更新'));
  assert.match(handler, /updateFavDom\(code\)/);
  // 只有关注镜头才允许重排；普通镜头不得调用全量 renderSchedule。
  assert.doesNotMatch(handler.split('if (state.favOnly)')[0], /renderSchedule\(\)/);
  assert.match(appJs, /function updateFavDom\(code\)/);
});

test('数据请求保留条件请求（no-cache），不再用 no-store 绕缓存', () => {
  assert.doesNotMatch(appJs, /cache:\s*'no-store'/);
  assert.match(appJs, /cache:\s*'no-cache'/);
});

test('轮询在后台标签页暂停，内容未变不重绘', () => {
  assert.match(appJs, /if \(!document\.hidden\) load\(false\);/);
  assert.match(appJs, /data\.generatedAt === previousGeneratedAt/);
  assert.match(appJs, /if \(!bustCache && previousGeneratedAt/);
});

test('轮询拿到新数据时失效 events/teams 缓存', () => {
  const guard = appJs.indexOf('data.generatedAt === previousGeneratedAt');
  assert.ok(guard > 0, '缺少 generatedAt 判定');
  const after = appJs.slice(guard);
  assert.match(after, /invalidate\('events'\)/, '新数据后未失效 events');
  assert.match(after, /invalidate\('teams'\)/, '新数据后未失效 teams');
});

test('findTeam 用 Object.hasOwn 挡住原型键', () => {
  assert.match(appJs, /Object\.hasOwn\(teams, code\)/);
  assert.doesNotMatch(appJs, /if \(code && teams\[code\]\) return/);
});

test('按需懒取：比赛档案不下载整份 events，赛事卡片不下载整份 schedule', () => {
  const matchSection = appJs.slice(appJs.indexOf('async function renderMatchView'), appJs.indexOf('/* ---------- 路由'));
  assert.ok(matchSection.length > 0, '缺少比赛档案分区');
  assert.match(matchSection, /ensureSchedule\(\)/);
  assert.doesNotMatch(matchSection, /ensureEvents\(\)/);
  const eventsSection = appJs.slice(appJs.indexOf('async function renderEventsView'), appJs.indexOf('function renderEventHero'));
  assert.ok(eventsSection.length > 0, '缺少赛事列表分区');
  assert.doesNotMatch(eventsSection, /ensureSchedule\(\)/);
});

test('hash 路由覆盖六个视图，未知路由回退赛程', () => {
  assert.match(appJs, /const VIEWS = \['schedule', 'fav', 'events', 'event', 'teams', 'team', 'match'\]/);
  assert.match(appJs, /window\.addEventListener\('hashchange'/);
  assert.match(appJs, /VIEWS\.includes\(parts\[0\] \?\? ''\) \? parts\[0\] : 'schedule'/);
});

test('SW 注册仍只在单页入口一处', () => {
  assert.match(appJs, /navigator\.serviceWorker\.register\('sw\.js'/);
});

/* ---------- PWA 图标 ---------- */

test('PWA 图标包含 PNG，尺寸与 manifest 一致', () => {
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
    assert.ok(exists(icon.src), `图标不存在：${icon.src}`);
    if (icon.type === 'image/png') {
      assert.equal(pngSize(icon.src), icon.sizes, `${icon.src} 实际尺寸与 manifest 不一致`);
    }
  }
  assert.equal(pngSize('icon-180.png'), '180x180');
});

test('日期头吸顶：sticky 复用 .day-header + 实底，R5 浮层已移除', () => {
  const rules = [...css.matchAll(/\.day-header\s*\{([^}]*)\}/g)].map((m) => m[1]);
  const sticky = rules.find((r) => /position:\s*sticky/.test(r));
  assert.ok(sticky, '.day-header 未设置 position: sticky');
  assert.match(sticky, /top:/, 'sticky 需要 top 偏移');
  assert.match(sticky, /background:/, 'sticky 日期头必须有实底，避免叠字');
  assert.doesNotMatch(index, /id="datebar"/, 'R5 浮层元素应已移除');
  assert.match(appJs, /--sticky-top/, 'app.js 未写入 --sticky-top');
});

/* ---------- R7：详情返回栈 / 滚顶 / 剧透文案 / 数据时效 ---------- */

test('进详情滚顶 + 返回还原：history.state.__idx 判方向，详情返回栏按来源取名', () => {
  // 方向判定不依赖 popstate（headless 下 location.hash 前进也可能触发），用条目 __idx 单调计数。
  assert.match(appJs, /function planRouteEntry\(/);
  assert.match(appJs, /function applyRouteScroll\(/);
  assert.match(appJs, /__idx/);
  assert.doesNotMatch(appJs, /window\.addEventListener\('popstate'/, '方向判定不应绑定 popstate');
  // 前进进详情滚到顶部，返回还原记录位。
  assert.match(appJs, /if \(plan\.scrollTop\) window\.scrollTo\(0,\s*0\)/);
  assert.match(appJs, /plan\.isBack/);
  assert.match(appJs, /scrollMemory/);
  // 详情返回栏：按来源视图给「返回赛程 / 返回赛事 / 返回战队」，渲染时读 history.state.__from。
  assert.match(appJs, /function backBarHtml\(/);
  assert.match(appJs, /返回赛程/);
  assert.match(appJs, /返回赛事/);
  assert.match(appJs, /返回战队/);
  assert.match(appJs, /class="detail-backbar"/);
  // 三个详情页都挂返回栏。
  for (const call of ["backBarHtml('event'", "backBarHtml('team'", "backBarHtml('match'"]) {
    assert.ok(appJs.includes(call), `详情页未挂返回栏：${call}`);
  }
  const barRule = css.slice(css.indexOf('.detail-backbar {'));
  assert.match(barRule, /position:\s*sticky/);
});

test('数据时效统一口径：页脚 / 空态 / 陈旧提示共用 dataUpdatedInfo，横幅不占首屏流内高度', () => {
  assert.match(appJs, /function dataUpdatedInfo\(/);
  assert.match(appJs, /function ageText\(/);
  assert.match(appJs, /function renderStaleBanner\(/);
  assert.match(appJs, /STALE_HOURS\s*=\s*6/);
  // 页脚与空态都走同一函数，不再出现「已超过 6 小时」这类独立口径。
  assert.doesNotMatch(appJs, /已超过 6 小时/);
  assert.match(appJs, /最后更新：\$\{info\.clock\}（约 \$\{ageText\(info\)\}）/);
  // 陈旧提示用固定定位，避免把 390 首屏内容顶出屏；且不拦截交互。
  const staleRule = css.slice(css.indexOf('.stale-banner {'));
  assert.match(staleRule.slice(0, 700), /position:\s*fixed/);
  assert.match(staleRule.slice(0, 700), /pointer-events:\s*none/);
  assert.ok(index.includes('id="stale-banner"'), '缺少陈旧提示容器');
});

test('最近一场标注相对时间（如「8 天前」）', () => {
  assert.match(appJs, /function relativePastLabel\(/);
  assert.match(appJs, /天前/);
  assert.match(appJs, /relPast/);
});
