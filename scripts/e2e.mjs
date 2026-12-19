#!/usr/bin/env node
/**
 * 浏览器端到端验收集（backlog P2-3）——无头 Chromium 内核 + CDP，零运行时依赖。
 *
 * 覆盖四类交互：筛选 / 排序、状态页签切换、面板（抽屉）开关与焦点还原、收藏写入。
 * 数据全部来自仓库内已提交的 data/*.json，由 scripts/serve.mjs 同源提供，不访问外网。
 *
 * 用法：node scripts/e2e.mjs
 * 环境变量：
 *   E2E_BROWSER / CHROME_BIN / EDGE_BIN   指定浏览器可执行文件
 *   E2E_HTTP_PORTS   静态服务候选端口（默认 8760,8761,8762）
 *   E2E_CDP_PORTS    调试端口候选（默认 9371,9372,9373）
 * 退出码：0 = 全部断言通过；1 = 有断言失败或环境不可用（CI 门禁不会绿）。
 *
 * 浏览器 profile 落在 BOX_AGENT_SCRATCH_DIR（存在时）或仓库内临时目录，脚本不删除任何文件。
 */
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createServer } from './serve.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const readJson = (name) => JSON.parse(fs.readFileSync(path.join(ROOT, name), 'utf8'));

/* ---------- 端口与浏览器 ---------- */

const envList = (name, fallback) => (process.env[name]
  ? process.env[name].split(',').map((item) => Number(item.trim())).filter((item) => Number.isInteger(item) && item > 0)
  : fallback);

const HTTP_PORTS = envList('E2E_HTTP_PORTS', [8760, 8761, 8762]);
const CDP_PORTS = envList('E2E_CDP_PORTS', [9371, 9372, 9373]);

async function listenOn(server, ports) {
  for (const port of ports) {
    try {
      await new Promise((resolve, reject) => {
        const onError = (error) => { server.removeListener('listening', onListening); reject(error); };
        const onListening = () => { server.removeListener('error', onError); resolve(); };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(port, '127.0.0.1');
      });
      return port;
    } catch (error) {
      if (error.code !== 'EADDRINUSE') throw error;
    }
  }
  throw new Error(`静态服务端口全部被占用：${ports.join(', ')}`);
}

function isPortFree(port) {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once('error', () => resolve(false));
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)));
  });
}

async function pickFreePort(ports) {
  for (const port of ports) {
    if (await isPortFree(port)) return port;
  }
  throw new Error(`调试端口全部被占用：${ports.join(', ')}`);
}

function findBrowser() {
  const candidates = [
    process.env.E2E_BROWSER,
    process.env.CHROME_BIN,
    process.env.EDGE_BIN,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/microsoft-edge',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  ].filter(Boolean);
  const hit = candidates.find((item) => fs.existsSync(item));
  if (!hit) throw new Error(`找不到可用的 Chromium 内核浏览器（已试 ${candidates.length} 个路径），可用 E2E_BROWSER 指定`);
  return hit;
}

function profileDir() {
  const scratch = process.env.BOX_AGENT_SCRATCH_DIR;
  const base = scratch && fs.existsSync(scratch) ? scratch : ROOT;
  const dir = path.join(base, `cs2-e2e-profile-${process.pid}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/* ---------- 最小 CDP 客户端 ---------- */

const CDP_TIMEOUT_MS = 15000;

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 0;
    this.pending = new Map();
    this.handlers = new Set();
    // 连接断开时把在途请求全部 reject：否则浏览器崩溃后 await 永远不 settle，
    // 整套 E2E 挂死到 CI 超时（2026-12-12 审查）。
    const failAll = (reason) => {
      for (const entry of this.pending.values()) entry.reject(new Error(reason));
      this.pending.clear();
    };
    ws.addEventListener('close', () => failAll('CDP 连接已关闭'));
    ws.addEventListener('error', () => failAll('CDP 连接出错'));
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id != null && this.pending.has(msg.id)) {
        const { resolve, reject, method } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`${method} 失败：${msg.error.message}`));
        else resolve(msg.result);
        return;
      }
      if (msg.method) for (const handler of this.handlers) handler(msg);
    });
  }

  send(method, params = {}, sessionId) {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      // 单条命令超时：浏览器无响应时快速失败，而不是挂死等 CI 超时。
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        reject(new Error(`${method} 超时（${CDP_TIMEOUT_MS}ms）`));
      }, CDP_TIMEOUT_MS);
      this.pending.set(id, {
        resolve: (value) => { clearTimeout(timer); resolve(value); },
        reject: (error) => { clearTimeout(timer); reject(error); },
        method,
      });
      try {
        this.ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  on(handler) { this.handlers.add(handler); }
  close() { try { this.ws.close(); } catch { /* 已关闭 */ } }
}

class Page {
  constructor(cdp, sessionId) {
    this.cdp = cdp;
    this.sessionId = sessionId;
  }

  send(method, params = {}) { return this.cdp.send(method, params, this.sessionId); }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      const detail = res.exceptionDetails;
      throw new Error(`页面脚本异常：${detail.exception?.description ?? detail.text}`);
    }
    return res.result.value;
  }

  async waitFor(expression, label, timeout = 8000) {
    const deadline = Date.now() + timeout;
    let last;
    while (Date.now() < deadline) {
      last = await this.eval(expression);
      if (last) return last;
      await sleep(60);
    }
    throw new Error(`等待超时（${timeout}ms）：${label}；最后一次取值 ${JSON.stringify(last)}`);
  }

  /** 真实鼠标点击：expression 返回一个元素。 */
  async clickExpr(expression) {
    const box = await this.eval(`(() => {
      const el = ${expression};
      if (!el) return null;
      el.scrollIntoView({ block: 'center', inline: 'center' });
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height };
    })()`);
    if (!box) throw new Error(`找不到可点击元素：${expression}`);
    if (box.w === 0 || box.h === 0) throw new Error(`元素不可见（${box.w}×${box.h}）：${expression}`);
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 });
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 });
  }

  click(selector, index = 0) {
    return this.clickExpr(`document.querySelectorAll(${JSON.stringify(selector)})[${index}]`);
  }

  /** 真实键盘事件；带 text 时等同于 Puppeteer 的 keyDown（Enter 需要 text 才会触发按钮激活）。 */
  async pressKey(key, code, vk, text) {
    const base = { key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk };
    await this.send('Input.dispatchKeyEvent', text
      ? { type: 'keyDown', ...base, text }
      : { type: 'rawKeyDown', ...base });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  }

  /** select / input 的取值变更（派发与真实操作一致的 change / input 事件）。 */
  setValue(id, value, eventType = 'change') {
    return this.eval(`(() => {
      const el = document.getElementById(${JSON.stringify(id)});
      if (el.value === ${JSON.stringify(value)}) return true;
      el.value = ${JSON.stringify(value)};
      el.dispatchEvent(new Event(${JSON.stringify(eventType)}, { bubbles: true }));
      return true;
    })()`);
  }

  /** 重载并等到新文档生效（用一次性 token 区分新旧文档）。 */
  async reload() {
    const token = `nav-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    await this.send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__e2eNav = ${JSON.stringify(token)};` });
    await this.send('Page.reload', { ignoreCache: false });
    await this.waitFor(`window.__e2eNav === ${JSON.stringify(token)}`, '页面重载', 15000);
  }
}

/* ---------- 期望值：全部由仓库数据推导，数据更新后断言自动跟随 ---------- */

const schedule = readJson('data/schedule.json');
const events = readJson('data/events.json');
// 与 app.js 一致：旧数据里的 live 归入 unknown。
const allMatches = (schedule.matches ?? []).map((match) => (match.status === 'live' ? { ...match, status: 'unknown' } : match));
const byId = new Map(allMatches.map((match) => [match.id, match]));
const TOTAL = allMatches.length;
const FINISHED_PAGE = 12;
const RANK = { upcoming: 0, unknown: 1, finished: 2 };
const TZ = 'Asia/Shanghai';
const keyFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const dayKey = (ms) => keyFmt.format(new Date(ms));
// 基准时间：页面与 Node 两侧共用。页面在渲染时算一次时间窗并冻结（app.js scheduleWindow），
// 而断言在之后才执行；跨本地零点时两侧会不一致导致假失败（2026-12-12 审查）。
// main() 里会把页面时钟也冻结到这个值，两侧从此严格一致。
const BASE_TS = Date.now();

const haystack = (match) => [match.team1.name, match.team2.name, match.tournamentName, match.stage].join(' ').toLowerCase();

function filterMatches({ query = '', tournament = '', team = '', favOnly = false, favs = new Set() } = {}) {
  return allMatches.filter((match) => {
    if (tournament && match.tournamentId !== tournament) return false;
    if (team && match.team1.code !== team && match.team2.code !== team) return false;
    if (favOnly && !favs.has(match.team1.code) && !favs.has(match.team2.code)) return false;
    if (query && !haystack(match).includes(query)) return false;
    return true;
  });
}

function expectedCounts(filtered) {
  const counts = { all: filtered.length, upcoming: 0, finished: 0, unknown: 0 };
  for (const match of filtered) counts[match.status] = (counts[match.status] ?? 0) + 1;
  return counts;
}

function sortMatches(list) {
  return [...list].sort((a, b) => {
    if (RANK[a.status] !== RANK[b.status]) return RANK[a.status] - RANK[b.status];
    if (a.status === 'finished') return (Date.parse(b.startUtc ?? 0) || 0) - (Date.parse(a.startUtc ?? 0) || 0);
    if (a.status === 'upcoming') return (Date.parse(a.startUtc ?? 0) || 0) - (Date.parse(b.startUtc ?? 0) || 0);
    return 0;
  });
}

function groupMatches(list) {
  const today = dayKey(BASE_TS);
  const groups = new Map();
  for (const match of list) {
    const key = match.startUtc ? dayKey(Date.parse(match.startUtc)) : 'tbd';
    if (!groups.has(key)) groups.set(key, { key, matches: [] });
    groups.get(key).matches.push(match);
  }
  const ordered = [...groups.values()];
  ordered.sort((a, b) => {
    if (a.key === 'tbd') return 1;
    if (b.key === 'tbd') return -1;
    const aFuture = a.key >= today;
    const bFuture = b.key >= today;
    if (aFuture !== bFuture) return aFuture ? -1 : 1;
    return aFuture ? a.key.localeCompare(b.key) : b.key.localeCompare(a.key);
  });
  for (const group of ordered) {
    group.matches.sort((a, b) => {
      if (RANK[a.status] !== RANK[b.status]) return RANK[a.status] - RANK[b.status];
      return (a.startUtc ? Date.parse(a.startUtc) : Infinity) - (b.startUtc ? Date.parse(b.startUtc) : Infinity);
    });
  }
  return ordered;
}

/** 与 renderSchedule 同构：返回可见行的 id 顺序、日期组数、分隔条与分页结果。 */
function expectedView(filtered, status = 'all', finishedLimit = FINISHED_PAGE) {
  const scoped = status === 'all' ? filtered : filtered.filter((match) => match.status === status);
  const finished = sortMatches(scoped.filter((match) => match.status === 'finished'));
  const active = sortMatches(scoped.filter((match) => match.status !== 'finished'));
  const paged = status === 'all' || status === 'finished';
  const shownFinished = finished.slice(0, paged ? finishedLimit : finished.length);
  const activeGroups = groupMatches(active);
  const finishedGroups = groupMatches(shownFinished);
  return {
    ids: [...activeGroups, ...finishedGroups].flatMap((group) => group.matches.map((match) => match.id)),
    groups: activeGroups.length + finishedGroups.length,
    divider: activeGroups.length > 0 && finishedGroups.length > 0 ? 1 : 0,
    finishedTotal: finished.length,
    shownFinished: shownFinished.length,
  };
}

/** 默认时间窗（3 天：昨天到未来 3 天）；用于首屏断言。 */
function windowFiltered(range) {
  if (range === 'all') return allMatches;
  const preset = range === 7 ? { past: 1, future: 7 } : { past: 1, future: 3 };
  const now = BASE_TS;
  const start = dayKey(now - preset.past * 86400000);
  const end = dayKey(now + preset.future * 86400000);
  return allMatches.filter((match) => {
    if (!match.startUtc) return true;
    const key = dayKey(Date.parse(match.startUtc));
    return key >= start && key <= end;
  });
}

/** 出现场次最多的队伍与赛事：保证筛选断言一定有内容可验。 */
function pickTeam() {
  const freq = new Map();
  for (const match of allMatches) {
    for (const team of [match.team1, match.team2]) {
      if (!team.code) continue;
      const entry = freq.get(team.code) ?? { code: team.code, name: team.name, count: 0 };
      entry.count += 1;
      freq.set(team.code, entry);
    }
  }
  return [...freq.values()].sort((a, b) => b.count - a.count || a.code.localeCompare(b.code))[0];
}

function pickTournament() {
  const freq = new Map();
  for (const match of allMatches) freq.set(match.tournamentId, (freq.get(match.tournamentId) ?? 0) + 1);
  const hit = [...freq.entries()]
    .filter(([id]) => events.tournaments?.[id])
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
  if (!hit) throw new Error('data/events.json 里没有与赛程重合的赛事，无法验证赛事面板');
  return { id: hit[0], count: hit[1], name: events.tournaments[hit[0]].name };
}

const TOP_TEAM = pickTeam();
const TOP_TOURNAMENT = pickTournament();
const BASELINE_COUNTS = expectedCounts(allMatches);
const FINISHED_TOTAL = BASELINE_COUNTS.finished;

/* ---------- 页面内的读取辅助（每次导航后重新注入） ---------- */

const PAGE_HELPERS = `(() => {
  const q = (selector) => [...document.querySelectorAll(selector)];
  window.__e2e = {
    rows: () => q('#match-list .match-row'),
    ids: () => q('#match-list .match-row .mr-detail')
      .map((a) => decodeURIComponent(a.getAttribute('href').slice('#/match/'.length))),
    counts: () => Object.fromEntries(q('.status-tab')
      .map((tab) => [tab.dataset.status, Number(tab.querySelector('.tab-count').textContent)])),
    selectedStatus: () => {
      const tab = document.querySelector('.status-tab[aria-selected="true"]');
      return tab ? tab.dataset.status : null;
    },
    favs: () => {
      try { return JSON.parse(localStorage.getItem('cs2.favTeams') ?? '[]'); } catch { return null; }
    },
    layout: () => {
      const list = document.getElementById('match-list');
      let afterDivider = false;
      let finishedBefore = 0;
      let activeAfter = 0;
      let groups = 0;
      let divider = 0;
      for (const el of list.children) {
        if (el.classList.contains('list-divider')) { afterDivider = true; divider += 1; continue; }
        if (!el.classList.contains('day-group')) continue;
        groups += 1;
        for (const row of el.querySelectorAll('.match-row')) {
          const finished = row.classList.contains('is-finished');
          if (!afterDivider && finished) finishedBefore += 1;
          if (afterDivider && !finished) activeAfter += 1;
        }
      }
      return { groups, divider, finishedBefore, activeAfter };
    },
  };
  return true;
})()`;

/* ---------- 断言与用例登记 ---------- */

const results = [];

function assertEqual(actual, expected, what) {
  if (actual !== expected) {
    throw new Error(`${what}：期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
  }
}

function firstDiff(a, b) {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i += 1) if (a[i] !== b[i]) return i;
  return a.length === b.length ? -1 : n;
}

function assertOrder(actual, expected, what) {
  const at = firstDiff(actual, expected);
  if (at < 0) return;
  throw new Error(`${what}：第 ${at + 1} 行期望 ${JSON.stringify(expected[at])}，实际 ${JSON.stringify(actual[at])}`
    + `（行数期望 ${expected.length}，实际 ${actual.length}）`);
}

function assertCounts(actual, expected, what) {
  for (const key of ['all', 'upcoming', 'finished', 'unknown']) {
    if ((actual?.[key] ?? null) !== expected[key]) {
      throw new Error(`${what}：页签计数 ${key} 期望 ${expected[key]}，实际 ${actual?.[key]}`);
    }
  }
}

async function check(group, name, fn, ctx) {
  const started = Date.now();
  try {
    const detail = await fn();
    results.push({ group, name, ok: true });
    console.log(`  ✔ [${group}] ${name}${detail ? ` —— ${detail}` : ''}`);
  } catch (error) {
    results.push({ group, name, ok: false, detail: error.message });
    console.log(`  ✘ [${group}] ${name}\n      失败原因：${error.message}`);
    const shot = await ctx.screenshot(`${group}-${results.length}`);
    if (shot) console.log(`      现场截图：${shot}`);
  }
  void started;
}

/* ---------- 场景实现 ---------- */

function createRunner(page) {
  const ctx = {
    async screenshot(name) {
      try {
        const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
        const file = path.join(ctx.shotDir, `${name}.png`);
        fs.writeFileSync(file, Buffer.from(data, 'base64'));
        return file;
      } catch {
        return null;
      }
    },
    shotDir: '',

    async ready(label = '首屏') {
      // 就绪判据只取「数据加载已完成」（占位文案不再是「正在读取」），不再要求行数 > 0：
      // 默认 3 天时间窗在赛事空档期本就可能是 0 场，用「行数 > 0」当就绪信号会把它误判成
      // 「首屏没渲染」而卡满超时（CI「首屏渲染 15s 超时」的根因；数据全为已结束赛事时必现）。
      // 真正的加载失败仍由下方 #error 检查兜住；页面脚本完全不执行时占位文案不会变，仍会超时。
      await page.waitFor(
        `!document.getElementById('updated').textContent.includes('正在读取')`,
        `${label}渲染完成`,
        20000,
      );
      const error = await page.eval(`(() => { const box = document.getElementById('error'); return box.hidden ? '' : box.textContent; })()`);
      if (error) throw new Error(`页面报错：${error}`);
      await page.eval(PAGE_HELPERS);
    },

    /** 回到「全部范围 + 全部状态 + 无筛选」的已知起点。 */
    async reset() {
      await page.eval(`(() => {
        const set = (id, value, type) => {
          const el = document.getElementById(id);
          if (el.value !== value) { el.value = value; el.dispatchEvent(new Event(type, { bubbles: true })); }
        };
        set('search', '', 'input');
        set('tournament', '', 'change');
        set('team', '', 'change');
        document.querySelector('[data-range="3"]').click();
        document.querySelector('[data-range="all"]').click();
        const all = document.querySelector('.status-tab[data-status="all"]');
        if (all.getAttribute('aria-selected') !== 'true') all.click();
      })()`);
      await page.waitFor(`window.__e2e.counts().all === ${TOTAL}`, `重置后计数应回到全量 ${TOTAL}`);
    },

    counts: () => page.eval('window.__e2e.counts()'),
    ids: () => page.eval('window.__e2e.ids()'),
    selectedStatus: () => page.eval('window.__e2e.selectedStatus()'),
    layout: () => page.eval('window.__e2e.layout()'),
    favs: () => page.eval('window.__e2e.favs()'),
  };
  return ctx;
}

async function groupA(page, ctx) {
  console.log('\n▶ A 筛选 / 排序');
  await ctx.reset();

  await check('A', '排序：全部状态下未结束组在前、已结束组在后，组内按状态与开赛时间', async () => {
    const view = expectedView(allMatches, 'all');
    const ids = await ctx.ids();
    assertOrder(ids, view.ids, '行顺序');
    const layout = await ctx.layout();
    assertEqual(layout.groups, view.groups, '日期组数量');
    assertEqual(layout.divider, view.divider, '「已结束的比赛」分隔条数量');
    // 仅当存在「未结束 → 已结束」分隔条时才校验其两侧：数据集全是已结束时没有分隔条，
    // layout.finishedBefore 会把全部已结束行统计进来，属正常，不应判为错误。
    if (layout.divider > 0 && layout.finishedBefore > 0) throw new Error(`分隔条之前出现 ${layout.finishedBefore} 行已结束比赛`);
    if (layout.divider > 0 && layout.activeAfter > 0) throw new Error(`分隔条之后出现 ${layout.activeAfter} 行未结束比赛`);
    return `${ids.length} 行 / ${layout.groups} 个日期组 / 分隔条 ${layout.divider} 条`;
  }, ctx);

  await check('A', '排序：切到「未开始」后按开赛时间升序', async () => {
    await page.click('.status-tab[data-status="upcoming"]');
    await page.waitFor(`window.__e2e.selectedStatus() === 'upcoming'`, '未开始页签选中');
    const view = expectedView(allMatches, 'upcoming');
    const ids = await ctx.ids();
    assertOrder(ids, view.ids, '未开始行顺序');
    assertEqual(ids.length, BASELINE_COUNTS.upcoming, '未开始行数');
    return `${ids.length} 行`;
  }, ctx);
  await ctx.reset();

  await check('A', '分页：已结束默认 12 行，「显示更多」按 12 递增并更新文案', async () => {
    const before = await page.eval(`document.querySelectorAll('#match-list .match-row.is-finished').length`);
    assertEqual(before, Math.min(FINISHED_TOTAL, FINISHED_PAGE), '初始已结束行数');
    if (FINISHED_TOTAL <= FINISHED_PAGE) return `已结束仅 ${FINISHED_TOTAL} 场，无需分页`;
    const more = await page.eval(`(() => { const b = document.getElementById('more-finished'); return { hidden: b.hidden, text: b.textContent }; })()`);
    if (more.hidden) throw new Error(`已结束 ${FINISHED_TOTAL} 场，但「显示更多」被隐藏`);
    assertEqual(more.text, `显示更多（还有 ${FINISHED_TOTAL - FINISHED_PAGE} 场）`, '「显示更多」初始文案');
    const target = Math.min(FINISHED_TOTAL, FINISHED_PAGE * 2);
    await page.click('#more-finished');
    await page.waitFor(`document.querySelectorAll('#match-list .match-row.is-finished').length === ${target}`, `点击后已结束行数应为 ${target}`);
    const after = await page.eval(`document.getElementById('more-finished').textContent`);
    assertEqual(after, `显示更多（还有 ${Math.max(0, FINISHED_TOTAL - FINISHED_PAGE * 2)} 场）`, '「显示更多」点击后文案');
    return `已结束 ${FINISHED_TOTAL} 场：${before} → ${target} 行`;
  }, ctx);
  await ctx.reset();

  await check('A', `筛选：搜索「${TOP_TEAM.name}」后计数与可见行一起收敛，清空后复原`, async () => {
    const query = TOP_TEAM.name.toLowerCase();
    const filtered = filterMatches({ query });
    const expected = expectedCounts(filtered);
    await page.eval(`document.getElementById('search').focus()`);
    await page.send('Input.insertText', { text: TOP_TEAM.name });
    await page.waitFor(`window.__e2e.counts().all === ${expected.all}`, `搜索后「全部」计数应为 ${expected.all}`);
    assertCounts(await ctx.counts(), expected, '搜索后页签计数');
    const rows = await page.eval(`window.__e2e.rows().map((row) => row.textContent.toLowerCase())`);
    assertEqual(rows.length, expectedView(filtered, 'all').ids.length, '搜索后可见行数');
    const bad = rows.findIndex((text) => !text.includes(query));
    if (bad >= 0) throw new Error(`第 ${bad + 1} 行文本不含搜索词「${query}」：${rows[bad].slice(0, 80)}`);
    await page.eval(`(() => { const el = document.getElementById('search'); el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await page.waitFor(`window.__e2e.counts().all === ${TOTAL}`, `清空搜索后计数应回到 ${TOTAL}`);
    return `命中 ${expected.all} 场`;
  }, ctx);

  await check('A', `筛选：赛事下拉选中「${TOP_TOURNAMENT.name}」后只剩该赛事`, async () => {
    const filtered = filterMatches({ tournament: TOP_TOURNAMENT.id });
    const expected = expectedCounts(filtered);
    await page.setValue('tournament', TOP_TOURNAMENT.id, 'change');
    await page.waitFor(`window.__e2e.counts().all === ${expected.all}`, `赛事筛选后计数应为 ${expected.all}`);
    assertCounts(await ctx.counts(), expected, '赛事筛选后页签计数');
    const names = await page.eval(`window.__e2e.rows().map((row) => row.querySelector('.event-name')?.textContent ?? '')`);
    const allowed = new Set(filtered.map((match) => match.tournamentName));
    const bad = names.findIndex((name) => !allowed.has(name));
    if (bad >= 0) throw new Error(`第 ${bad + 1} 行赛事名「${names[bad]}」不属于所选赛事`);
    await page.setValue('tournament', '', 'change');
    await page.waitFor(`window.__e2e.counts().all === ${TOTAL}`, `取消赛事筛选后计数应回到 ${TOTAL}`);
    return `命中 ${expected.all} 场`;
  }, ctx);

  await check('A', `筛选：队伍下拉选中「${TOP_TEAM.name}」后每行都含该队`, async () => {
    const filtered = filterMatches({ team: TOP_TEAM.code });
    const expected = expectedCounts(filtered);
    await page.setValue('team', TOP_TEAM.code, 'change');
    await page.waitFor(`window.__e2e.counts().all === ${expected.all}`, `队伍筛选后计数应为 ${expected.all}`);
    assertCounts(await ctx.counts(), expected, '队伍筛选后页签计数');
    const codes = await page.eval(`window.__e2e.rows().map((row) => row.dataset.teamCodes ?? '')`);
    const bad = codes.findIndex((value) => !value.split(' ').includes(TOP_TEAM.code));
    if (bad >= 0) throw new Error(`第 ${bad + 1} 行队伍代号「${codes[bad]}」不含 ${TOP_TEAM.code}`);
    await page.setValue('team', '', 'change');
    await page.waitFor(`window.__e2e.counts().all === ${TOTAL}`, `取消队伍筛选后计数应回到 ${TOTAL}`);
    return `命中 ${expected.all} 场`;
  }, ctx);

  await check('A', '筛选：时间范围 3 天 ≤ 7 天 ≤ 全部，且 aria-pressed 唯一', async () => {
    const read = async (range) => {
      await page.click(`[data-range="${range}"]`);
      await page.waitFor(`document.querySelector('[data-range="${range}"]').getAttribute('aria-pressed') === 'true'`, `范围 ${range} 选中`);
      const pressed = await page.eval(`[...document.querySelectorAll('[data-range]')].filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.dataset.range)`);
      if (pressed.length !== 1 || pressed[0] !== range) throw new Error(`aria-pressed 应唯一且为 ${range}，实际 ${JSON.stringify(pressed)}`);
      return page.eval('window.__e2e.counts().all');
    };
    const c3 = await read('3');
    const c7 = await read('7');
    const all = await read('all');
    if (!(c3 <= c7 && c7 <= all)) throw new Error(`范围计数应单调不减：3 天 ${c3} / 7 天 ${c7} / 全部 ${all}`);
    assertEqual(all, TOTAL, '全部范围计数');
    const note = await page.eval(`document.getElementById('scope-note').textContent`);
    if (!note.includes('显示全部已登记赛事')) throw new Error(`全部范围的范围提示异常：${note}`);
    return `3 天 ${c3} / 7 天 ${c7} / 全部 ${all}`;
  }, ctx);
}

async function groupB(page, ctx) {
  console.log('\n▶ B 状态页签切换');
  await ctx.reset();

  await check('B', '状态页签：点击「已结束」后仅该页签 aria-selected，且只渲染已结束行', async () => {
    await page.click('.status-tab[data-status="finished"]');
    await page.waitFor(`window.__e2e.selectedStatus() === 'finished'`, '已结束页签选中');
    const selected = await page.eval(`[...document.querySelectorAll('.status-tab')].filter((t) => t.getAttribute('aria-selected') === 'true').map((t) => t.dataset.status)`);
    if (selected.length !== 1 || selected[0] !== 'finished') throw new Error(`aria-selected 应唯一且为 finished，实际 ${JSON.stringify(selected)}`);
    const flags = await page.eval(`window.__e2e.rows().map((row) => row.classList.contains('is-finished'))`);
    assertEqual(flags.length, Math.min(FINISHED_TOTAL, FINISHED_PAGE), '已结束页签行数');
    const wrong = flags.indexOf(false);
    if (wrong >= 0) throw new Error(`已结束页签下第 ${wrong + 1} 行不是已结束比赛`);
    assertCounts(await ctx.counts(), BASELINE_COUNTS, '切换状态页签不应改变各页签计数');
    return `${flags.length} 行`;
  }, ctx);

  await check('B', '状态页签：点击「未开始」后只渲染未开始行', async () => {
    await page.click('.status-tab[data-status="upcoming"]');
    await page.waitFor(`window.__e2e.selectedStatus() === 'upcoming'`, '未开始页签选中');
    const flags = await page.eval(`window.__e2e.rows().map((row) => row.classList.contains('is-finished'))`);
    assertEqual(flags.length, BASELINE_COUNTS.upcoming, '未开始页签行数');
    if (flags.some(Boolean)) throw new Error('未开始页签下出现已结束行');
    const empty = await page.eval(`document.getElementById('empty').hidden`);
    assertEqual(empty, BASELINE_COUNTS.upcoming > 0, '空态提示显隐');
    return `${flags.length} 行`;
  }, ctx);

  await check('B', '状态页签：点击「待定」后只渲染待定行（无数据时显示空态）', async () => {
    await page.click('.status-tab[data-status="unknown"]');
    await page.waitFor(`window.__e2e.selectedStatus() === 'unknown'`, '待定页签选中');
    const rows = await page.eval(`window.__e2e.rows().length`);
    assertEqual(rows, BASELINE_COUNTS.unknown, '待定页签行数');
    const empty = await page.eval(`document.getElementById('empty').hidden`);
    assertEqual(empty, BASELINE_COUNTS.unknown > 0, '空态提示显隐');
    return `${rows} 行`;
  }, ctx);

  await check('B', '状态页签：左右方向键移动焦点并同步切换，到头回绕', async () => {
    const state = () => page.eval(`({ status: window.__e2e.selectedStatus(), active: document.activeElement?.dataset?.status ?? null })`);
    const expect = async (key, code, vk, wanted, label) => {
      await page.pressKey(key, code, vk);
      const now = await state();
      if (now.status !== wanted || now.active !== wanted) {
        throw new Error(`${label} 后应选中并聚焦 ${wanted}，实际 ${JSON.stringify(now)}`);
      }
    };
    await page.eval(`document.querySelector('.status-tab[data-status="all"]').focus()`);
    await expect('ArrowRight', 'ArrowRight', 39, 'upcoming', '从「全部」按 →');
    await expect('ArrowLeft', 'ArrowLeft', 37, 'all', '从「未开始」按 ←');
    await expect('ArrowLeft', 'ArrowLeft', 37, 'unknown', '从「全部」按 ←（回绕）');
    await expect('ArrowRight', 'ArrowRight', 39, 'all', '从「待定」按 →（回绕）');
    return '全部 → 未开始 → 全部 → 待定 → 全部';
  }, ctx);

  await check('B', '状态页签：重复点击当前页签不改变列表', async () => {
    const before = await ctx.ids();
    await page.click('.status-tab[data-status="all"]');
    await page.click('.status-tab[data-status="all"]');
    const after = await ctx.ids();
    assertOrder(after, before, '重复点击后行顺序');
    assertEqual(await ctx.selectedStatus(), 'all', '当前页签');
    return `${after.length} 行不变`;
  }, ctx);
}

async function groupC(page, ctx) {
  console.log('\n▶ C 面板（抽屉）开关与焦点还原');
  await ctx.reset();

  await check('C', `赛事面板：选中「${TOP_TOURNAMENT.name}」后展开并渲染，切回「全部赛事」后收起且清空`, async () => {
    await page.setValue('tournament', TOP_TOURNAMENT.id, 'change');
    await page.waitFor(`(() => { const p = document.getElementById('event-panel'); return !p.hidden && p.textContent.includes(${JSON.stringify(TOP_TOURNAMENT.name)}); })()`, '赛事面板展开并渲染赛事名');
    const info = await page.eval(`(() => {
      const panel = document.getElementById('event-panel');
      return {
        hidden: panel.hidden,
        inSchedule: !!panel.closest('#view-schedule'),
        link: panel.querySelector('.event-open-link')?.getAttribute('href') ?? null,
        title: panel.querySelector('h2')?.textContent ?? '',
      };
    })()`);
    if (info.hidden) throw new Error('赛事面板仍处于 hidden');
    if (!info.inSchedule) throw new Error('赛事面板不在赛程镜头内');
    assertEqual(info.title, TOP_TOURNAMENT.name, '面板标题');
    assertEqual(info.link, `#/event/${encodeURIComponent(TOP_TOURNAMENT.id)}`, '「打开赛事档案」链接');
    await page.setValue('tournament', '', 'change');
    await page.waitFor(`(() => { const p = document.getElementById('event-panel'); return p.hidden && p.innerHTML === ''; })()`, '赛事面板收起并清空');
    return '展开 → 收起';
  }, ctx);

  await check('C', '战队档案面板：点击队名全屏打开，返回后赛程镜头与触发按钮完好', async () => {
    // 赛程行里的队名是 <a class="team-link" href="#/team/{code}">（可中键/复制链接），
    // 不是 [data-open-team] 按钮；后者只出现在赛事档案的队伍条里。断言跟随真实 DOM。
    const target = await page.eval(`(() => {
      const a = document.querySelector('#match-list .match-row a.team-link[href^="#/team/"]');
      return a ? {
        code: decodeURIComponent(a.getAttribute('href').slice('#/team/'.length)),
        name: a.textContent.trim(),
      } : null;
    })()`);
    if (!target) throw new Error('赛程行里没有可点击的队名链接');
    await page.click('#match-list .match-row a.team-link[href^="#/team/"]');
    await page.waitFor(`location.hash === ${JSON.stringify(`#/team/${encodeURIComponent(target.code)}`)}`, `路由应切到 #/team/${target.code}`);
    await page.waitFor(`!document.getElementById('view-team').hidden && document.getElementById('view-schedule').hidden`, '战队档案应可见、赛程镜头应隐藏');
    const hero = await page.eval(`document.getElementById('team-hero').textContent`);
    if (!hero.includes(target.name)) throw new Error(`战队档案未渲染队名「${target.name}」`);
    const current = await page.eval(`[...document.querySelectorAll('.site-nav [data-route]')].filter((b) => b.getAttribute('aria-current') === 'true').map((b) => b.dataset.route)`);
    if (current.length !== 1 || current[0] !== '#/teams') throw new Error(`导播切镜高亮应唯一且为 #/teams，实际 ${JSON.stringify(current)}`);
    await page.eval('history.back()');
    // 起点可能是 `#/?range=all`（reset 会切到全部范围），返回后带 query 回到赛程；
    // 原断言写死 `#/`，会把正常的带参路由误判为失败。
    await page.waitFor(`location.hash === '' || (location.hash.startsWith('#/') && !location.hash.startsWith('#/team/'))`, '返回后路由应回到赛程');
    await page.waitFor(`!document.getElementById('view-schedule').hidden && document.getElementById('view-team').hidden`, '赛程镜头应恢复、战队档案应隐藏');
    const trigger = await page.eval(`window.__e2e.rows().some((row) => [...row.querySelectorAll('a.team-link[href^="#/team/"]')]
      .some((a) => decodeURIComponent(a.getAttribute('href').slice('#/team/'.length)) === ${JSON.stringify(target.code)}))`);
    if (!trigger) throw new Error(`返回后触发链接（${target.name}）不在赛程列表里`);
    return `打开 #/team/${target.code} → 返回赛程`;
  }, ctx);

  const pressedExpr = (code, want) => `document.querySelector('#match-list .fav-btn[data-code="' + CSS.escape(${JSON.stringify(code)}) + '"]')?.getAttribute('aria-pressed') === ${JSON.stringify(want)}`;
  const favState = () => page.eval(`(() => {
    const button = window.__e2eBtn;
    return {
      connected: button.isConnected,
      sameFocus: document.activeElement === button,
      activeTag: document.activeElement ? document.activeElement.tagName : 'null',
      rowFav: button.closest('.match-row')?.classList.contains('is-fav') ?? false,
      stored: window.__e2e.favs(),
    };
  })()`);

  await check('C', '焦点还原：键盘 Enter 收藏后焦点仍停在同一颗星标上（P3-6）', async () => {
    const info = await page.eval(`(() => {
      const button = document.querySelector('#match-list .match-row .fav-btn');
      if (!button) return null;
      window.__e2eBtn = button;
      button.focus();
      return { code: button.dataset.code };
    })()`);
    if (!info) throw new Error('赛程行里没有星标按钮');
    await page.pressKey('Enter', 'Enter', 13, '\r');
    await page.waitFor(pressedExpr(info.code, 'true'), '星标应变为已收藏');
    const after = await favState();
    if (!after.connected) throw new Error('星标按钮节点已被替换（整表重绘 / 节点重建），键盘焦点必然丢失');
    if (!after.sameFocus) throw new Error(`收藏后焦点丢失：document.activeElement 变为 <${after.activeTag}>`);
    if (!after.rowFav) throw new Error('所在行未加 is-fav 高亮');
    if (!Array.isArray(after.stored) || !after.stored.includes(info.code)) throw new Error(`localStorage 未写入该队：${JSON.stringify(after.stored)}`);
    await page.pressKey('Enter', 'Enter', 13, '\r');
    await page.waitFor(pressedExpr(info.code, 'false'), '再次 Enter 应取消收藏');
    const back = await favState();
    if (!back.connected || !back.sameFocus) throw new Error(`取消收藏后焦点丢失：document.activeElement 变为 <${back.activeTag}>`);
    if (back.rowFav) throw new Error('取消收藏后行高亮未移除');
    if (!Array.isArray(back.stored) || back.stored.includes(info.code)) throw new Error(`取消收藏后 localStorage 仍含该队：${JSON.stringify(back.stored)}`);
    return `${info.code} 收藏 → 取消，焦点始终在同一节点`;
  }, ctx);

  await check('C', '焦点还原：鼠标点击星标同样就地更新，焦点不落到 body', async () => {
    const info = await page.eval(`(() => {
      const button = document.querySelectorAll('#match-list .match-row .fav-btn')[1];
      if (!button) return null;
      window.__e2eBtn = button;
      return { code: button.dataset.code };
    })()`);
    if (!info) throw new Error('赛程行里没有第二颗星标按钮');
    await page.clickExpr('window.__e2eBtn');
    await page.waitFor(pressedExpr(info.code, 'true'), '鼠标点击后星标应变为已收藏');
    const after = await favState();
    if (!after.connected) throw new Error('星标按钮节点已被替换（整表重绘 / 节点重建），焦点必然丢失');
    if (!after.sameFocus) throw new Error(`鼠标收藏后焦点丢失：document.activeElement 变为 <${after.activeTag}>`);
    if (!after.rowFav) throw new Error('所在行未加 is-fav 高亮');
    await page.clickExpr('window.__e2eBtn');
    await page.waitFor(pressedExpr(info.code, 'false'), '再次点击应取消收藏');
    const back = await favState();
    if (!back.connected || !back.sameFocus) throw new Error(`鼠标取消收藏后焦点丢失：document.activeElement 变为 <${back.activeTag}>`);
    if (back.rowFav) throw new Error('取消收藏后行高亮未移除');
    return `${info.code} 鼠标收藏 → 取消，焦点保持`;
  }, ctx);
}

async function groupD(page, ctx) {
  console.log('\n▶ D 收藏写入');
  // 场景起点：清空收藏并重载，让 favorites 集合与 localStorage 一致。
  await page.eval(`localStorage.setItem('cs2.favTeams', '[]')`);
  await page.reload();
  await ctx.ready('收藏场景重载');
  await ctx.reset();

  const teamFiltered = filterMatches({ team: TOP_TEAM.code });
  const starExpr = `document.querySelector('#match-list .fav-btn[data-code="' + CSS.escape(${JSON.stringify(TOP_TEAM.code)}) + '"]')`;
  const starPressed = (want) => `document.querySelector('#match-list .fav-btn[data-code="' + CSS.escape(${JSON.stringify(TOP_TEAM.code)}) + '"]')?.getAttribute('aria-pressed') === ${JSON.stringify(want)}`;

  await check('D', `收藏写入：星标点击后 aria-pressed、行高亮与 localStorage 同步`, async () => {
    await page.setValue('team', TOP_TEAM.code, 'change');
    await page.waitFor(`window.__e2e.counts().all === ${teamFiltered.length}`, `队伍筛选后计数应为 ${teamFiltered.length}`);
    await page.clickExpr(starExpr);
    await page.waitFor(`document.querySelector('#match-list .fav-btn[data-code="' + CSS.escape(${JSON.stringify(TOP_TEAM.code)}) + '"]')?.getAttribute('aria-pressed') === 'true'`, '星标应变为已收藏');
    const state = await page.eval(`(() => {
      const button = ${starExpr};
      return { rowFav: button.closest('.match-row')?.classList.contains('is-fav') ?? false, stored: window.__e2e.favs() };
    })()`);
    if (!state.rowFav) throw new Error('所在行未加 is-fav 高亮');
    assertEqual(JSON.stringify(state.stored), JSON.stringify([TOP_TEAM.code]), 'localStorage 写入内容');
    return `localStorage = ${JSON.stringify(state.stored)}`;
  }, ctx);

  await check('D', '收藏写入：刷新页面后收藏仍在（localStorage 持久化）', async () => {
    await page.reload();
    await ctx.ready('刷新后');
    const stored = await ctx.favs();
    assertEqual(JSON.stringify(stored), JSON.stringify([TOP_TEAM.code]), '刷新后 localStorage');
    await ctx.reset();
    await page.setValue('team', TOP_TEAM.code, 'change');
    await page.waitFor(`window.__e2e.counts().all === ${teamFiltered.length}`, `刷新后队伍筛选计数应为 ${teamFiltered.length}`);
    const state = await page.eval(`(() => {
      const buttons = [...document.querySelectorAll('#match-list .fav-btn[data-code="' + CSS.escape(${JSON.stringify(TOP_TEAM.code)}) + '"]')];
      return {
        pressed: buttons.map((b) => b.getAttribute('aria-pressed')),
        rows: buttons.map((b) => b.closest('.match-row')?.classList.contains('is-fav') ?? false),
      };
    })()`);
    if (!state.pressed.length) throw new Error('刷新后列表里没有该队的星标');
    if (state.pressed.some((value) => value !== 'true')) throw new Error(`刷新后星标未保持已收藏：${JSON.stringify(state.pressed)}`);
    if (state.rows.some((value) => !value)) throw new Error('刷新后所在行未保持 is-fav 高亮');
    return `${state.pressed.length} 颗星标保持已收藏`;
  }, ctx);

  await check('D', '收藏写入：再次点击取消收藏，aria-pressed、行高亮与 localStorage 一并回滚', async () => {
    await page.clickExpr(starExpr);
    await page.waitFor(starPressed('false'), '星标应恢复未收藏');
    const state = await page.eval(`(() => {
      const button = ${starExpr};
      return { rowFav: button.closest('.match-row')?.classList.contains('is-fav') ?? false, stored: window.__e2e.favs() };
    })()`);
    if (state.rowFav) throw new Error('取消收藏后行高亮未移除');
    assertEqual(JSON.stringify(state.stored), '[]', '取消收藏后 localStorage');
    return 'localStorage = []';
  }, ctx);
}

/**
 * F 组：关注镜头（#/fav 只保留已收藏队伍比赛，且导播切镜唯一高亮 #/fav）。
 */
async function groupFavView(page, ctx) {
  console.log('\n▶ F 关注镜头（#/fav 路由与过滤）');
  await page.eval(`localStorage.setItem('cs2.favTeams', '[]')`);
  await page.reload();
  await ctx.ready('关注镜头场景重载');
  await ctx.reset();

  const favCounts = expectedCounts(filterMatches({ favOnly: true, favs: new Set([TOP_TEAM.code]) }));
  const teamFiltered = filterMatches({ team: TOP_TEAM.code });
  const starExpr = `document.querySelector('#match-list .fav-btn[data-code="' + CSS.escape(${JSON.stringify(TOP_TEAM.code)}) + '"]')`;

  await check('F', '关注镜头：#/fav 应只保留已收藏队伍的比赛并高亮「关注」镜头', async () => {
    await page.setValue('team', TOP_TEAM.code, 'change');
    await page.waitFor(`window.__e2e.counts().all === ${teamFiltered.length}`, `队伍筛选后计数应为 ${teamFiltered.length}`);
    await page.clickExpr(starExpr);
    await page.waitFor(`document.querySelector('#match-list .fav-btn[data-code="' + CSS.escape(${JSON.stringify(TOP_TEAM.code)}) + '"]')?.getAttribute('aria-pressed') === 'true'`, '星标应变为已收藏');
    await ctx.reset();
    await page.click('.site-nav [data-route="#/fav"]');
    await page.waitFor(`location.hash === '#/fav'`, '路由应切到 #/fav');
    // 进入 #/fav 时 applyQuery 会把范围重置为默认 3 天；当前数据是 12/17 的快照，
    // 默认窗口内没有比赛，直接断言会把「时间窗为空」误判成「关注过滤失效」。先切到全部范围。
    await page.click('[data-range="all"]');
    await page.waitFor(`document.querySelector('[data-range="all"]')?.getAttribute('aria-pressed') === 'true'`, '关注镜头切到全部范围');
    await sleep(400);
    const state = await page.eval(`({
      counts: window.__e2e.counts(),
      current: [...document.querySelectorAll('.site-nav [data-route]')].filter((b) => b.getAttribute('aria-current') === 'true').map((b) => b.dataset.route),
    })`);
    assertEqual(state.counts.all, favCounts.all, '#/fav 关注镜头应只保留已收藏队伍的比赛');
    if (state.current.length !== 1 || state.current[0] !== '#/fav') throw new Error(`导播切镜高亮应唯一且为 #/fav，实际 ${JSON.stringify(state.current)}`);
    return `${state.counts.all} 场`;
  }, ctx);
}

/* ---------- 启动与收尾 ---------- */

async function waitForDebugger(port, isExited, stderr) {
  const deadline = Date.now() + 30000;
  let lastError = '超时';
  while (Date.now() < deadline) {
    if (isExited()) throw new Error(`浏览器进程提前退出：${stderr.slice(-800)}`);
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (res.ok) return await res.json();
      lastError = `HTTP ${res.status}`;
    } catch (error) {
      lastError = error.message;
    }
    await sleep(150);
  }
  throw new Error(`调试端口 ${port} 未就绪：${lastError}；浏览器输出：${stderr.slice(-800)}`);
}

async function main() {
  if (typeof WebSocket === 'undefined') {
    console.error(`需要 Node ≥ 22（内置 WebSocket），当前 ${process.version}`);
    process.exitCode = 1;
    return;
  }

  const server = createServer(ROOT);
  const httpPort = await listenOn(server, HTTP_PORTS);
  const cdpPort = await pickFreePort(CDP_PORTS);
  const browserBin = findBrowser();
  const profile = profileDir();
  console.log(`静态服务 http://127.0.0.1:${httpPort}/（仓库根目录，数据取自已提交的 data/*.json）`);
  console.log(`浏览器   ${browserBin}`);
  console.log(`调试端口 ${cdpPort} · profile ${profile}`);

  const args = [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-sync',
    '--mute-audio',
    '--hide-scrollbars',
    '--window-size=1280,900',
    `--remote-debugging-port=${cdpPort}`,
    '--remote-allow-origins=*',
    `--user-data-dir=${profile}`,
    ...(process.getuid?.() === 0 ? ['--no-sandbox'] : []),
    'about:blank',
  ];
  const child = spawn(browserBin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  let exited = false;
  child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-4000); });
  child.on('exit', () => { exited = true; });

  let cdp = null;
  const exceptions = [];
  try {
    const version = await waitForDebugger(cdpPort, () => exited, stderr);
    const ws = new WebSocket(version.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', () => reject(new Error('CDP WebSocket 连接失败')), { once: true });
    });
    cdp = new Cdp(ws);
    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    const page = new Page(cdp, sessionId);
    cdp.on((msg) => {
      if (msg.method !== 'Runtime.exceptionThrown') return;
      const detail = msg.params.exceptionDetails;
      exceptions.push(detail.exception?.description ?? detail.text);
    });
    await page.send('Page.enable');
    await page.send('Runtime.enable');
    await page.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    // 冻结页面时钟到 BASE_TS（见上方 BASE_TS 注释）：跨零点不再产生假失败。
    await page.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `(() => {
        const FIXED = ${BASE_TS};
        const RealDate = Date;
        class FrozenDate extends RealDate {
          constructor(...args) { if (args.length === 0) super(FIXED); else super(...args); }
          static now() { return FIXED; }
        }
        window.Date = FrozenDate;
      })()`,
    });
    await page.send('Page.navigate', { url: `http://127.0.0.1:${httpPort}/#/` });

    const ctx = createRunner(page);
    ctx.shotDir = profile;
    await ctx.ready();

    await check('S', '首屏：默认 3 天时间窗渲染完成、页签计数与数据一致、无错误提示', async () => {
      const info = await page.eval(`({ rows: window.__e2e.rows().length, title: document.title, error: document.getElementById('error').hidden, updated: document.getElementById('updated').textContent, counts: window.__e2e.counts() })`);
      assertEqual(info.error, true, '错误提示应隐藏');
      const initial = windowFiltered(3);
      assertCounts(info.counts, expectedCounts(initial), '首屏页签计数');
      assertEqual(info.rows, expectedView(initial, 'all').ids.length, '首屏可见行数');
      return `${info.rows} 行 · 「${info.title}」 · ${info.updated}`;
    }, ctx);

    await groupA(page, ctx);
    await groupB(page, ctx);
    await groupC(page, ctx);
    await groupD(page, ctx);
    await groupFavView(page, ctx);

    await check('Z', '全程无未捕获异常', async () => {
      if (exceptions.length) throw new Error(`捕获到 ${exceptions.length} 个未捕获异常，首个：${exceptions[0]}`);
      return '0 个';
    }, ctx);
  } catch (error) {
    results.push({ group: '环境', name: '端到端运行', ok: false, detail: error.message });
    console.log(`  ✘ [环境] ${error.message}`);
  } finally {
    try { if (cdp) await Promise.race([cdp.send('Browser.close'), sleep(2000)]); } catch { /* 已退出 */ }
    if (cdp) cdp.close();
    if (!exited) child.kill();
    await Promise.race([new Promise((resolve) => child.once('exit', resolve)), sleep(3000)]);
    server.closeAllConnections?.();
    await Promise.race([new Promise((resolve) => server.close(resolve)), sleep(3000)]);
  }

  const failed = results.filter((item) => !item.ok);
  console.log(`\n== 结果：${results.length - failed.length} 通过 / ${failed.length} 失败 ==`);
  if (failed.length) {
    console.log('失败项：');
    for (const item of failed) console.log(`  - [${item.group}] ${item.name}：${item.detail}`);
  }
  process.exitCode = failed.length ? 1 : 0;
  // 显式退出：浏览器句柄 / stderr 管道 / server 可能仍吊着事件循环，
  // 只设 exitCode 会让进程挂到 CI 超时（2026-12-12 审查）。
  setImmediate(() => process.exit(process.exitCode));
}

await main();
