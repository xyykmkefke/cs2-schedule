import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8');
const appJs = read('app.js');
const css = read('app.css');
const index = read('index.html');
const readJson = (name) => JSON.parse(read(name));

/* ---------- 静态守卫：入口、开关位置与样式开关 ---------- */

test('剧透偏好先于样式生效：html 默认 shown，head 内联脚本在样式表前读取 cs2.spoilers', () => {
  assert.match(index, /<html[^>]*data-spoilers="shown"/);
  const scriptAt = index.indexOf("localStorage.getItem('cs2.spoilers')");
  assert.ok(scriptAt > 0, '缺少读取 cs2.spoilers 的头部脚本');
  const styleAt = index.indexOf('rel="stylesheet"');
  assert.ok(styleAt > scriptAt, '头部脚本必须位于样式表之前，避免首屏闪出比分');
  assert.ok(scriptAt < index.indexOf('src="app.js'), '头部脚本必须先于延迟脚本');
  assert.match(appJs, /const SPOILER_KEY = 'cs2\.spoilers';/);
  assert.match(appJs, /document\.documentElement\.dataset\.spoilers = state\.spoilers;/);
});

test('#spoiler-toggle 在 .meta 内（不在 site-nav），动作文案随状态切换/aria-pressed/常驻提示条齐全', () => {
  const meta = index.slice(index.indexOf('<div class="meta">'), index.indexOf('</div>', index.indexOf('<div class="meta">')));
  assert.match(meta, /id="refresh"/);
  assert.match(meta, /id="spoiler-toggle"[^>]*aria-pressed="false"[^>]*>隐藏剧透<\/button>/);
  assert.match(meta, /id="spoiler-chip"[^>]*hidden[^>]*>剧透已隐藏<\/span>/);
  const nav = index.slice(index.indexOf('class="site-nav"'), index.indexOf('</nav>'));
  assert.ok(!nav.includes('spoiler'), '剧透开关不应放进 site-nav');
  // 行为：按钮文案给出「下一步动作」，状态则由 aria-pressed + chip 表达（状态 vs 动作不再含糊）。
  assert.match(appJs, /function setSpoilers\(/);
  assert.match(appJs, /toggle\.setAttribute\('aria-pressed', String\(hidden\)\)/);
  assert.match(appJs, /toggle\.textContent = hidden \? '显示比分' : '隐藏剧透'/);
  assert.match(appJs, /chip\.hidden = !hidden/);
  // 44px 触屏目标 + 焦点环沿用既有基线，仅使用现有 token。
  assert.match(css, /#refresh, #spoiler-toggle \{[^}]*min-height:\s*44px/);
  assert.match(css, /\.spoiler-chip \{[^}]*color:\s*var\(--text\)/);
  assert.doesNotMatch(css, /\.spoiler-chip \{[^}]*#[0-9a-f]{3,6}/i, '提示条不得引入硬编码颜色');
});

test('CSS 以 html[data-spoilers=hidden] 单一开关中和全部结果强调', () => {
  const block = css.slice(css.indexOf("html[data-spoilers='hidden']"));
  for (const selector of [
    '.mr-s.win', '.mr-side.is-win .mr-name', '.map-chip.win1', '.map-row-score.win1',
    '.recent-item.win .recent-result', '.bracket-side.win', '.status-chip.advance',
    '.award-place', '.award-prize', '.score-num', '.ml-score', '.recent-score', '.map-half-val', '.mr-comment',
  ]) {
    assert.ok(block.includes(selector), `CSS 剧透开关缺少 ${selector}`);
  }
});

/* ---------- 行为测试：vm 中加载 app.js + 最小 DOM 桩 ---------- */

class El {
  constructor(id = '') {
    this.id = id;
    this.hidden = false;
    this.textContent = '';
    this._html = '';
    this.dataset = {};
    this.attrs = {};
    this.listeners = {};
    this.className = '';
    this.value = '';
    this.options = [];
    this.classList = { toggle() {}, add() {}, remove() {}, contains() { return false; } };
  }

  set innerHTML(value) { this._html = String(value); }
  get innerHTML() { return this._html; }
  get offsetWidth() { return 0; }

  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
  setAttribute(name, value) { this.attrs[name] = String(value); }
  getAttribute(name) { return this.attrs[name] ?? null; }
  removeAttribute(name) { delete this.attrs[name]; }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  closest() { return null; }
  contains() { return false; }
  focus() {}
  appendChild() {}
  replaceWith() {}
  cloneNode() { return this; }
  scrollIntoView() {}
}

/** 载入真实 app.js；fetch 挂起，数据由测试注入 store，定时器不会挂住进程。 */
function boot(localStorageData) {
  const ids = new Map();
  const el = (id) => {
    if (!ids.has(id)) ids.set(id, new El(id));
    return ids.get(id);
  };
  const document = {
    documentElement: { dataset: {} },
    activeElement: null,
    hidden: false,
    visibilityState: 'visible',
    getElementById: (id) => el(id),
    querySelector: (selector) => el(`sel:${selector}`),
    querySelectorAll: () => [],
    addEventListener() {},
    createElement: () => new El(),
  };
  const localStorage = {
    getItem: (key) => (Object.hasOwn(localStorageData, key) ? localStorageData[key] : null),
    setItem: (key, value) => { localStorageData[key] = String(value); },
    removeItem: (key) => { delete localStorageData[key]; },
  };
  const window = { scrollY: 0, addEventListener() {} };
  const location = { hash: '#/?range=all' };
  const ctx = vm.createContext({
    document,
    window,
    localStorage,
    location,
    navigator: {},
    fetch: () => new Promise(() => {}),
    URLSearchParams,
    console,
    setTimeout: () => 0,
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
    CSS: { escape: (value) => value },
  });
  vm.runInContext(appJs, ctx);
  return { ctx, el, document, localStorage };
}

const flush = async () => {
  for (let i = 0; i < 4; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

async function clickToggle(env) {
  vm.runInContext(`(() => {
    const node = document.getElementById('spoiler-toggle');
    node.listeners.click.forEach((fn) => fn({ target: node }));
  })()`, env.ctx);
  await flush();
}

const schedule = readJson('data/schedule.json');
const events = readJson('data/events.json');
const teams = readJson('data/teams.json');

function seed(env, data) {
  env.ctx.__seed = data || { schedule, events, teams };
  vm.runInContext(`(() => {
    store.schedule = __seed.schedule;
    store.events = __seed.events;
    store.teams = __seed.teams;
    store.fetchedAt.schedule = Date.now();
    store.fetchedAt.events = Date.now();
    store.fetchedAt.teams = Date.now();
  })()`, env.ctx);
}

test('剧透开关：默认显示比分，点击隐藏并写入 cs2.spoilers，重载后仍是隐藏', async () => {
  const storage = {};
  const first = boot(storage);
  assert.equal(vm.runInContext('state.spoilers', first.ctx), 'shown');
  assert.equal(first.document.documentElement.dataset.spoilers, 'shown');
  assert.equal(first.el('spoiler-toggle').getAttribute('aria-pressed'), 'false');
  assert.equal(first.el('spoiler-toggle').textContent, '隐藏剧透', '显示态下按钮给出「隐藏剧透」动作');
  assert.equal(first.el('spoiler-chip').hidden, true);

  await clickToggle(first);
  assert.equal(vm.runInContext('state.spoilers', first.ctx), 'hidden');
  assert.equal(storage['cs2.spoilers'], 'hidden');
  assert.equal(first.document.documentElement.dataset.spoilers, 'hidden');
  assert.equal(first.el('spoiler-toggle').getAttribute('aria-pressed'), 'true');
  assert.equal(first.el('spoiler-toggle').textContent, '显示比分', '隐藏态下按钮给出「显示比分」动作');
  assert.equal(first.el('spoiler-chip').hidden, false);
  assert.equal(first.el('toast').textContent, '剧透已隐藏');

  // 模拟刷新：同一 localStorage 重新启动，结果渲染前就处于 hidden。
  const second = boot(storage);
  assert.equal(vm.runInContext('state.spoilers', second.ctx), 'hidden');
  assert.equal(second.document.documentElement.dataset.spoilers, 'hidden');
  assert.equal(second.el('spoiler-toggle').getAttribute('aria-pressed'), 'true');
  assert.equal(second.el('spoiler-toggle').textContent, '显示比分');
  assert.equal(second.el('spoiler-chip').hidden, false);

  await clickToggle(second);
  assert.equal(storage['cs2.spoilers'], 'shown');
  assert.equal(second.document.documentElement.dataset.spoilers, 'shown');
  assert.equal(second.el('spoiler-toggle').getAttribute('aria-pressed'), 'false');
  assert.equal(second.el('spoiler-toggle').textContent, '隐藏剧透');
  assert.equal(second.el('spoiler-chip').hidden, true);
  assert.equal(second.el('toast').textContent, '剧透已显示');
});

test('隐藏剧透：赛程列表 / 最近一场不输出比分、胜方类与备注', async () => {
  const env = boot({ 'cs2.spoilers': 'hidden' });
  seed(env);
  vm.runInContext("state.range = 'all'; renderSchedule()", env.ctx);
  const list = env.el('match-list').innerHTML;
  const next = env.el('next').innerHTML;

  assert.match(list, /class="mr-s"[^>]*>–<\/span>/, '已结束行应显示中性占位');
  assert.doesNotMatch(list, /mr-s win|is-win|is-lose|map-chip[^"]*win[12]|map-chip[^"]*has-link/);
  assert.doesNotMatch(list, /class="mr-s"[^>]*>\d/, '比分数字不得进入 DOM');
  assert.doesNotMatch(list, /forfeit|withdraw|score \d/i, '备注可能写出比分，隐藏模式下不渲染');
  assert.doesNotMatch(next, /mr-s|score|胜|负/);
  assert.ok(!/class="recent/.test(list));

  // 对照：显示模式下确实带比分与胜方类，证明断言不是空跑。
  vm.runInContext("state.spoilers = 'shown'; renderSchedule();", env.ctx);
  const shown = env.el('match-list').innerHTML;
  assert.match(shown, /mr-s win/);
});

test('隐藏剧透：积分榜 / 淘汰赛 / 奖项 / 赛事数据 / 近期战绩全部脱敏', () => {
  const env = boot({ 'cs2.spoilers': 'hidden' });
  seed(env);
  const run = (code) => vm.runInContext(code, env.ctx);

  const stages = Object.values(events.tournaments).flatMap((event) => event.stages ?? []);
  const standingsStage = stages.find((stage) => stage.standings?.rows?.length);
  assert.ok(standingsStage, '测试数据缺少积分榜阶段');
  env.ctx.__stage = standingsStage;
  const table = run('renderStandingsTable(__stage)');
  assert.doesNotMatch(table, /class="rank">\d|class="record">\d|class="maptally">\d/);
  assert.doesNotMatch(table, /status-chip (advance|out)|>晋级<|>淘汰</);
  assert.match(table, /class="rank">–</);

  const bracketStage = stages.find((stage) => stage.bracket);
  assert.ok(bracketStage, '测试数据缺少淘汰赛阶段');
  env.ctx.__stage = bracketStage;
  const bracket = run('renderBracket(__stage)');
  assert.doesNotMatch(bracket, /bracket-side win|bracket-score">\d/);

  const event = Object.values(events.tournaments).find((item) => (item.placements ?? []).length);
  assert.ok(event, '测试数据缺少奖金归属');
  env.ctx.__event = event;
  const placements = run('renderPlacements(__event)');
  assert.doesNotMatch(placements, /award-place">(?!–)|award-prize">(?!–)|award-stage">(?!–)/);
  assert.doesNotMatch(placements, /\$\d/);

  const data = run('renderEventData(__event)');
  assert.doesNotMatch(data, /class="record">\d|class="maptally">\d/);
  assert.doesNotMatch(data, /award-place">(?!–)|award-prize">(?!–)/);

  const finished = schedule.matches.find((match) => match.status === 'finished' && match.maps?.length);
  assert.ok(finished, '测试数据缺少已结束且有地图明细的比赛');
  env.ctx.__match = finished;
  const line = run('matchLine(__match)');
  assert.doesNotMatch(line, /ml-score">\d/);
  assert.match(line, /class="ml-score">– : –</);
  assert.doesNotMatch(line, /ml-maps">[^<]*\d+:\d+/);

  const code = finished.team1.code;
  env.ctx.__code = code;
  assert.equal(run('recordText(__code)'), '战绩已隐藏');
  const recent = run('recentFor(__code, 5)');
  assert.ok(recent.length > 0, '测试队伍应有近期比赛');
  for (const item of recent) {
    const parts = vm.runInContext(`recentResultParts(${JSON.stringify(item)})`, env.ctx);
    assert.deepEqual({ ...parts }, { cls: '', score: '–:–', result: '–' });
  }
});

test('隐藏剧透：比赛详情与战队档案渲染不含比分/战绩/名次/奖项', async () => {
  // 不依赖实时数据里恰好存在「带备注的已结束比赛」（data/ 由定时任务刷新、勿手改）；
  // 取一场真实「已结束且有地图明细」的比赛，合成一条会泄露比分的备注来测隐藏逻辑。
  const base = schedule.matches.find((item) => item.status === 'finished' && item.maps?.length);
  assert.ok(base, '测试数据缺少已结束且有地图明细的比赛');
  const match = { ...base, comment: '赛后备注：2:1 取胜，MVP 见分晓' };
  const sched = { ...schedule, matches: schedule.matches.map((item) => (item.id === base.id ? match : item)) };
  const env = boot({ 'cs2.spoilers': 'hidden' });
  seed(env, { schedule: sched, events, teams });
  env.ctx.__id = match.id;
  await vm.runInContext('renderMatchView(__id)', env.ctx);
  const hero = env.el('match-hero').innerHTML;
  const body = env.el('match-body').innerHTML;
  assert.doesNotMatch(hero, /class="score-num">\d/);
  assert.match(hero, /class="score-num">–</);
  assert.doesNotMatch(hero, /class="score-team-meta">\d+ 胜/);
  assert.match(hero, /战绩已隐藏/);
  assert.ok(!hero.includes(match.comment), '备注可能泄露比分');
  assert.doesNotMatch(body, /map-row-score win|map-row-score[^"]*">\d/);
  assert.doesNotMatch(body, /胜 \d+ 负|\d+ 胜 \d+ 负/);
  assert.doesNotMatch(body, /recent-item (win|loss)|recent-score">\d/);
  assert.doesNotMatch(body, /class="recent-result">[胜负]/);

  const team = (events.tournaments?.['pgl-major-singapore-2026']?.placements ?? [])[0]
    ?? Object.values(events.tournaments).flatMap((item) => item.placements ?? [])[0];
  assert.ok(team?.code, '测试数据缺少有奖项归属的队伍');
  env.ctx.__team = team.code;
  await vm.runInContext('renderTeamView(__team)', env.ctx);
  const teamHero = env.el('team-hero').innerHTML;
  const teamBody = env.el('team-body').innerHTML;
  assert.doesNotMatch(teamHero, /近期战绩.*\d+ 胜 \d+ 负/);
  assert.doesNotMatch(teamBody, /recent-item (win|loss)|recent-score">\d/);
  assert.doesNotMatch(teamBody, /<strong>#\d+<\/strong>|>晋级<|>淘汰</);
  assert.doesNotMatch(teamBody, /award-place">(?!–)|award-prize">(?!–)/);
  assert.doesNotMatch(teamBody, /\$\d/);
});
