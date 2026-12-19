#!/usr/bin/env node
/**
 * 无障碍（a11y）扫描 —— axe-core + 无头 Chromium 内核 + CDP，零运行时依赖。
 *
 * 思路同 light-novel-library/scripts/a11y.mjs：axe-core 是纯前端库，直接读
 * node_modules/axe-core/axe.min.js 源码经 CDP Runtime.evaluate 注入页面
 * （不经过 <script> 标签，故不受页面 CSP 限制），再在页面内跑
 * axe.run(document, { runOnly: wcag2a/wcag2aa }) 收集 violations。
 * 静态服务复用 scripts/serve.mjs，浏览器启动/导航复用 scripts/e2e.mjs 的 CDP 方式。
 *
 * 覆盖视图：#/（赛程）→ 切到「全部」时间范围规避陈旧数据的 3 天空窗；
 *           #/events（赛事列表）；#/match/{id}（比赛详情）；#/event/{id}（赛事详情）。
 * 数据全部取自仓库内已提交的 data/*.json，不访问外网。
 *
 * 用法：node scripts/a11y.mjs [--check] [--keep]
 *   --check  存在 serious / critical 级 violation 时以 1 退出（CI 硬门禁，默认不启用）
 *   --keep   保留临时浏览器 profile，便于排查
 * 默认（报告模式）：无论 violations 或环境异常都不改变退出码（exit 0），绝不设红。
 *
 * 环境变量：
 *   A11Y_BROWSER / CHROME_BIN / EDGE_BIN   指定浏览器可执行文件
 *   A11Y_HTTP_PORTS   静态服务候选端口（默认 8770,8771,8772）
 *   A11Y_CDP_PORTS    调试端口候选（默认 9381,9382,9383）
 */
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createServer } from './serve.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const readJson = (name) => JSON.parse(fs.readFileSync(path.join(ROOT, name), 'utf8'));

const CHECK = process.argv.includes('--check');
const KEEP = process.argv.includes('--keep');
const KNOWN_FLAGS = new Set(['--check', '--keep']);
for (const arg of process.argv.slice(2)) {
  if (arg.startsWith('-') && !KNOWN_FLAGS.has(arg)) {
    console.error(`未知参数：${arg}（支持 --check / --keep）`);
    process.exit(CHECK ? 1 : 0);
  }
}

/* ---------- 端口与浏览器 ---------- */

const envList = (name, fallback) => (process.env[name]
  ? process.env[name].split(',').map((item) => Number(item.trim())).filter((item) => Number.isInteger(item) && item > 0)
  : fallback);

const HTTP_PORTS = envList('A11Y_HTTP_PORTS', [8770, 8771, 8772]);
const CDP_PORTS = envList('A11Y_CDP_PORTS', [9381, 9382, 9383]);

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
    process.env.A11Y_BROWSER,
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
  if (!hit) throw new Error(`找不到可用的 Chromium 内核浏览器（已试 ${candidates.length} 个路径），可用 A11Y_BROWSER 指定`);
  return hit;
}

function makeProfile() {
  const base = fs.existsSync(os.tmpdir()) ? os.tmpdir() : ROOT;
  const dir = path.join(base, `cs2-a11y-profile-${process.pid}-${Date.now()}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/* ---------- 最小 CDP 客户端（直连 page target，参照 e2e.mjs） ---------- */

const CDP_TIMEOUT_MS = 15000;

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 0;
    this.pending = new Map();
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
      }
    });
  }

  send(method, params = {}) {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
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
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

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

  async waitFor(expression, label, timeout = 15000) {
    const deadline = Date.now() + timeout;
    let last;
    while (Date.now() < deadline) {
      try {
        last = await this.eval(expression);
        if (last) return last;
      } catch (error) {
        last = error.message;
      }
      await sleep(100);
    }
    throw new Error(`等待超时（${timeout}ms）：${label}；最后一次取值 ${JSON.stringify(last)}`);
  }

  close() { try { this.ws.close(); } catch { /* 已关闭 */ } }
}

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

// 在 /json 里找到指向本地静态服务的 page target，返回其 webSocketDebuggerUrl。
async function findPageWsUrl(cdpPort, httpPort) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${cdpPort}/json`);
      const pages = await res.json();
      const page = pages.find((t) => t.type === 'page' && String(t.url).includes(`:${httpPort}`));
      if (page && page.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
    } catch { /* 端口尚未就绪 */ }
    await sleep(200);
  }
  throw new Error('无法连接到浏览器调试端口');
}

/* ---------- axe-core 注入与扫描 ---------- */

const AXE_SRC = fs.readFileSync(path.join(ROOT, 'node_modules', 'axe-core', 'axe.min.js'), 'utf8');

async function ensureAxe(cdp) {
  const t = await cdp.eval('typeof window.axe');
  if (t === 'object' || t === 'function') return;
  await cdp.eval(AXE_SRC);
  const t2 = await cdp.eval('typeof window.axe');
  if (t2 !== 'object' && t2 !== 'function') throw new Error(`axe 注入失败（typeof window.axe=${t2}）`);
}

// 在页面内跑 axe，返回精简后的 violations（选择器取前 3 个，避免超长）。
async function scan(cdp) {
  return cdp.eval(`(async () => {
    const r = await axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa'] } });
    return r.violations.map((v) => ({
      id: v.id,
      impact: v.impact || 'unknown',
      help: v.help,
      helpUrl: v.helpUrl,
      count: v.nodes.length,
      targets: v.nodes.slice(0, 3).map((n) => Array.isArray(n.target) ? n.target.join(' ') : String(n.target)),
      sampleHtml: v.nodes[0] ? String(v.nodes[0].html).slice(0, 160) : '',
    }));
  })()`);
}

const IMPACT_ORDER = ['critical', 'serious', 'moderate', 'minor'];

/* ---------- 主流程 ---------- */

async function main() {
  if (typeof WebSocket === 'undefined') {
    throw new Error(`需要 Node ≥ 22（内置 WebSocket），当前 ${process.version}`);
  }

  const schedule = readJson('data/schedule.json');
  const events = readJson('data/events.json');
  const firstMatch = (schedule.matches ?? [])[0] ?? null;
  const firstEventId = Object.keys(events.tournaments ?? {})[0] ?? (schedule.tournaments ?? [])[0]?.id ?? '';

  const server = createServer(ROOT);
  const httpPort = await listenOn(server, HTTP_PORTS);
  const cdpPort = await pickFreePort(CDP_PORTS);
  const browserBin = findBrowser();
  const profile = makeProfile();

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
    `http://127.0.0.1:${httpPort}/#/`,
  ];
  const child = spawn(browserBin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  let exited = false;
  child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-4000); });
  child.on('exit', () => { exited = true; });

  let cdp = null;
  try {
    await waitForDebugger(cdpPort, () => exited, stderr);
    const wsUrl = await findPageWsUrl(cdpPort, httpPort);
    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', () => reject(new Error('CDP WebSocket 连接失败')), { once: true });
    });
    cdp = new Cdp(ws);
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');

    // 等待首屏数据加载完成（占位文案不再是「正在读取」）。3 天窗口可能为空，属正常。
    await cdp.waitFor(
      `(() => {
        const u = document.getElementById('updated');
        if (!u) return false;
        if (u.textContent.includes('正在读取')) return false;
        const err = document.getElementById('error');
        return !!err && err.hidden;
      })()`,
      '首屏数据加载完成',
      20000,
    );
    await ensureAxe(cdp);

    const views = [];
    views.push({
      name: '赛程 (#/，已切到「全部」时间范围)',
      go: async () => {
        await cdp.eval(`(() => { if (location.hash !== '#/') location.hash = '#/'; return true; })()`);
        await sleep(300);
        // 数据陈旧时默认 3 天窗口常为空，切到「全部」拿到真实列表（仍可能为空态，接受）。
        const count = await cdp.eval(`(() => {
          const btn = document.querySelector('[data-range="all"]');
          if (btn && btn.getAttribute('aria-pressed') !== 'true') btn.click();
          return document.querySelectorAll('#match-list .match-row').length;
        })()`);
        await sleep(500);
        return { rows: count };
      },
    });
    views.push({
      name: '赛事列表 (#/events)',
      go: async () => {
        await cdp.eval(`(() => { location.hash = '#/events'; return true; })()`);
        await cdp.waitFor(
          `(() => { const g = document.getElementById('event-grid'); return !!g && g.children.length > 0; })()`,
          '赛事列表渲染',
          15000,
        );
        await sleep(300);
      },
    });
    const MATCH_READY = `(() => {
      const h = document.getElementById('match-hero');
      return !!h && h.textContent.trim().length > 0 && !document.getElementById('view-match').hidden;
    })()`;
    const EVENT_READY = `(() => {
      const h = document.getElementById('event-hero');
      return !!h && h.textContent.trim().length > 0 && !document.getElementById('view-event').hidden;
    })()`;

    if (firstMatch) {
      views.push({
        name: `比赛详情 (#/match/${firstMatch.id})`,
        go: async () => {
          const hash = '#/match/' + encodeURIComponent(firstMatch.id);
          await cdp.eval(`(() => { location.hash = ${JSON.stringify(hash)}; return true; })()`);
          await cdp.waitFor(MATCH_READY, '比赛详情渲染', 15000);
          await sleep(300);
        },
      });
    }
    if (firstEventId) {
      views.push({
        name: `赛事详情 (#/event/${firstEventId})`,
        go: async () => {
          const hash = '#/event/' + encodeURIComponent(firstEventId);
          await cdp.eval(`(() => { location.hash = ${JSON.stringify(hash)}; return true; })()`);
          await cdp.waitFor(EVENT_READY, '赛事详情渲染', 15000);
          await sleep(300);
        },
      });
    }

    const perView = [];
    for (const view of views) {
      let extra;
      try {
        extra = await view.go();
      } catch (error) {
        console.log(`\n== ${view.name}：视图打开失败 —— ${error.message}`);
        perView.push({ name: view.name, violations: [], error: error.message });
        continue;
      }
      const violations = await scan(cdp);
      perView.push({ name: view.name, violations });
      void extra;
    }

    // 汇总输出
    const tally = { critical: 0, serious: 0, moderate: 0, minor: 0, unknown: 0 };
    for (const { name, violations } of perView) {
      console.log(`\n== ${name}：${violations.length} 类 violation`);
      const sorted = [...violations].sort(
        (a, b) => IMPACT_ORDER.indexOf(a.impact) - IMPACT_ORDER.indexOf(b.impact),
      );
      for (const v of sorted) {
        tally[v.impact] = (tally[v.impact] || 0) + 1;
        console.log(`  [${v.impact}] ${v.id} ×${v.count} —— ${v.help}`);
        for (const target of v.targets) console.log(`      选择器：${target}`);
        if (v.sampleHtml) console.log(`      示例：${v.sampleHtml}`);
        console.log(`      参考：${v.helpUrl}`);
      }
      if (!violations.length) console.log('  （无）');
    }

    const total = perView.reduce((n, item) => n + item.violations.length, 0);
    console.log(
      `\n汇总：${total} 类 violation —— critical ${tally.critical} / serious ${tally.serious} / `
      + `moderate ${tally.moderate} / minor ${tally.minor} / unknown ${tally.unknown}`,
    );

    const blocking = tally.critical + tally.serious;
    if (CHECK && blocking > 0) {
      console.error(`\nFAIL：存在 ${blocking} 类 critical/serious violation（--check 门禁不通过）`);
      process.exitCode = 1;
    } else if (CHECK) {
      console.log('\nPASS：无 critical/serious violation');
    } else {
      console.log(`\n报告模式：critical/serious 共 ${blocking} 类（未启用 --check，仅报告，不改变退出码）`);
    }
  } finally {
    if (cdp) cdp.close();
    if (!exited) child.kill();
    await Promise.race([new Promise((resolve) => child.once('exit', resolve)), sleep(3000)]);
    server.closeAllConnections?.();
    await Promise.race([new Promise((resolve) => server.close(resolve)), sleep(3000)]);
    if (!KEEP) {
      await sleep(300);
      try { fs.rmSync(profile, { recursive: true, force: true }); }
      catch (error) { console.log(`提示：profile 清理失败（可忽略）：${error && error.code ? error.code : error}`); }
    }
  }
}

main()
  .then(() => { setImmediate(() => process.exit(process.exitCode || 0)); })
  .catch((error) => {
    console.error(`\na11y 扫描失败：${error && error.message ? error.message : error}`);
    if (CHECK) {
      process.exit(1);
    }
    console.error('（报告模式：不影响退出码，退出 0）');
    process.exit(0);
  });