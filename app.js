/* CS2 赛程台 —— 单页转播台：无框架、无依赖。
   hash 路由：#/（赛程） #/fav（关注） #/events #/event/{id} #/teams #/team/{code} #/match/{id}
   六页合并自原 app.js + pages.js；旧 ?id= URL 不保留（宪章决定）。 */

const DATA_URL = 'data/schedule.json';
const EVENTS_URL = 'data/events.json';
const TEAMS_URL = 'data/teams.json';
const FAV_KEY = 'cs2.favTeams';
const SPOILER_KEY = 'cs2.spoilers';
const FONT_KEY = 'cs2.fontScale';
const TZ = 'Asia/Shanghai';
const FINISHED_PAGE = 12;
const RANGE_PAST_DAYS = 1;
const RANGE_FUTURE_DAYS = 3;
/** 赛程时间窗：默认昨天的后 3 天，可切到「今天 / 7 天 / 全部」。
 *  0 = 今天（只看当天，past/future 均为 0）；默认值仍是 3，旧链接 range=3/7/all 照常解析。 */
const RANGE_PRESETS = {
  0: { past: 0, future: 0 },
  3: { past: RANGE_PAST_DAYS, future: RANGE_FUTURE_DAYS },
  7: { past: RANGE_PAST_DAYS, future: 7 },
  all: null,
};
/** 数据内存缓存 TTL：超过后下一次 ensure 重新拉取（原 pages.js cache{} 永不失效）。 */
const DATA_TTL = 5 * 60 * 1000;

const REGION_LABELS = {
  europe: '欧洲',
  'north america': '北美',
  'south america': '南美',
  asia: '亚洲',
  oceania: '大洋洲',
  china: '中国',
  brazil: '巴西',
  cis: '独联体',
  international: '国际',
};
// 数据里同一赛区有多种写法（CIS/cis、eu/sa），归一后再去重与筛选。
const REGION_ALIASES = { eu: 'europe', na: 'north america', sa: 'south america' };

const state = {
  query: '',
  tournament: '',
  team: '',
  favOnly: false,
  range: 3,
  status: 'all',
  finishedLimit: FINISHED_PAGE,
  eventTab: 'overview',
  stageIndex: 0,
  autoSelected: false,
  spoilers: 'shown',
  route: { view: 'schedule', id: '', arg: '' },
};

/* ---------- 剧透模式：偏好持久化 + 全站结果脱敏 ---------- */

function loadSpoilers() {
  try {
    return localStorage.getItem(SPOILER_KEY) === 'hidden' ? 'hidden' : 'shown';
  } catch {
    return 'shown';
  }
}

function spoilersHidden() {
  return state.spoilers === 'hidden';
}

/** 同步 html 开关、按钮文案 / aria-pressed 与常驻提示条；不触碰 #updated 实时区。
 *  按钮文案随状态给出「下一步动作」：显示态 →「隐藏剧透」，隐藏态 →「显示比分」，
 *  避免按钮上「隐藏剧透」与旁边 chip「剧透已隐藏」一个写动作一个写状态、指向含糊。 */
function syncSpoilerUi() {
  const hidden = spoilersHidden();
  document.documentElement.dataset.spoilers = state.spoilers;
  const toggle = $('spoiler-toggle');
  if (toggle) {
    toggle.setAttribute('aria-pressed', String(hidden));
    toggle.textContent = hidden ? '显示比分' : '隐藏剧透';
    toggle.title = hidden ? '显示比分、战绩与赛果' : '隐藏比分、战绩与赛果';
  }
  const chip = $('spoiler-chip');
  if (chip) chip.hidden = !hidden;
}

function setSpoilers(mode, { persist = false, announce = false } = {}) {
  state.spoilers = mode === 'hidden' ? 'hidden' : 'shown';
  // 写失败不在这里单独弹提示：announce 紧随其后会把它同 tick 顶掉（等于静默失败）。
  // 先记下失败，等结尾播 announce 时并成一条「动作 + 未保存」合并文案，只弹一次。
  let storeFailed = false;
  if (persist) {
    try {
      localStorage.setItem(SPOILER_KEY, state.spoilers);
    } catch (e) {
      storeFailed = true; // 隐私模式 / 配额满
    }
  }
  syncSpoilerUi();
  const label = spoilersHidden() ? '剧透已隐藏' : '剧透已显示';
  const WARN = '浏览器未允许保存偏好，本次设置可能不会记住';
  if (announce) {
    if (storeFailed && !window.__cs2StoreWarned) {
      // 首次失败：合并成一条，既确认动作又提醒没记住；__cs2StoreWarned 保证整个会话只提示一次。
      window.__cs2StoreWarned = true;
      showToast(label + ' · ' + WARN);
    } else {
      showToast(label);
    }
  } else if (storeFailed && !window.__cs2StoreWarned) {
    // 非 announce 的程序内 persist 调用：同样只提示一次
    window.__cs2StoreWarned = true;
    showToast(WARN);
  }
  renderRoute();
}

state.spoilers = loadSpoilers();

/* ---------- 字号档：标准 / 大，偏好持久化 ---------- */
/* 大档只由 CSS（html[data-fs='lg']）放大次要/正文与队名、时间，比分与行高不动；
   切换是纯样式、不重建 DOM，故不改动滚动与焦点。写失败复用 __cs2StoreWarned 的一次性提示。 */

function loadFontScale() {
  try {
    return localStorage.getItem(FONT_KEY) === 'lg' ? 'lg' : 'std';
  } catch {
    return 'std';
  }
}

function applyFontScale(mode) {
  const next = mode === 'lg' ? 'lg' : 'std';
  document.documentElement.dataset.fs = next;
  document.querySelectorAll('.fs-opt').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(btn.dataset.fs === next));
  });
}

function setFontScale(mode, { persist = false, announce = false } = {}) {
  const next = mode === 'lg' ? 'lg' : 'std';
  let storeFailed = false;
  if (persist) {
    try {
      localStorage.setItem(FONT_KEY, next);
    } catch (e) {
      storeFailed = true; // 隐私模式 / 配额满
    }
  }
  applyFontScale(next);
  const label = next === 'lg' ? '字号已调大' : '字号已恢复标准';
  const WARN = '浏览器未允许保存偏好，本次设置可能不会记住';
  if (storeFailed && !window.__cs2StoreWarned) {
    window.__cs2StoreWarned = true;
    showToast(announce ? label + ' · ' + WARN : WARN);
  } else if (announce) {
    showToast(label);
  }
}

/* ---------- 数据层：Promise 去重 + TTL + generatedAt 失效 ---------- */

const store = {
  schedule: null,
  events: null,
  teams: null,
  promise: { schedule: null, events: null, teams: null },
  fetchedAt: { schedule: 0, events: 0, teams: 0 },
};

function invalidate(kind) {
  if (kind) {
    store[kind] = null;
    store.promise[kind] = null;
    store.fetchedAt[kind] = 0;
    return;
  }
  invalidate('schedule');
  invalidate('events');
  invalidate('teams');
}

async function fetchJson(url) {
  // no-cache 仍会带 If-None-Match/If-Modified-Since 校验，内容没变时拿 304；
  // no-store 会让浏览器完全绕过缓存，每次都重新下载 JSON。
  const res = await fetch(url, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function ensure(kind, url) {
  const cached = store[kind];
  if (cached && Date.now() - store.fetchedAt[kind] < DATA_TTL) return Promise.resolve(cached);
  if (!store.promise[kind]) {
    store.promise[kind] = fetchJson(url)
      .then((data) => {
        store[kind] = data;
        store.fetchedAt[kind] = Date.now();
        return data;
      })
      .catch((error) => {
        store.promise[kind] = null;
        throw error;
      });
  }
  return store.promise[kind];
}

const ensureSchedule = () => ensure('schedule', DATA_URL);
const ensureEvents = () => ensure('events', EVENTS_URL);
const ensureTeams = () => ensure('teams', TEAMS_URL);

/* ---------- 通用工具 ---------- */

const favorites = new Set(loadFavorites());
const timeFmt = new Intl.DateTimeFormat('zh-CN', {
  timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false,
});
const dateFmt = new Intl.DateTimeFormat('zh-CN', {
  timeZone: TZ, month: '2-digit', day: '2-digit', weekday: 'short',
});
const shortFmt = new Intl.DateTimeFormat('zh-CN', {
  timeZone: TZ, month: '2-digit', day: '2-digit',
});
const weekFmt = new Intl.DateTimeFormat('zh-CN', {
  timeZone: TZ, weekday: 'short',
});
/** 日期与星期拆成两个 span：同一文本节点里 CSS 插不进词间距（「12/13周日」会挤成一团）。 */
function dayDateHtml(ms) {
  const d = new Date(ms);
  return `<span class="day-date">${esc(shortFmt.format(d))}<span class="day-week">${esc(weekFmt.format(d))}</span></span>`;
}
const keyFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
});

const $ = (id) => document.getElementById(id);

function loadFavorites() {
  try {
    const raw = JSON.parse(localStorage.getItem(FAV_KEY) ?? '[]');
    return Array.isArray(raw) ? raw.filter((item) => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function saveFavorites() {
  try {
    localStorage.setItem(FAV_KEY, JSON.stringify([...favorites]));
  } catch (e) {
    // 隐私模式 / 配额满时写失败：收藏偏好会悄无声息丢失。只在第一次失败时提示一次。
    if (!window.__cs2StoreWarned) {
      window.__cs2StoreWarned = true;
      showToast('浏览器未允许保存偏好，本次设置可能不会记住');
    }
  }
}

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[char]));
}

function normalizeName(value) {
  return String(value ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function formatUsd(value) {
  if (value == null) return '';
  return `$${Number(value).toLocaleString('en-US')}`;
}

/** 赛事等级配色：S 金 / A 紫 / B 蓝，兼容 S-Tier 这类写法。 */
function tierClass(tier) {
  const key = String(tier ?? '').trim().toUpperCase().charAt(0);
  return ['S', 'A', 'B'].includes(key) ? `tier-${key.toLowerCase()}` : '';
}


function regionKey(value) {
  const key = String(value ?? '').trim().toLowerCase();
  return REGION_ALIASES[key] ?? key;
}

function regionLabel(value) {
  if (!value) return '';
  return REGION_LABELS[String(value).toLowerCase()] ?? value;
}

/** 外链只允许 http/https：数据里的 pageUrl 直接来自抓取，不得直写 href（协议白名单）。 */
function safeLink(url) {
  const value = String(url ?? '').trim();
  return /^https?:\/\//i.test(value) ? value : '';
}

function hashPath(...parts) {
  return `#/${parts.map((part) => encodeURIComponent(part)).join('/')}`;
}

function teamAnchor(code, name, extraClass = '') {
  if (!code) return esc(name);
  const cls = extraClass ? `team-link ${extraClass}` : 'team-link';
  return `<a class="${cls}" href="${hashPath('team', code)}" title="${esc(name)}">${esc(name)}</a>`;
}

function teamLogoFor(code) {
  return store.schedule?.teams?.[code]?.logoPath ?? store.teams?.teams?.[code]?.logoPath ?? null;
}

function initials(name) {
  const parts = String(name ?? '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  // 占位队名「待定」的首字母徽标会把队名原样再写一遍：换成问号，队名已经说过一次了。
  if (parts.length === 1 && parts[0] === '待定') return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

/** 队伍 Logo：图片加载失败时自动回退为首字母徽标。 */
function teamLogo(url, name, className = 'team-logo') {
  const image = url
    ? `<img src="${esc(url)}" alt="" loading="lazy" decoding="async" onerror="this.remove()">`
    : '';
  return `<span class="${className}"><span class="logo-fallback">${esc(initials(name))}</span>${image}</span>`;
}

function dayKey(ms) {
  return keyFmt.format(new Date(ms));
}

function dayLabel(ms) {
  const now = Date.now();
  const key = dayKey(ms);
  if (key === dayKey(now)) return '今天';
  if (key === dayKey(now + 86400000)) return '明天';
  if (key === dayKey(now - 86400000)) return '昨天';
  return dateFmt.format(new Date(ms));
}

function matchWhen(match) {
  if (!match.startUtc) return '时间待定';
  return `${shortFmt.format(new Date(match.startUtc))} ${timeFmt.format(new Date(match.startUtc))}`;
}

function relativeLabel(match) {
  if (!match.startUtc) return '';
  const diff = Date.parse(match.startUtc) - Date.now();
  if (diff <= 0) return '';
  const minutes = Math.round(diff / 60000);
  if (minutes < 60) return `${minutes} 分钟后`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} 小时后`;
  return '';
}

/** 过去时间的相对表述：用于「最近一场」旁标注「8 天前」，而非只给绝对日期。 */
function relativePastLabel(ms) {
  if (!ms) return '';
  const diff = Date.now() - ms;
  if (diff <= 0) return '';
  const minutes = Math.round(diff / 60000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  return `${Math.floor(hours / 24)} 天前`;
}

/* ---------- 数据时效：页脚 / 空态 / 陈旧横幅共用同一套口径 ---------- */

const STALE_HOURS = 6;

/** 数据最后更新时间与陈旧判定；页脚、空态、横幅都从这里取，杜绝「6 小时」vs「47 小时」两套说法。 */
function dataUpdatedInfo() {
  const data = store.schedule;
  if (!data?.generatedAt) return null;
  const ms = Date.parse(data.generatedAt);
  if (!Number.isFinite(ms)) return null;
  const diffMs = Math.max(0, Date.now() - ms);
  const minutes = Math.round(diffMs / 60000);
  return {
    ms,
    minutes,
    hours: diffMs / 3600000,
    stale: diffMs > STALE_HOURS * 3600 * 1000,
    clock: `${shortFmt.format(new Date(ms))} ${timeFmt.format(new Date(ms))}`,
    dateShort: shortFmt.format(new Date(ms)),
    timeShort: timeFmt.format(new Date(ms)),
  };
}

/** 「约 47 小时前」形态的相对时长文案（不含「更新」二字，供多处拼接复用）。
 *  数据时效统一以「分钟 / 小时」表述（不复用「天」，与「数据最后更新：X（约 N 小时前）」口径一致）。 */
function ageText(info) {
  if (!info) return '未知';
  if (info.minutes < 1) return '刚刚';
  if (info.minutes < 60) return `${info.minutes} 分钟前`;
  return `${Math.floor(info.minutes / 60)} 小时前`;
}

/** 数据陈旧时给一条轻量提示（固定在屏幕底部，pointer-events:none 不挡交互）。
 *  约 9s 后自动淡出，避免长期盖住下方内容；每次数据重载 / 回到前台会重新给出。 */
let staleBannerTimer = 0;
function renderStaleBanner() {
  const el = $('stale-banner');
  if (!el) return;
  clearTimeout(staleBannerTimer);
  const info = dataUpdatedInfo();
  if (!info || !info.stale) {
    el.hidden = true;
    el.textContent = '';
    return;
  }
  el.hidden = false;
  el.textContent = `数据 ${ageText(info)}更新（可能过期）`;
  staleBannerTimer = setTimeout(() => { el.hidden = true; }, 9000);
}

/** 顶栏常驻时效微徽标：与页脚 / 空态 / 横幅共用 dataUpdatedInfo + ageText，杜绝两套口径。
 *  文案短「截至 12/20 14:25」，title 给全称（含来源授权）；新鲜中性、>6h 转琥珀（data-stale）。 */
function renderDataBadge() {
  const el = $('data-badge');
  if (!el) return;
  const info = dataUpdatedInfo();
  if (!info) {
    el.hidden = true;
    el.textContent = '';
    el.removeAttribute('title');
    return;
  }
  el.hidden = false;
  el.dataset.stale = info.stale ? '1' : '0';
  // 单段连续文本：窄屏只隐藏时间片（.db-time），避免出现「12/20 14:2512/20」这类重复。
  // 陈旧态追加极短可见说明「· 数据旧」（触屏无 hover，title 读不到）；≤360 改 ⚠ 图标防溢出。
  el.innerHTML = `截至 ${esc(info.dateShort)}<span class="db-time"> ${esc(info.timeShort)}</span>`
    + (info.stale ? '<span class="db-stale">· 数据旧</span>' : '');
  el.title = `数据最后更新 ${info.clock}（约 ${ageText(info)}）· 来源 Liquipedia（CC BY-SA）`;
}

function statusBadge(matchOrStatus) {
  const status = typeof matchOrStatus === 'string' ? matchOrStatus : matchOrStatus.status;
  const map = {
    upcoming: ['upcoming', '即将开始'],
    finished: ['finished', '已结束'],
    unknown: ['unknown', '待定'],
  };
  const [cls, text] = map[status] ?? map.unknown;
  return `<span class="badge ${cls}">${text}</span>`;
}

/** 队名占位「待定」与状态章同时出现时只保留队名占位：状态章不再把同一件事说第二遍。 */
function matchStatusBadge(match) {
  const placeholder = [match.team1?.name, match.team2?.name].includes('待定');
  return placeholder ? '' : statusBadge(match);
}

/** 地图半场提示：按首发方还原「上半 / 下半」。 */
function mapHalfHint(map) {
  const half = map.half;
  if (!half) return '';
  const { t1t, t1ct, t2t, t2ct } = half;
  if (t1t + t1ct + t2t + t2ct === 0) return '';
  if (map.firstSide === 'ct') {
    return `上半 ${t1ct}:${t2t} · 下半 ${t1t}:${t2ct}`;
  }
  if (map.firstSide === 't') {
    return `上半 ${t1t}:${t2ct} · 下半 ${t1ct}:${t2t}`;
  }
  return `T/CT ${t1t}+${t1ct} : ${t2t}+${t2ct}`;
}

function mapStatsUrl(map) {
  if (!map.stats) return null;
  return `https://www.hltv.org/?pageid=188&matchid=${encodeURIComponent(map.stats)}`;
}

function eventStatus(meta) {
  const today = keyFmt.format(new Date());
  if (!meta?.startDate || !meta?.endDate) return { key: 'unknown', label: '待定' };
  if (today < meta.startDate) return { key: 'upcoming', label: '未开始' };
  if (today > meta.endDate) return { key: 'finished', label: '已结束' };
  return { key: 'live', label: '进行中' };
}

function eventStatusChip(meta) {
  const status = eventStatus(meta);
  return `<span class="event-status ${status.key}">${status.label}</span>`;
}

function dateRange(meta) {
  if (!meta?.startDate && !meta?.endDate) return '日期待定';
  const start = (meta.startDate ?? '?').replace(/-/g, '.');
  const end = (meta.endDate ?? '?').replace(/-/g, '.');
  return `${start} – ${end}`;
}

/* ---------- 战绩 ---------- */

function recordFor(code) {
  const matches = (store.schedule?.matches ?? []).filter((match) => (
    match.status === 'finished'
    && (match.team1.code === code || match.team2.code === code)
  ));
  let wins = 0;
  let losses = 0;
  for (const match of matches) {
    if (match.winner == null) continue;
    const won = (match.winner === 0 && match.team1.code === code)
      || (match.winner === 1 && match.team2.code === code);
    if (won) wins += 1;
    else losses += 1;
  }
  return { wins, losses, total: matches.length };
}

function recentFor(code, limit = 5, excludeId = null) {
  return (store.schedule?.matches ?? [])
    .filter((match) => (
      match.status === 'finished'
      && match.id !== excludeId
      && (match.team1.code === code || match.team2.code === code)
    ))
    .sort((a, b) => (Date.parse(b.startUtc ?? 0) || 0) - (Date.parse(a.startUtc ?? 0) || 0))
    .slice(0, limit)
    .map((match) => {
      const isTeam1 = match.team1.code === code;
      // winner 为 null（判负未定/异常）时不算胜负，展示「—」而不是误标「负」。
      const won = match.winner == null
        ? null
        : ((match.winner === 0 && isTeam1) || (match.winner === 1 && !isTeam1));
      return {
        id: match.id,
        ms: match.startUtc ? Date.parse(match.startUtc) : null,
        opponent: isTeam1 ? match.team2.name : match.team1.name,
        own: isTeam1 ? match.score1 : match.score2,
        other: isTeam1 ? match.score2 : match.score1,
        won,
        walkover: match.walkover,
      };
    });
}

/** 近期战绩条目的结果字段：剧透模式下比分/胜负替换为中性占位并去掉 win/loss 类。 */
function recentResultParts(item) {
  const hidden = spoilersHidden();
  return {
    cls: hidden || item.won == null ? '' : item.won ? 'win' : 'loss',
    score: hidden ? '–:–' : `${item.own}:${item.other}`,
    result: hidden ? '–' : item.won == null ? '—' : item.won ? '胜' : '负',
  };
}

function findTeam(code) {
  if (!code) return null;
  const teams = store.teams?.teams ?? {};
  // 直接属性访问会让 #/team/__proto__ 命中原型链，必须用 hasOwn。
  if (Object.hasOwn(teams, code)) return teams[code];
  const target = normalizeName(code);
  return Object.values(teams)
    .find((team) => normalizeName(team.code) === target || normalizeName(team.name) === target) ?? null;
}

function standingRowsFor(code) {
  const result = [];
  for (const event of Object.values(store.events?.tournaments ?? {})) {
    for (const stage of event.stages ?? []) {
      const row = stage.standings?.rows?.find((item) => item.code === code);
      if (row) result.push({ event, stage, row });
    }
  }
  return result;
}

/* ---------- 赛程镜头 ---------- */

/** 当前时间窗；「全部」返回 null 表示不按日期过滤。 */
function scheduleWindow() {
  if (state.range === 'all') return null;
  const preset = RANGE_PRESETS[state.range] ?? RANGE_PRESETS[3];
  const now = Date.now();
  return {
    start: dayKey(now - preset.past * 86400000),
    end: dayKey(now + preset.future * 86400000),
  };
}

function inScheduleWindow(match, window) {
  if (!window) return true;
  if (!match.startUtc) return true;
  const key = dayKey(Date.parse(match.startUtc));
  return key >= window.start && key <= window.end;
}

function matchesFilter(match) {
  if (state.tournament && match.tournamentId !== state.tournament) return false;
  if (state.team && match.team1.code !== state.team && match.team2.code !== state.team) return false;
  if (state.favOnly && !favorites.has(match.team1.code) && !favorites.has(match.team2.code)) return false;
  if (state.query) {
    const haystack = [
      match.team1.name, match.team2.name, match.tournamentName, match.stage,
    ].join(' ').toLowerCase();
    if (!haystack.includes(state.query.toLowerCase())) return false;
  }
  return true;
}

function sortMatches(matches) {
  const rank = { upcoming: 0, unknown: 1, finished: 2 };
  return [...matches].sort((a, b) => {
    if (rank[a.status] !== rank[b.status]) return rank[a.status] - rank[b.status];
    if (a.status === 'finished') {
      return (Date.parse(b.startUtc ?? 0) || 0) - (Date.parse(a.startUtc ?? 0) || 0);
    }
    if (a.status === 'upcoming') {
      return (Date.parse(a.startUtc ?? 0) || 0) - (Date.parse(b.startUtc ?? 0) || 0);
    }
    return 0;
  });
}

function updateStatusTabs(matches) {
  const counts = { all: matches.length, upcoming: 0, finished: 0, unknown: 0 };
  for (const match of matches) counts[match.status] = (counts[match.status] ?? 0) + 1;
  document.querySelectorAll('.status-tab').forEach((tab) => {
    const key = tab.dataset.status;
    const count = tab.querySelector('.tab-count');
    if (count) count.textContent = counts[key] ?? 0;
    const on = key === state.status;
    tab.setAttribute('aria-selected', String(on));
    // roving tabindex（APG）：组内只留 1 个 Tab 站点。
    tab.tabIndex = on ? 0 : -1;
  });
}

function matchDayKey(match) {
  return match.startUtc ? dayKey(Date.parse(match.startUtc)) : 'tbd';
}

/** 未来日期升序在前，历史日期降序在后，待定垫底。 */
function groupMatches(matches) {
  const today = dayKey(Date.now());
  const groups = new Map();
  for (const match of matches) {
    const key = matchDayKey(match);
    if (!groups.has(key)) groups.set(key, { key, matches: [] });
    groups.get(key).matches.push(match);
  }
  const list = [...groups.values()];
  list.sort((a, b) => {
    if (a.key === 'tbd') return 1;
    if (b.key === 'tbd') return -1;
    const aFuture = a.key >= today;
    const bFuture = b.key >= today;
    if (aFuture !== bFuture) return aFuture ? -1 : 1;
    return aFuture ? a.key.localeCompare(b.key) : b.key.localeCompare(a.key);
  });
  const rank = { upcoming: 0, unknown: 1, finished: 2 };
  for (const group of list) {
    group.matches.sort((a, b) => {
      if (rank[a.status] !== rank[b.status]) return rank[a.status] - rank[b.status];
      return (a.startUtc ? Date.parse(a.startUtc) : Infinity) - (b.startUtc ? Date.parse(b.startUtc) : Infinity);
    });
  }
  return list;
}

/** 单场比赛的记分牌行：8 列网格，胜方亮底条，等级色块在左缘。 */
function matchCard(match) {
  const fav = favorites.has(match.team1.code) || favorites.has(match.team2.code);
  const hidden = spoilersHidden();
  const tier = match.tier ? `<span class="tier ${tierClass(match.tier)} mr-tier">${esc(match.tier)}</span>` : '';
  const stage = [match.stage, match.round ? `第 ${match.round} 轮` : ''].filter(Boolean).join(' · ');
  const rel = relativeLabel(match);
  const time = match.startUtc
    ? `<span class="mr-clock">${timeFmt.format(new Date(match.startUtc))}</span>`
    : '<span class="mr-clock uncertain">待定</span>';
  const bo = match.bestOf ? `<span class="mr-bo">BO${match.bestOf}</span>` : '';
  let series;
  if (match.status === 'finished' && hidden) {
    // 中立占位保持比分区宽度与行高不变，且不输出胜方类与比分数字。
    series = '<span class="mr-s">–</span><span class="mr-colon">:</span><span class="mr-s">–</span>';
  } else if (match.status === 'finished') {
    series = `<span class="mr-s${match.winner === 0 ? ' win' : ''}">${match.score1}</span><span class="mr-colon">:</span><span class="mr-s${match.winner === 1 ? ' win' : ''}">${match.score2}</span>`;
  } else if (match.status === 'upcoming' && match.startUtc) {
    // 未开赛：比分列放「倒计时 / 开赛时间」，给记分牌一个主信息锚点，而不是一个灰色 VS。
    const countdown = relativeLabel(match) || timeFmt.format(new Date(match.startUtc));
    series = `<span class="mr-countdown" title="开赛时间 ${esc(matchWhen(match))}">${esc(countdown)}</span>`;
  } else {
    series = '<span class="mr-vs">VS</span>';
  }
  const maps = match.maps.length
    ? match.maps.map((map) => {
      if (hidden) {
        // 与显示态同构的占位（地图芯片 + 半场折叠），宽度与行高不变；比分、胜方类与 title 提示不输出。
        return `<span class="map-chip">${esc(map.name || '地图')} –:–</span><details class="map-half"><summary>半场</summary><span class="map-half-val">已隐藏</span></details>`;
      }
      const cls = map.score1 > map.score2 ? 'win1' : map.score2 > map.score1 ? 'win2' : '';
      const hint = mapHalfHint(map);
      const label = `${esc(map.name || '地图')} ${map.score1}:${map.score2}`;
      // 可点芯片：常驻右上外链角标，触屏也能看出哪张图有单图数据。
      const chip = map.stats
        ? `<a class="map-chip ${cls} has-link" href="${mapStatsUrl(map)}" target="_blank" rel="noopener"${hint ? ` title="${esc(hint)}"` : ''}>${label}<span class="chip-ext" aria-hidden="true">↗</span><span class="sr-only">（在 HLTV 查看单图选手数据）</span></a>`
        : `<span class="map-chip ${cls}">${label}</span>`;
      // 半场比分不再只挂在 title 上：可展开行内详情，触屏可读。
      const half = hint
        ? `<details class="map-half"><summary>半场</summary><span class="map-half-val">${esc(hint)}</span></details>`
        : '';
      return chip + half;
    }).join('')
    : '';
  const walkover = match.walkover ? '<span class="badge walkover">弃权</span>' : '';
  // 备注可能写出「forfeit map 2 at score 3-2」等结果；剧透模式下保留折叠位但内容替换为占位。
  const comment = match.comment
    ? `<details class="mr-comment-details"><summary>备注</summary><span class="mr-comment">${hidden ? '已隐藏' : esc(match.comment)}</span></details>`
    : '';
  const d1 = !hidden && match.status === 'finished' && match.winner != null ? (match.winner === 0 ? 'win' : 'lose') : '';
  const d2 = !hidden && match.status === 'finished' && match.winner != null ? (match.winner === 1 ? 'win' : 'lose') : '';

  return `
    <article class="match-row${fav ? ' is-fav' : ''}${match.status === 'finished' ? ' is-finished' : ''}"
      data-match-id="${esc(match.id)}"
      data-team-codes="${esc(match.team1.code)} ${esc(match.team2.code)}">
      <a class="mr-detail" href="${hashPath('match', match.id)}" aria-label="查看比赛详情">›</a>
      <div class="mr-time">${time}${rel && match.status !== 'upcoming' ? `<span class="mr-rel">${rel}</span>` : ''}</div>
      ${matchSide(match.team1, 'left', d1)}
      <div class="mr-series">${series}</div>
      ${matchSide(match.team2, 'right', d2)}
      ${tier}
      <div class="mr-meta">
        <div class="mr-event">${bo}<span class="event-name">${esc(match.tournamentName)}</span>${stage ? `<span class="event-stage">· ${esc(stage)}</span>` : ''}</div>
        <div class="mr-maps">${maps}${comment}</div>
        <div class="mr-badges">${walkover}${matchStatusBadge(match)}</div>
      </div>
    </article>`;
}

/** 5E 风格的对阵侧：左队右对齐、右队左对齐，围绕中间比分。 */
function matchSide(team, align, result = '') {
  const fav = favorites.has(team.code);
  const logo = store.schedule?.teams?.[team.code]?.logoPath;
  // 收藏状态不只靠颜色：实心星 vs 空心星 + 外框，灰度下也能分辨。
  const star = `<button class="fav-btn" type="button" data-code="${esc(team.code)}" data-team-name="${esc(team.name)}"
      aria-pressed="${fav}" aria-label="${fav ? '取消关注' : '关注'} ${esc(team.name)}">${fav ? '★' : '☆'}</button>`;
  // 队名是真链接：可中键 / 新标签页 / 复制链接；与仓内 teamAnchor 同形。
  const name = teamAnchor(team.code, team.name, 'mr-name');
  // 两侧统一 logo → 队名 → 星标：Tab 顺序 = 视觉顺序（桌面左侧 row-reverse 镜像）。
  const inner = `${teamLogo(logo, team.name)}${name}${star}`;
  const cls = `mr-side ${align}${result ? ` is-${result}` : ''}`;
  return `<div class="${cls}">${inner}</div>`;
}

function groupsHtml(groups) {
  return groups.map((group) => {
    const first = group.matches.find((match) => match.startUtc);
    let title;
    let date = '';
    let barLabel;
    if (group.key === 'tbd' || !first) {
      title = '时间待定';
      barLabel = `时间待定 · ${group.matches.length} 场`;
    } else {
      const ms = Date.parse(first.startUtc);
      title = dayLabel(ms);
      if (['今天', '明天', '昨天'].includes(title)) date = dayDateHtml(ms);
      // 浮层文案：相对日（今天/明天/昨天）补上具体日期，其余用「M/D 周X」并留一个词间距。
      const dayText = ['今天', '明天', '昨天'].includes(title)
        ? `${title} ${shortFmt.format(new Date(ms))}`
        : `${shortFmt.format(new Date(ms))} ${weekFmt.format(new Date(ms))}`;
      barLabel = `${dayText} · ${group.matches.length} 场`;
    }
    return `
      <section class="day-group" data-datebar-label="${esc(barLabel)}">
        <h2 class="day-header"><span class="day-title">${esc(title)}</span>
          ${date}
          <span class="day-count">${group.matches.length} 场</span>
        </h2>
        <div class="match-rows">${group.matches.map(matchCard).join('')}</div>
      </section>`;
  }).join('');
}

/** 未结束在前、已结束在后，中间插入更大的分隔条。 */
function renderMatchGroups(groups, finishedGroups = []) {
  const chunks = [];
  if (groups.length) chunks.push(groupsHtml(groups));
  if (finishedGroups.length) {
    if (groups.length) chunks.push('<div class="list-divider" role="separator"><span>已结束的比赛</span></div>');
    chunks.push(groupsHtml(finishedGroups));
  }
  $('match-list').innerHTML = chunks.join('');
}

function renderNext(matches) {
  const now = Date.now();
  const box = $('next');
  box.className = 'next-match';
  const eventMetaFor = (match) => (store.schedule?.tournaments ?? []).find((item) => item.id === match.tournamentId);
  const isLiveMatch = (match) => match.status === 'live' || eventStatus(eventMetaFor(match))?.key === 'live';
  // LIVE 优先：赛事进行中且尚未结束的场次，其次才是未来最近的 upcoming。
  const live = matches.find((match) => match.status !== 'finished' && isLiveMatch(match));
  const next = live ?? matches
    // 数据可能陈旧：状态仍标 upcoming 但开赛时间已过的场次不能当“下一场”。
    .filter((match) => match.status === 'upcoming' && match.startUtc && Date.parse(match.startUtc) >= now)
    .sort((a, b) => Date.parse(a.startUtc) - Date.parse(b.startUtc))[0];
  if (!next) {
    // 无未开始比赛时不静默消失：退化为「最近一场已结束」的锚点说明，顶部始终有主信息。
    const latest = matches
      .filter((match) => match.status === 'finished' && match.startUtc)
      .sort((a, b) => Date.parse(b.startUtc) - Date.parse(a.startUtc))[0];
    if (!latest) {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    const relPast = relativePastLabel(Date.parse(latest.startUtc));
    box.innerHTML = `
      <span class="next-label">最近一场</span>
      <span class="next-teams">${esc(latest.team1.name)} <span class="dim">vs</span> ${esc(latest.team2.name)}</span>
      <span class="next-time">${esc(dayLabel(Date.parse(latest.startUtc)))} ${timeFmt.format(new Date(latest.startUtc))}${relPast ? ` · ${esc(relPast)}` : ''}</span>`;
    return;
  }
  const liveNow = isLiveMatch(next);
  const countdown = relativeLabel(next);
  const logo1 = teamLogo(teamLogoFor(next.team1.code), next.team1.name, 'next-logo');
  const logo2 = teamLogo(teamLogoFor(next.team2.code), next.team2.name, 'next-logo');
  box.hidden = false;
  box.className = `next-match${liveNow ? ' next-live' : ''}`;
  box.innerHTML = `
    <span class="next-label">${liveNow ? '<span class="live-dot" aria-hidden="true"></span>LIVE' : 'NEXT'}</span>
    <span class="next-teams">${logo1}${esc(next.team1.name)} <span class="dim">vs</span> ${logo2}${esc(next.team2.name)}</span>
    <span class="next-time">${next.startUtc ? `${esc(dayLabel(Date.parse(next.startUtc)))} ${timeFmt.format(new Date(next.startUtc))}${countdown ? ` · ${esc(countdown)}` : ''}` : '时间待定'}</span>
    <a class="next-link" href="${hashPath('match', next.id)}" aria-label="查看比赛详情"><span class="next-link-text">查看</span> →</a>`;
}

function renderScopeNote(window, count) {
  const tail = ` · 北京时间 · 共 ${count} 场`;
  if (!window) {
    $('scope-note').textContent = `显示全部已登记赛事${tail}`;
    return;
  }
  const label = (key) => `${key.slice(5, 7)}/${key.slice(8, 10)}`;
  $('scope-note').textContent = `${label(window.start)}–${label(window.end)}${tail}`;
}

let lastResultAnnounceSig = '';
/** 筛选 / 搜索 / 状态页签变化后播报结果数（WCAG 4.1.3）：复用已有路由播报区 #resultLive。
 *  只在「条件变了」时写，首屏不念；同条件重渲染（关注切换、显示更多）不重复播报。 */
function announceResultSet(count) {
  const window = scheduleWindow();
  const sig = [state.query, state.tournament, state.team, state.status, window?.start ?? '', window?.end ?? ''].join('|');
  if (sig === lastResultAnnounceSig) return;
  const firstRender = !lastResultAnnounceSig;
  lastResultAnnounceSig = sig;
  if (firstRender) return;
  announce(count === 0 ? '没有符合条件的比赛' : `共 ${count} 场`);
}

function renderSchedule() {
  const data = store.schedule;
  if (!data) return;
  const window = scheduleWindow();
  const filtered = (data.matches ?? []).filter((match) => (
    matchesFilter(match) && inScheduleWindow(match, window)
  ));
  updateStatusTabs(filtered);
  renderScopeNote(window, filtered.length);
  renderNext(filtered);

  const scoped = state.status === 'all'
    ? filtered
    : filtered.filter((match) => match.status === state.status);
  const finished = sortMatches(scoped.filter((match) => match.status === 'finished'));
  const active = sortMatches(scoped.filter((match) => match.status !== 'finished'));
  const paged = state.status === 'all' || state.status === 'finished';
  const shownFinished = finished.slice(0, paged ? state.finishedLimit : finished.length);
  const visible = [...active, ...shownFinished];
  announceResultSet(visible.length);

  const hadFocus = $('match-list').contains(document.activeElement);
  renderMatchGroups(groupMatches(active), groupMatches(shownFinished));

  const more = $('more-finished');
  more.hidden = !paged || finished.length <= state.finishedLimit;
  more.textContent = `显示更多（还有 ${Math.max(0, finished.length - state.finishedLimit)} 场）`;

  // 收起态「筛选」显示已启用的条件数（状态可见）。
  const nFilter = [state.query, state.tournament, state.team].filter(Boolean).length;
  const ft = $('filter-toggle');
  ft.textContent = nFilter ? `筛选 ${nFilter}` : '筛选';
  ft.setAttribute('aria-label', nFilter ? `筛选，已启用 ${nFilter} 项条件` : '筛选');
  // 重绘冲掉焦点元素时（取消关注 / 显示更多后按钮消失）焦点回到视图容器。
  if (hadFocus) $('view-schedule').focus({ preventScroll: true });

  if (visible.length === 0) {
    renderEmptyState();
  } else {
    $('empty').hidden = true;
    $('empty').innerHTML = '';
  }
  // 内容重渲染后，浮层文案/显隐可能需要跟着刷新（保持滚动位置时立即重算）。
  if (typeof updateDatebar === 'function') updateDatebar();
}

/** 空态按「为什么是 0」分支：关注为空 / 状态筛选 / 搜索赛事队伍筛选 / 范围无比赛。
 *  「范围无比赛」分支会先判数据时效：数据未覆盖当前时间窗时归因到数据，而不是默认「这段时间没比赛」。 */
function renderEmptyState() {
  const box = $('empty');
  const data = store.schedule;
  const matches = data?.matches ?? [];
  const hasFilter = Boolean(state.query || state.tournament || state.team);

  let title;
  let text;
  if (state.favOnly && favorites.size === 0) {
    title = '还没有关注的队伍';
    text = '关注镜头只显示你关注的队伍。先去战队列表关注，或查看全部赛程。';
  } else if (state.status !== 'all') {
    const label = state.status === 'upcoming' ? '未开始' : state.status === 'finished' ? '已结束' : '待定';
    title = state.status === 'upcoming' ? '数据里没有未开始的比赛' : `没有「${label}」的比赛`;
    text = state.status === 'upcoming'
      ? '当前时间范围内没有未开始的比赛，数据中暂无 upcoming 场次。'
      : `当前筛选下没有${label}的比赛。`;
  } else if (hasFilter) {
    title = '没有符合筛选的比赛';
    text = '当前搜索 / 赛事 / 队伍筛选下没有比赛。清空筛选并切到「全部」即可恢复完整赛程。';
  } else {
    // 先判数据时效：数据末次更新日早于当前时间窗起点时，「0 场」是「没采集到」而非「真没比赛」，
    // 文案归因到数据本身，避免把「数据没覆盖」误说成「这段时间没比赛」。时效信息复用 dataUpdatedInfo/ageText。
    const win = scheduleWindow();
    const info = dataUpdatedInfo();
    const dataCoversWindow = !win || !info || dayKey(info.ms) >= win.start;
    if (!dataCoversWindow) {
      title = `数据只更新到 ${info.dateShort}`;
      text = `这段时间的比赛还没采集到（数据 ${ageText(info)}更新）。可以查看全部已登记比赛，或放宽时间范围。`;
    } else {
      title = '这个时间范围内还没有比赛';
      text = '放宽时间范围，或点下方按钮查看全部已登记的比赛。';
    }
  }
  const total = matches.length;
  const actionText = total ? `查看全部 ${total} 场` : '清空全部筛选并切到全部';
  box.innerHTML = `
    <p class="empty-title">${esc(title)}</p>
    <p class="empty-hint-text">${esc(text)}</p>
    <button class="empty-action" type="button" data-empty-action="show-all">${esc(actionText)}</button>`;
  box.hidden = false;
}

/** 空态统一下一步：清空全部筛选并切到「全部」范围，点一次必有结果（数据里有比赛时）。 */
function clearAllAndShowAll() {
  state.query = '';
  state.tournament = '';
  state.team = '';
  state.status = 'all';
  state.range = 'all';
  state.finishedLimit = FINISHED_PAGE;
  const search = $('search');
  if (search) search.value = '';
  const tSel = $('tournament');
  if (tSel) tSel.value = '';
  const teamSel = $('team');
  if (teamSel) teamSel.value = '';
  document.querySelectorAll('[data-range]').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(btn.dataset.range === 'all'));
  });
  setSearchClear('search-clear', search);
  if (state.favOnly) {
    // 退出关注镜头并带上「全部」范围，避免回落到默认 3 天窗口仍是空。
    showToast('已清空筛选，显示全部赛程');
    location.hash = '#/?range=all';
    return;
  }
  updateUrl();
  renderSchedule();
  refreshEventPanel();
  showToast('已清空筛选，显示全部赛程');
}

function buildOptions(data) {
  const tournament = $('tournament');
  const currentTournament = tournament.value;
  tournament.innerHTML = '<option value="">全部赛事</option>'
    + data.tournaments.map((item) => `<option value="${esc(item.id)}">${esc(item.name)}</option>`).join('');
  tournament.value = data.tournaments.some((item) => item.id === currentTournament) ? currentTournament : '';
  // select 可能被重置为“全部”，state 必须跟着走，否则旧 id 会一直过滤掉全部比赛。
  state.tournament = tournament.value;

  const team = $('team');
  const currentTeam = team.value;
  const teams = Object.entries(data.teams ?? {})
    .map(([code, value]) => ({ code, name: value.name }))
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  team.innerHTML = '<option value="">全部队伍</option>'
    + teams.map((item) => `<option value="${esc(item.code)}">${esc(item.name)}</option>`).join('');
  team.value = teams.some((item) => item.code === currentTeam) ? currentTeam : '';
  state.team = team.value;
}

function renderUpdated(fresh = false) {
  const info = dataUpdatedInfo();
  if (!info) {
    renderStaleBanner();
    renderDataBadge();
    return;
  }
  const node = $('updated');
  if (fresh) {
    // 用户点「刷新」后必有明确反馈：已是最新 + 数据时间。
    node.dataset.stale = '0';
    node.textContent = `已是最新（数据时间 ${info.clock}）`;
    renderStaleBanner();
    renderDataBadge();
    return;
  }
  node.dataset.stale = info.stale ? '1' : '0';
  // 统一口径：绝对时间 + 相对时长，陈旧时补「可能已过期」，与空态、横幅一致。
  node.textContent = `最后更新：${info.clock}（约 ${ageText(info)}）${info.stale ? '（可能已过期）' : ''}`;
  renderStaleBanner();
  renderDataBadge();
}

/* ---------- 赛程镜头内嵌的赛事详情面板 ---------- */


async function refreshEventPanel() {
  const panel = $('event-panel');
  if (!state.tournament) {
    panel.hidden = true;
    panel.innerHTML = '';
    return;
  }
  panel.hidden = false;
  panel.innerHTML = '<p class="panel-loading">正在载入赛事详情…</p>';
  try {
    const events = await ensureEvents();
    const event = events.tournaments?.[state.tournament];
    if (!event) {
      panel.hidden = true;
      return;
    }
    renderEventPanel(event);
  } catch (error) {
    panel.innerHTML = `<p class="error">赛事详情加载失败：${esc(error.message)}</p>`;
  }
}

function renderEventPanel(event) {
  const panel = $('event-panel');
  const meta = event.meta ?? {};
  const status = eventStatus(meta);
  const statusChip = `<span class="event-status ${status.key}">${status.label}</span>`;
  const facts = [];
  if (meta.organizer) facts.push(['主办', meta.organizer]);
  if (meta.type) {
    facts.push(['形式', meta.type === 'Offline' ? '线下' : meta.type === 'Online' ? '线上' : meta.type]);
  }
  if (meta.prizePoolUsd != null) facts.push(['总奖金', formatUsd(meta.prizePoolUsd)]);
  if (meta.teamNumber) facts.push(['队伍', `${meta.teamNumber} 支`]);
  if (meta.startDate || meta.endDate) facts.push(['日期', `${meta.startDate ?? '?'} → ${meta.endDate ?? '?'}`]);
  const place = [meta.city, meta.country].filter(Boolean).join('、');
  if (place) facts.push(['地点', place]);
  if (meta.venue) facts.push(['场馆', meta.venue]);
  if (meta.publisherTier) facts.push(['级别', meta.publisherTier]);

  const factsHtml = facts.map(([label, value]) =>
    `<div class="fact"><span class="fact-label">${esc(label)}</span><span class="fact-value">${esc(value)}</span></div>`).join('');

  const mapPool = (event.mapPool ?? []).length
    ? `<div class="map-pool"><span class="fact-label">地图池</span>${event.mapPool.map((map) => `<span class="map-chip">${esc(map)}</span>`).join('')}</div>`
    : '';

  const withLogo = (event.participants ?? []).filter((team) => team.logoPath);
  const shownLogos = withLogo.slice(0, 24);
  const logoStrip = shownLogos.length
    ? `<div class="team-strip">
        <span class="fact-label">参赛队伍</span>
        <div class="team-strip-logos">
          ${shownLogos.map((team) => `<button class="strip-item" type="button"
            data-open-team="${esc(team.code ?? '')}" data-team-name="${esc(team.name)}"
            title="${esc(team.name)}" aria-label="查看 ${esc(team.name)}">${teamLogo(team.logoPath, team.name, 'strip-logo')}</button>`).join('')}
          ${withLogo.length > shownLogos.length ? `<span class="strip-more">+${withLogo.length - shownLogos.length}</span>` : ''}
        </div>
      </div>`
    : '';

  const prize = event.prizes?.slots?.length
    ? `<details class="prize-box"><summary>奖金分配${event.prizes.consistent === false ? '（估算）' : ''}</summary>
        <div class="table-wrap"><table class="prize-table">
          <thead><tr><th>名次</th><th>奖金</th><th>队伍数</th></tr></thead>
          <tbody>${event.prizes.slots.map((slot) => `
            <tr><td>${esc(slot.place)}</td><td>${formatUsd(slot.usd)}</td><td>${slot.count}</td></tr>
          `).join('')}</tbody>
        </table></div>
      </details>`
    : '';

  panel.innerHTML = `
    <div class="event-head">
      <div class="event-title-line">
        <h2>${esc(event.name)}</h2>
        ${statusChip}
        ${event.tier ? `<span class="tier ${tierClass(event.tier)}">${esc(event.tier)} 级</span>` : ''}
        ${meta.publisherTier ? `<span class="tag">${esc(meta.publisherTier)}</span>` : ''}
        <a class="event-open-link" href="${hashPath('event', event.id)}">打开赛事档案 →</a>
      </div>
      <div class="event-facts">${factsHtml}</div>
      ${mapPool}
      ${logoStrip}
    </div>
    ${prize}`;
}

/* ---------- 赛事列表 / 赛事档案 ---------- */

async function renderEventsView() {
  const grid = $('event-grid');
  // 卡片所需字段 events.json 全都有，不再并行下载整份 schedule.json。
  const events = await ensureEvents();
  const tournaments = Object.values(events.tournaments ?? {});
  $('events-status').textContent = tournaments.length ? `共 ${tournaments.length} 项已登记赛事` : '';
  if (tournaments.length === 0) {
    grid.innerHTML = `<div class="empty-state wide-empty">
      <p class="empty-title">暂无已登记赛事</p>
      <p class="empty-hint-text">赛事数据尚未生成或抓取失败，稍后可重新获取。</p>
      <button class="empty-action" type="button" data-empty-action="reload">重新获取数据</button>
    </div>`;
    return;
  }
  grid.innerHTML = tournaments.map((event) => {
    const meta = event.meta ?? event;
    const status = eventStatus(meta);
    const participants = event.participants ?? [];
    const logos = participants.filter((team) => team.logoPath).slice(0, 12);
    return `
      <a class="event-card" href="${hashPath('event', event.id)}">
        <div class="event-card-head">
          <span class="event-status ${status.key}">${status.label}</span>
          ${event.tier ? `<span class="tier ${tierClass(event.tier)}">${esc(event.tier)} 级</span>` : ''}
        </div>
        <h2>${esc(event.name)}</h2>
        <p class="event-card-dates">${esc(dateRange(meta))}</p>
        <div class="event-card-facts">
          <span>${esc([meta.city, meta.country].filter(Boolean).join('、') || '地点待定')}</span>
          <span>${meta.prizePoolUsd != null ? formatUsd(meta.prizePoolUsd) : '奖金待定'}</span>
          <span>${meta.teamNumber ? `${meta.teamNumber} 支队伍` : '队伍待定'}</span>
        </div>
        <div class="event-card-logos">
          ${logos.map((team) => teamLogo(team.logoPath, team.name, 'event-card-logo')).join('')}
          ${participants.length > logos.length ? `<span class="strip-more">+${participants.length - logos.length}</span>` : ''}
        </div>
        <span class="event-card-more">查看赛事 →</span>
      </a>`;
  }).join('');
}

function fact(label, value) {
  if (!value) return '';
  return `<div class="fact"><span class="fact-label">${esc(label)}</span><span class="fact-value">${esc(value)}</span></div>`;
}

function renderEventHero(event, summary, id) {
  const meta = event.meta ?? summary;
  $('event-hero').innerHTML = `
    ${backBarHtml('event', id ?? event.id ?? '')}
    <section class="event-panel">
      <div class="event-head">
        <div class="event-title-line">
          <h2 class="view-title">${esc(event.name)}</h2>
          ${eventStatusChip(meta)}
          ${event.tier ? `<span class="tier ${tierClass(event.tier)}">${esc(event.tier)} 级</span>` : ''}
          ${meta.publisherTier ? `<span class="tag">${esc(meta.publisherTier)}</span>` : ''}
        </div>
        <div class="event-facts">
          ${fact('日期', dateRange(meta))}
          ${fact('地点', [meta.city, meta.country].filter(Boolean).join('、') || '待定')}
          ${meta.venue ? fact('场馆', meta.venue) : ''}
          ${meta.organizer ? fact('主办', meta.organizer) : ''}
          ${meta.prizePoolUsd != null ? fact('总奖金', formatUsd(meta.prizePoolUsd)) : ''}
          ${meta.teamNumber ? fact('队伍', `${meta.teamNumber} 支`) : ''}
        </div>
        ${(event.mapPool ?? []).length ? `<div class="map-pool"><span class="fact-label">地图池</span>${event.mapPool.map((map) => `<span class="map-chip">${esc(map)}</span>`).join('')}</div>` : ''}
        ${teamStrip(event.participants)}
        <div class="hero-actions">
          ${safeLink(`https://liquipedia.net/counterstrike/${encodeURI(event.eventPage ?? '')}`)
            ? `<a class="ghost-btn" href="${esc(`https://liquipedia.net/counterstrike/${encodeURI(event.eventPage ?? '')}`)}" target="_blank" rel="noopener">在 Liquipedia 查看</a>` : ''}
        </div>
      </div>
    </section>`;
}

function teamStrip(participants, limit = 24) {
  const withLogo = (participants ?? []).filter((team) => team.logoPath);
  if (withLogo.length === 0) return '';
  const shown = withLogo.slice(0, limit);
  return `
    <div class="team-strip">
      <span class="fact-label">参赛队伍</span>
      <div class="team-strip-logos">
        ${shown.map((team) => `<a class="strip-item" href="${hashPath('team', team.code ?? '')}"
          title="${esc(team.name)}" aria-label="查看 ${esc(team.name)}">${teamLogo(team.logoPath, team.name, 'strip-logo')}</a>`).join('')}
        ${withLogo.length > shown.length ? `<span class="strip-more">+${withLogo.length - shown.length}</span>` : ''}
      </div>
    </div>`;
}

function stageTabs(stages, activeIndex) {
  if (stages.length <= 1) return '';
  return `<div class="stage-tabs">${stages.map((stage, index) => `
    <button class="chip-btn${index === activeIndex ? ' active' : ''}" type="button" data-stage="${index}"
      aria-pressed="${index === activeIndex}">${esc(stage.name)}</button>`).join('')}</div>`;
}

function renderStandingsTable(stage) {
  const hidden = spoilersHidden();
  const source = stage?.standings?.rows ?? [];
  if (source.length === 0) return '<p class="muted">该阶段暂无已结束的比赛。</p>';
  // 剧透模式下按队名重排，避免原始排名顺序泄露晋级/淘汰关系。
  const rows = hidden
    ? [...source].sort((a, b) => String(a.name ?? '').localeCompare(String(b.name ?? ''), 'zh-CN'))
    : source;
  return `
    <div class="table-wrap"><table class="standings-table">
      <thead><tr><th>#</th><th>队伍</th><th>胜-负</th><th>地图</th><th>状态</th></tr></thead>
      <tbody>${rows.map((row) => {
    const cls = row.status === '晋级' ? 'advance' : row.status === '淘汰' ? 'out' : 'pending';
    return `<tr>
        <td class="rank">${hidden ? '–' : row.rank}</td>
        <td class="standings-team">${teamAnchor(row.code, row.name)}</td>
        <td class="record">${hidden ? '–' : `${row.wins}-${row.losses}`}</td>
        <td class="maptally">${hidden ? '–' : `${row.mapWins}-${row.mapLosses}`}</td>
        <td><span class="status-chip ${hidden ? 'pending' : cls}">${hidden ? '–' : esc(row.status)}</span></td>
      </tr>`;
  }).join('')}</tbody>
    </table></div>
    <p class="note">依据已结束比赛自动统计（${stage.standings.winsNeeded} 胜晋级），非官方排名。</p>`;
}

function renderBracket(stage) {
  const bracket = stage?.bracket;
  if (!bracket) return '<p class="muted">暂无淘汰赛对阵。</p>';
  const hidden = spoilersHidden();
  return `<div class="bracket-scroll"><div class="bracket">${bracket.rounds.map((round) => `
    <div class="bracket-col">
      <h4 class="bracket-round">${esc(round.name)}</h4>
      <div class="bracket-matches">
        ${round.matches.map((match) => {
    const finished = match.finished || match.winner != null;
    const when = match.date?.startUtc
      ? `${dayLabel(match.date.startUtc)} ${timeFmt.format(new Date(match.date.startUtc))}`
      : '时间待定';
    const hltv = match.hltv
      ? `<a href="https://www.hltv.org/matches/${encodeURIComponent(match.hltv)}" target="_blank" rel="noopener">HLTV</a>`
      : '';
    return `<div class="bracket-match">
          <div class="bracket-side${!hidden && match.winner === 0 ? ' win' : ''}"><span>${esc(match.team1Name)}</span><span class="bracket-score">${!hidden && finished ? match.score1 : '–'}</span></div>
          <div class="bracket-side${!hidden && match.winner === 1 ? ' win' : ''}"><span>${esc(match.team2Name)}</span><span class="bracket-score">${!hidden && finished ? match.score2 : '–'}</span></div>
          <div class="bracket-meta">${esc(when)}${match.bestOf ? ` · BO${match.bestOf}` : ''} ${hltv}</div>
        </div>`;
  }).join('')}
      </div>
    </div>`).join('')}</div></div>`;
}

function renderPrizes(prizes) {
  if (!prizes?.slots?.length) return '<p class="muted">暂无奖金分配数据。</p>';
  return `
    <div class="table-wrap"><table class="prize-table">
      <thead><tr><th>名次</th><th>奖金</th><th>队伍数</th></tr></thead>
      <tbody>${prizes.slots.map((slot) => `
        <tr><td>${esc(slot.place)}</td><td>${formatUsd(slot.usd)}</td><td>${slot.count}</td></tr>`).join('')}</tbody>
    </table></div>`;
}

function renderPlacements(event) {
  const rows = event.placements ?? [];
  if (rows.length === 0) return '<p class="muted">暂无奖金归属数据。</p>';
  const hidden = spoilersHidden();
  const placed = rows.filter((row) => row.place != null).length;
  return `
    <div class="table-wrap"><table class="standings-table awards-table">
      <thead><tr><th>名次</th><th>队伍</th><th>奖金</th><th>阶段</th></tr></thead>
      <tbody>${rows.map((row) => `
        <tr class="${row.place == null ? 'is-pending' : ''}">
          <td class="award-place">${hidden ? '–' : esc(row.placeLabel)}</td>
          <td class="standings-team">${teamAnchor(row.code, row.name)}</td>
          <td class="award-prize">${hidden ? '–' : row.prizeUsd != null ? formatUsd(row.prizeUsd) : '—'}</td>
          <td class="award-stage">${hidden ? '–' : row.stage ? esc(row.stage) : (row.place == null ? '待定' : '')}</td>
        </tr>`).join('')}</tbody>
    </table></div>
    <p class="note">${hidden ? '剧透已隐藏：名次、奖金归属与阶段已脱敏。' : `已推导 ${placed} / ${rows.length} 支队伍的名次：依据已结束的淘汰赛对阵反推，再按奖金分配表匹配；未结束或瑞士轮淘汰的队伍显示「待定」。`}</p>`;
}

function matchLine(match) {
  const hidden = spoilersHidden();
  const lineScore = hidden ? (match.status === 'finished' ? '– : –' : 'vs') : match.status === 'finished' ? `${match.score1} : ${match.score2}` : 'vs';
  const teams = `<span class="ml-names">${esc(match.team1.name)} <span class="ml-score">${lineScore}</span> ${esc(match.team2.name)}</span>`;
  const maps = (match.maps ?? []).length
    ? `<span class="ml-maps">${match.maps.map((map) => (hidden ? esc(map.name) : `${esc(map.name)} ${map.score1}:${map.score2}`)).join(' · ')}</span>`
    : '';
  return `
    <a class="match-line${match.status === 'finished' ? ' is-finished' : ''}" href="${hashPath('match', match.id)}">
      <span class="ml-when">${esc(matchWhen(match))}</span>
      <span class="ml-teams">${teams}${maps}</span>
      <span class="ml-meta">${match.bestOf ? `BO${match.bestOf}` : ''}${match.stage ? ` · ${esc(match.stage)}` : ''}</span>
      ${matchStatusBadge(match)}
    </a>`;
}

function renderEventMatchGroups(matches) {
  if (matches.length === 0) return '<p class="muted">该赛事暂无赛程数据。</p>';
  const today = dayKey(Date.now());
  const groups = new Map();
  for (const match of matches) {
    const key = match.startUtc ? dayKey(Date.parse(match.startUtc)) : 'tbd';
    if (!groups.has(key)) groups.set(key, { key, matches: [] });
    groups.get(key).matches.push(match);
  }
  const list = [...groups.values()];
  list.sort((a, b) => {
    if (a.key === 'tbd') return 1;
    if (b.key === 'tbd') return -1;
    return a.key.localeCompare(b.key);
  });
  return list.map((group) => {
    const first = group.matches.find((match) => match.startUtc);
    const title = group.key === 'tbd' || !first ? '时间待定' : dayLabel(Date.parse(first.startUtc));
    const dateHtml = group.key === 'tbd' || !first ? '' : dayDateHtml(Date.parse(first.startUtc));
    return `
      <section class="day-group">
        <h2 class="day-header"><span class="day-title">${esc(title)}</span>
          ${dateHtml}
          <span class="day-count">${group.matches.length} 场</span>
        </h2>
        <div class="match-lines">${group.matches.map(matchLine).join('')}</div>
      </section>`;
  }).join('');
}

function renderEventOverview(event) {
  const stages = (event.stages ?? []).filter((stage) => stage.standings || stage.bracket);
  if (stages.length === 0) return '<p class="muted">暂无阶段数据。</p>';
  const index = Math.min(state.stageIndex, stages.length - 1);
  const stage = stages[index];
  const leftTitle = stage.standings ? '积分榜' : '淘汰赛';
  const rightTitle = stage.standings && stage.bracket ? '淘汰赛对阵' : '奖金分配';
  const rightBody = stage.standings && stage.bracket
    ? renderBracket(stage)
    : renderPrizes(event.prizes);
  return `${stageTabs(stages, index)}
    <div class="overview-grid">
      <section class="detail-section">
        <h3 class="detail-title">${leftTitle}</h3>
        ${stage.standings ? renderStandingsTable(stage) : renderBracket(stage)}
      </section>
      <aside class="detail-section">
        <h3 class="detail-title">${rightTitle}</h3>
        ${rightBody}
      </aside>
    </div>`;
}

function renderEventData(event) {
  const matches = (store.schedule.matches ?? []).filter((match) => match.tournamentId === event.id);
  const records = new Map();
  for (const match of matches) {
    if (match.status !== 'finished') continue;
    for (const side of [1, 2]) {
      const team = side === 1 ? match.team1 : match.team2;
      if (!team.code) continue;
      if (!records.has(team.code)) {
        records.set(team.code, { code: team.code, name: team.name, wins: 0, losses: 0 });
      }
      const row = records.get(team.code);
      const won = (match.winner === 0 && side === 1) || (match.winner === 1 && side === 2);
      if (match.winner == null) continue;
      if (won) row.wins += 1;
      else row.losses += 1;
    }
  }
  const hidden = spoilersHidden();
  const rows = [...records.values()].sort(hidden
    ? (a, b) => a.name.localeCompare(b.name, 'zh-CN')
    : (a, b) => b.wins - a.wins || a.losses - b.losses || a.name.localeCompare(b.name));
  return `
    <div class="overview-grid">
      <section class="detail-section">
        <h3 class="detail-title">奖金归属</h3>
        ${renderPlacements(event)}
      </section>
      <aside class="detail-section">
        <h3 class="detail-title">赛事战绩</h3>
        ${rows.length ? `<div class="table-wrap"><table class="standings-table">
          <thead><tr><th>队伍</th><th>胜-负</th><th>胜率</th></tr></thead>
          <tbody>${rows.map((row) => {
    const played = row.wins + row.losses;
    return `<tr><td class="standings-team">${teamAnchor(row.code, row.name)}</td>
              <td class="record">${hidden ? '–' : `${row.wins}-${row.losses}`}</td>
              <td class="maptally">${hidden ? '–' : `${played ? Math.round((row.wins / played) * 100) : 0}%`}</td></tr>`;
  }).join('')}</tbody>
        </table></div>` : '<p class="muted">暂无已结束比赛。</p>'}
        <h3 class="detail-title">奖金分配</h3>
        ${renderPrizes(event.prizes)}
      </aside>
    </div>`;
}

async function renderEventView(id) {
  if (!id || !Object.hasOwn(await ensureEvents().then((data) => data.tournaments ?? {}), id)) {
    throw new Error('未找到该赛事');
  }
  const [schedule, events] = await Promise.all([ensureSchedule(), ensureEvents()]);
  const event = events.tournaments[id];
  const summary = schedule.tournaments?.find((item) => item.id === id) ?? event;

  renderEventHero(event, summary, id);

  const tabs = [['overview', '概览'], ['matches', '赛程'], ['data', '数据']];
  if (!['overview', 'matches', 'data'].includes(state.eventTab)) state.eventTab = 'overview';
  $('event-tabs').innerHTML = tabs.map(([key, label]) => `
    <button class="panel-tab" type="button" role="tab" data-tab="${key}" aria-controls="event-body" aria-selected="${key === state.eventTab}">${label}</button>`).join('');
  state.stageIndex = 0;
  renderEventTab(event, schedule);
}

function renderEventTab(event, schedule) {
  document.querySelectorAll('.panel-tab').forEach((button) => {
    button.setAttribute('aria-selected', String(button.dataset.tab === state.eventTab));
  });
  const body = $('event-body');
  if (state.eventTab === 'matches') {
    body.innerHTML = renderEventMatchGroups((schedule.matches ?? []).filter((match) => match.tournamentId === event.id));
  } else if (state.eventTab === 'data') {
    body.innerHTML = renderEventData(event);
  } else {
    body.innerHTML = renderEventOverview(event);
  }
}

/* ---------- 战队列表 / 战队档案 ---------- */

async function renderTeamsView() {
  const [schedule, teamsData] = await Promise.all([ensureSchedule(), ensureTeams()]);
  const teams = Object.values(teamsData.teams ?? {})
    .filter((team) => team.name)
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  const regions = [...new Set(teams.map((team) => regionKey(team.region)).filter(Boolean))].sort();
  $('team-region').innerHTML = '<option value="">全部赛区</option>'
    + regions.map((region) => `<option value="${esc(region)}">${esc(regionLabel(region))}</option>`).join('');

  const renderList = () => {
    setSearchClear('team-search-clear', $('team-search'));
    const hidden = spoilersHidden();
    const query = $('team-search').value.trim().toLowerCase();
    const region = $('team-region').value;
    const list = teams.filter((team) => (
      (!region || regionKey(team.region) === region)
      && (!query || team.name.toLowerCase().includes(query) || String(team.code).toLowerCase().includes(query))
    ));
    $('team-grid').innerHTML = list.length ? list.map((team) => {
      const record = recordFor(team.code);
      const roster = (team.squad ?? []).length;
      const logo = team.logoPath ?? schedule.teams?.[team.code]?.logoPath;
      return `
        <a class="team-card" href="${hashPath('team', team.code ?? '')}">
          ${teamLogo(logo, team.name, 'team-card-logo')}
          <span class="team-card-main">
            <span class="team-card-name">${esc(team.name)}</span>
            <span class="team-card-meta">${esc(regionLabel(regionKey(team.region)) || '赛区待定')}${roster ? ` · ${roster} 人阵容` : ''}</span>
          </span>
          <span class="team-card-record">${hidden ? '–' : record.total ? `${record.wins}-${record.losses}` : '—'}</span>
        </a>`;
    }).join('') : `<div class="empty-state wide-empty">
      <p class="empty-title">没有符合条件的战队</p>
      <p class="empty-hint-text">当前赛区与搜索关键词下没有匹配的战队。</p>
      <button class="empty-action" type="button" data-empty-action="reset-team">清空赛区与搜索</button>
    </div>`;
    $('team-filter-status').textContent = list.length ? `共 ${list.length} 支战队` : '没有符合条件的战队';
  };

  const search = $('team-search');
  const regionSelect = $('team-region');
  // 视图反复进入时避免重复绑定：先克隆替换监听器。
  const freshSearch = search.cloneNode(true);
  const freshRegion = regionSelect.cloneNode(true);
  search.replaceWith(freshSearch);
  regionSelect.replaceWith(freshRegion);
  freshSearch.addEventListener('input', (event) => {
    if (event.isComposing) return;
    setSearchClear('team-search-clear', event.target);
    renderList();
  });
  freshRegion.addEventListener('change', renderList);
  // 浏览器前进/后退可能恢复输入值：进入视图时同步清除按钮可见性。
  setSearchClear('team-search-clear', freshSearch);
  renderList();
}

/** 阵容里的角色缩写 → 中文说明：span 上挂 title，页面另有一行图例。 */
const ROLE_LABELS = {
  IGL: '指挥（In-Game Leader）',
  'Stand-in': '替补',
  Loan: '租借',
  Trial: '试训',
};

/** 国籍缩写（SE/CZ/CA/PL…）是 ISO 3166-1 alpha-2：用 Intl.DisplayNames 还原国名，不支持时留空。 */
const regionNames = (() => {
  try {
    return new Intl.DisplayNames(['zh-CN'], { type: 'region' });
  } catch {
    return null;
  }
})();

function countryName(code) {
  if (!code || !regionNames) return '';
  try {
    return regionNames.of(String(code).toUpperCase()) || '';
  } catch {
    return '';
  }
}

/** 右栏空态：占位说明块（虚线框 + 标题 + 说明），而不是裸文本一行。 */
function emptyHint(title, text) {
  return `<div class="empty-hint"><p class="empty-hint-title">${esc(title)}</p><p class="empty-hint-text">${esc(text)}</p></div>`;
}

async function renderTeamView(code) {
  const [schedule, events, teamsData] = await Promise.all([ensureSchedule(), ensureEvents(), ensureTeams()]);
  const team = findTeam(code);
  if (!team) throw new Error('未找到该战队');
  const teamCode = team.code;
  const hidden = spoilersHidden();
  // 社交/官网链接走协议白名单，避免数据被污染时 javascript: 伪协议写入 href。
  const twitterUrl = safeLink(team.twitter);
  const websiteUrl = safeLink(team.website?.url);
  const record = recordFor(teamCode);
  const standings = standingRowsFor(teamCode);
  const honors = [];
  for (const event of Object.values(events.tournaments ?? {})) {
    for (const row of event.placements ?? []) {
      if (row.code === teamCode && row.place != null) honors.push({ event, row });
    }
  }

  $('team-hero').innerHTML = `
    ${backBarHtml('team', teamCode)}
    <section class="event-panel">
      <div class="team-hero">
        ${teamLogo(team.logoPath ?? schedule.teams?.[teamCode]?.logoPath, team.name, 'team-hero-logo')}
        <div class="team-hero-main">
          <p class="eyebrow">TEAM</p>
          <h2 class="view-title">${esc(team.name)}</h2>
          <p class="team-hero-meta">${esc([regionLabel(regionKey(team.region)), team.location, team.location2].filter(Boolean).filter((item, index, list) => list.indexOf(item) === index).join(' · ') || '暂无地区信息')}</p>
          <div class="event-facts">
            ${team.created ? fact('成立', team.created) : ''}
            ${record.total ? fact('近期战绩', hidden ? '已隐藏' : `${record.wins} 胜 ${record.losses} 负`) : ''}
            ${team.coaches?.length ? fact('教练', team.coaches.join(' / ')) : ''}
          </div>
          <div class="hero-actions">
            ${twitterUrl ? `<a class="ghost-btn" href="${esc(twitterUrl)}" target="_blank" rel="noopener">X / Twitter</a>` : ''}
            ${websiteUrl ? `<a class="ghost-btn" href="${esc(websiteUrl)}" target="_blank" rel="noopener" title="${esc(websiteUrl)}">官网</a>` : ''}
            <a class="ghost-btn" href="${esc(`https://liquipedia.net/counterstrike/${encodeURI(team.page ?? '')}`)}" target="_blank" rel="noopener">Liquipedia</a>
          </div>
        </div>
      </div>
    </section>`;

  const recent = recentFor(teamCode, 8);
  $('team-body').innerHTML = `
    <section class="detail-section">
      <h3 class="detail-title">阵容</h3>
      ${(team.squad ?? []).length ? `<ul class="roster-list">${team.squad.map((player) => {
        const flag = (player.flag ?? '').toUpperCase();
        const flagName = countryName(flag);
        const role = player.igl ? 'IGL' : player.role;
        const roleName = ROLE_LABELS[role] ?? '';
        return `
        <li class="roster-item">
          <span class="p-flag"${flagName ? ` title="${esc(flagName)}"` : ''}>${esc(flag || '—')}</span>
          <span class="p-id">${esc(player.id)}</span>
          ${player.fullName ? `<span class="p-name">${esc(player.fullName)}</span>` : ''}
          ${role ? `<span class="p-roles"${roleName ? ` title="${esc(roleName)}"` : ''}>${esc(role)}</span>` : ''}
        </li>`;
      }).join('')}</ul>
      <p class="note">缩写：左侧两字母是国籍（ISO 3166-1，悬停看国名）；角色 IGL 指挥 · Stand-in 替补 · Loan 租借 · Trial 试训。</p>` : '<p class="muted">暂无阵容信息。</p>'}
      <h3 class="detail-title">近期比赛</h3>
      ${recent.length ? `<ul class="recent-list">${recent.map((item) => {
    const part = recentResultParts(item);
    return `
        <li class="recent-item ${part.cls}">
          <a class="recent-date" href="${hashPath('match', item.id)}">${item.ms ? shortFmt.format(new Date(item.ms)) : '—'}</a>
          <span class="recent-opp">vs ${esc(item.opponent)}</span>
          <span class="recent-score">${part.score}</span>
          <span class="recent-result">${part.result}</span>
        </li>`;
  }).join('')}</ul>` : '<p class="muted">暂无已结束比赛。</p>'}
    </section>
    <aside class="detail-section">
      <h3 class="detail-title">赛事表现</h3>
      ${standings.length ? standings.map((item) => `
        <p class="drawer-record">${esc(item.event.name)} · ${esc(item.stage.name)}：
          <strong>${hidden ? '–' : `#${item.row.rank}`}</strong> · ${hidden ? '已隐藏' : esc(item.row.status)}</p>`).join('') : emptyHint('暂无赛事排名', '这支队伍还没有进入任何已结束的赛事排名。')}
      <h3 class="detail-title">历史名次</h3>
      ${honors.length ? `<div class="table-wrap"><table class="standings-table">
        <thead><tr><th>名次</th><th>赛事</th><th>奖金</th></tr></thead>
        <tbody>${honors.map(({ event, row }) => `
          <tr><td class="award-place">${hidden ? '–' : esc(row.placeLabel)}</td>
            <td><a class="team-link" href="${hashPath('event', event.id)}">${esc(event.name)}</a></td>
            <td class="award-prize">${hidden ? '–' : row.prizeUsd != null ? formatUsd(row.prizeUsd) : '—'}</td></tr>`).join('')}</tbody>
      </table></div>` : emptyHint('暂无历史名次', '该队暂无已产生的赛事名次。')}
      <p class="note">名次依据已结束的淘汰赛对阵推导；未产生结果时显示为空。</p>
    </aside>`;
}

/* ---------- 比赛档案 ---------- */

function recordText(code) {
  if (!code) return '';
  const record = recordFor(code);
  if (!record.total) return '暂无战绩';
  return spoilersHidden() ? '战绩已隐藏' : `${record.wins} 胜 ${record.losses} 负`;
}

function recordBlock(code, name, excludeId) {
  if (!code) return '';
  const hidden = spoilersHidden();
  const record = recordFor(code);
  const recent = recentFor(code, 5, excludeId);
  return `
    <div class="record-block">
      <div class="record-block-head">
        <h4>${teamAnchor(code, name)}</h4>
        <span>${hidden ? '战绩已隐藏' : `${record.wins} 胜 ${record.losses} 负`}</span>
      </div>
      ${recent.length ? `<ul class="recent-list">${recent.map((item) => {
    const part = recentResultParts(item);
    return `
        <li class="recent-item ${part.cls}">
          <span class="recent-date">${item.ms ? shortFmt.format(new Date(item.ms)) : '—'}</span>
          <span class="recent-opp">vs ${esc(item.opponent)}</span>
          <span class="recent-score">${part.score}</span>
          <span class="recent-result">${part.result}</span>
        </li>`;
  }).join('')}</ul>` : '<p class="muted">暂无近期战绩。</p>'}
    </div>`;
}

async function renderMatchView(id) {
  // 比赛行已带 tournamentId/tournamentName，无需为赛事名加载整份 events.json。
  const schedule = await ensureSchedule();
  const match = (schedule.matches ?? []).find((item) => item.id === id);
  if (!match) throw new Error('未找到该场比赛');
  const eventId = match.tournamentId || '';
  const eventName = match.tournamentName || eventId;
  const hidden = spoilersHidden();

  const score = hidden && match.status === 'finished'
    ? '<span class="score-num">–</span><span class="score-sep">:</span><span class="score-num">–</span>'
    : match.status === 'finished'
      ? `<span class="score-num">${match.score1}</span><span class="score-sep">:</span><span class="score-num">${match.score2}</span>`
      : '<span class="score-vs">VS</span>';
  const liquipedia = safeLink(match.pageUrl);
  $('match-hero').innerHTML = `
    ${backBarHtml('match', match.id)}
    <section class="event-panel">
      <div class="match-hero-top">
        <h2 class="sr-only">${esc(match.team1.name)} vs ${esc(match.team2.name)}</h2>
        <span class="match-hero-tags">${statusBadge(match)}${match.bestOf ? `<span class="bo-tag">BO${match.bestOf}</span>` : ''}</span>
      </div>
      <div class="scoreboard">
        <div class="score-team">
          ${teamLogo(teamLogoFor(match.team1.code), match.team1.name, 'score-logo')}
          <div class="score-team-name">${teamAnchor(match.team1.code, match.team1.name)}</div>
          <div class="score-team-meta">${recordText(match.team1.code)}</div>
        </div>
        <div class="score-center">
          <div class="score-line">${score}</div>
          <div class="score-when">${esc(matchWhen(match))}</div>
          <div class="score-stage">${esc([match.stage, match.round ? `第 ${match.round} 轮` : ''].filter(Boolean).join(' · '))}</div>
        </div>
        <div class="score-team">
          ${teamLogo(teamLogoFor(match.team2.code), match.team2.name, 'score-logo')}
          <div class="score-team-name">${teamAnchor(match.team2.code, match.team2.name)}</div>
          <div class="score-team-meta">${recordText(match.team2.code)}</div>
        </div>
      </div>
      ${match.comment && !hidden ? `<p class="match-comment">备注：${esc(match.comment)}</p>` : ''}
      ${match.walkover ? '<p class="match-comment">本场判定为弃权。</p>' : ''}
      <div class="hero-actions">
        ${match.hltv ? `<a class="ghost-btn" href="https://www.hltv.org/matches/${encodeURIComponent(match.hltv)}" target="_blank" rel="noopener">HLTV 比赛页</a>` : ''}
        ${liquipedia ? `<a class="ghost-btn" href="${esc(liquipedia)}" target="_blank" rel="noopener">Liquipedia 页面</a>` : ''}
      </div>
    </section>`;

  const maps = (match.maps ?? []).map((map) => {
    const url = mapStatsUrl(map);
    const mapCls = !hidden && map.score1 > map.score2 ? ' win1' : !hidden && map.score2 > map.score1 ? ' win2' : '';
    return `
      <div class="map-row">
        <span class="map-row-name">${esc(map.name || '地图')}</span>
        <span class="map-row-score${mapCls}">${hidden ? '– : –' : `${map.score1} : ${map.score2}`}</span>
        <span class="map-row-half">${esc(hidden ? '半场数据已隐藏' : (mapHalfHint(map) || '半场数据待补'))}</span>
        ${url ? `<a class="map-row-link" href="${url}" target="_blank" rel="noopener">HLTV 单图数据</a>` : '<span class="map-row-link muted">暂无单图数据</span>'}
      </div>`;
  }).join('');
  $('match-body').innerHTML = `
    <div class="overview-grid">
      <section class="detail-section">
        <h3 class="detail-title">地图与比分</h3>
        ${maps ? `<div class="map-list">${maps}</div>` : '<p class="muted">暂无地图明细。</p>'}
        <p class="note">Liquipedia 不提供本场选手 K-D/ADR/KAST 等单图统计，也不提供 BP/veto；有单图数据的地图会给出「HLTV 单图数据」链接。</p>
      </section>
      <aside class="detail-section">
        <h3 class="detail-title">比赛信息</h3>
        <div class="event-facts">
          ${fact('赛事', eventName || '待定')}
          ${fact('阶段', match.stage || '待定')}
          ${fact('时间', matchWhen(match))}
          ${fact('赛制', match.bestOf ? `BO${match.bestOf}` : '待定')}
          ${fact('状态', match.status === 'finished' ? '已结束' : match.status === 'upcoming' ? '未开始' : '待定')}
          ${fact('时区', match.timezone?.abbr ? `${match.timezone.abbr} → 已换算为北京时间` : '已换算为北京时间（UTC+8）')}
        </div>
        ${recordBlock(match.team1.code, match.team1.name, match.id)}
        ${recordBlock(match.team2.code, match.team2.name, match.id)}
      </aside>
    </div>`;
}

/* ---------- 路由 ---------- */

const VIEWS = ['schedule', 'fav', 'events', 'event', 'teams', 'team', 'match'];

/* ---------- 前进 / 返回的滚动与来源记录 ----------
   目标：前进进入详情（match / event / team）时滚到顶部；返回（含浏览器返回）还原来源列表的滚动位置。
   机制：给每个历史条目在 history.state 里存单调递增的 __idx 与稳定键 __k；滚动位置存内存 Map（键→scrollY）。
   方向判定不依赖 popstate（headless 下 location.hash 前进也可能触发 popstate，不可靠）：
   - 目标条目已有 __idx 且小于当前 idx → 视为「返回」，还原该条目记录的滚动位；
   - 否则视为「前进」（全新条目 __idx=currentIdx+1），进详情滚顶，并记录来源视图 __from 供返回按钮使用。 */
let currentEntryKey = null;
let currentIdx = -1;
let entrySeq = 0;
let routedOnce = false;
const scrollMemory = new Map();

function isDetailView(view) {
  return view === 'match' || view === 'event' || view === 'team';
}

/** 渲染前规划本次路由：判定前进/返回、给 history 条目打点、记录来源与离开视图的滚动位置。 */
function planRouteEntry({ prevRoute, leavingScrollY, viewChanged, view, id }) {
  const leavingKey = currentEntryKey;
  const st = typeof history !== 'undefined' ? history.state : null;
  const hasStamp = st && typeof st === 'object' && typeof st.__idx === 'number';

  // 首屏：给入口条目打 __idx=0；深链进详情直接置顶，此时没有 in-app 上一页，不记录来源。
  if (!routedOnce) {
    routedOnce = true;
    const key = `e${++entrySeq}`;
    try { history.replaceState({ ...(st && typeof st === 'object' ? st : {}), __k: key, __idx: 0 }, ''); } catch { /* ignore */ }
    currentEntryKey = key;
    currentIdx = 0;
    return { isBack: false, restoreY: null, scrollTop: isDetailView(view) };
  }

  // 同路由重渲染（剧透切换 / 数据轮询刷新）：不滚动、不改来源，避免把用户顶回顶部。
  if (!viewChanged) {
    if (st && typeof st === 'object' && typeof st.__k === 'string') currentEntryKey = st.__k;
    return { isBack: false, restoreY: null, scrollTop: false };
  }

  if (hasStamp) {
    const idx = st.__idx;
    const key = typeof st.__k === 'string' ? st.__k : `e${++entrySeq}`;
    if (idx < currentIdx) {
      // 返回：还原目标列表条目的滚动位。
      currentEntryKey = key;
      currentIdx = idx;
      return { isBack: true, restoreY: scrollMemory.has(key) ? scrollMemory.get(key) : null, scrollTop: false };
    }
    // 前进到已访问过的条目：按前进处理（滚顶），保留原 __idx 不破坏历史语义。
    if (leavingKey) scrollMemory.set(leavingKey, leavingScrollY);
    currentEntryKey = key;
    currentIdx = idx;
    return { isBack: false, restoreY: null, scrollTop: isDetailView(view) };
  }

  // 全新条目：前进。写 __idx / __k，详情条目再记录来源视图与「可返回」标记。
  const idx = currentIdx + 1;
  const key = `e${++entrySeq}`;
  const fromInApp = Boolean(prevRoute.view) && (prevRoute.view !== view || prevRoute.id !== id);
  const isDetail = isDetailView(view);
  try {
    history.replaceState({
      ...(st && typeof st === 'object' ? st : {}),
      __k: key,
      __idx: idx,
      __from: isDetail && fromInApp ? { view: prevRoute.view, id: prevRoute.id } : null,
      __back: isDetail && fromInApp,
    }, '');
  } catch { /* ignore */ }
  if (leavingKey) scrollMemory.set(leavingKey, leavingScrollY);
  currentEntryKey = key;
  currentIdx = idx;
  return { isBack: false, restoreY: null, scrollTop: isDetail };
}

/** 渲染完成后应用滚动：返回还原、前进进详情滚顶。 */
function applyRouteScroll(plan) {
  if (!plan) return;
  if (plan.isBack) {
    if (typeof plan.restoreY === 'number') window.scrollTo(0, plan.restoreY);
    return;
  }
  if (plan.scrollTop) window.scrollTo(0, 0);
}

/** 视图 / id → 规范 hash（用于返回链接的兜底 href）。 */
function routeHref(view, id = '') {
  switch (view) {
    case 'fav': return '#/fav';
    case 'events': return '#/events';
    case 'teams': return '#/teams';
    case 'event': return hashPath('event', id);
    case 'team': return hashPath('team', id);
    case 'match': return hashPath('match', id);
    default: return '#/';
  }
}

const SOURCE_LABELS = {
  schedule: '返回赛程',
  fav: '返回赛程',
  events: '返回赛事',
  event: '返回赛事',
  teams: '返回战队',
  team: '返回战队',
  match: '返回比赛',
};
const DETAIL_PARENT = {
  event: { label: '返回赛事', href: '#/events' },
  team: { label: '返回战队', href: '#/teams' },
  match: { label: '返回赛程', href: '#/' },
};

/** 详情页返回按钮的来源、文案与动作：优先用历史记录的 __from，否则退回默认父视图。 */
function backInfo(view, id) {
  const st = typeof history !== 'undefined' ? history.state : null;
  const from = st && typeof st === 'object' ? st.__from : null;
  if (from && from.view) {
    return {
      label: SOURCE_LABELS[from.view] ?? DETAIL_PARENT[view]?.label ?? '返回',
      href: routeHref(from.view, from.id),
      action: st.__back ? 'back' : 'link',
    };
  }
  if (view === 'match') {
    const match = (store.schedule?.matches ?? []).find((item) => item.id === id);
    if (match?.tournamentId) return { label: '返回赛事', href: hashPath('event', match.tournamentId), action: 'link' };
  }
  const parent = DETAIL_PARENT[view];
  return { label: parent?.label ?? '返回', href: parent?.href ?? '#/', action: 'link' };
}

/** 详情页顶部固定返回栏（sticky，滚动时始终可见）。 */
function backBarHtml(view, id) {
  const info = backInfo(view, id);
  return `<nav class="detail-backbar" aria-label="返回导航"><a class="back-link" href="${esc(info.href)}" data-back="${info.action === 'back' ? '1' : '0'}">← ${esc(info.label)}</a></nav>`;
}

function decodeRoutePart(part) {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

function parseRoute() {
  // 先按分隔符切分再逐段解码：整串先解码会把 %2F 还原成 / 而错切段，
  // 且遇到非法百分号编码（如 %E0%A4%A）会抛 URIError，故逐段容错。
  // hash 可带 query：`#/?range=7&status=upcoming&team=xxx`，先分离路径与查询串。
  const raw = location.hash.replace(/^#\/?/, '');
  const qIndex = raw.indexOf('?');
  const pathPart = qIndex >= 0 ? raw.slice(0, qIndex) : raw;
  const queryPart = qIndex >= 0 ? raw.slice(qIndex + 1) : '';
  const parts = pathPart
    .split('/')
    .filter(Boolean)
    .map(decodeRoutePart);
  const view = VIEWS.includes(parts[0] ?? '') ? parts[0] : 'schedule';
  return { view, id: parts[1] ?? '', arg: parts[2] ?? '', query: new URLSearchParams(queryPart) };
}

/** 从 URL query 回读筛选状态（B-10）：刷新 / 后退 / 分享链接后状态一致。 */
function applyQuery(query) {
  const rangeRaw = query.get('range');
  if (rangeRaw != null) {
    state.range = rangeRaw === 'all' ? 'all' : (RANGE_PRESETS[Number(rangeRaw)] ? Number(rangeRaw) : 3);
  } else {
    state.range = 3;
  }
  const statusRaw = query.get('status');
  state.status = ['all', 'upcoming', 'finished', 'unknown'].includes(statusRaw) ? statusRaw : 'all';
  state.query = (query.get('q') ?? '').trim();
  const finishedLimit = Number(query.get('finishedLimit'));
  state.finishedLimit = Number.isFinite(finishedLimit) && finishedLimit > 0 ? finishedLimit : FINISHED_PAGE;

  const tournament = $('tournament');
  if (query.has('tournament')) {
    const wanted = query.get('tournament') ?? '';
    const valid = !!tournament && [...tournament.options].some((opt) => opt.value === wanted);
    if (tournament) tournament.value = valid ? wanted : '';
    state.tournament = tournament ? tournament.value : '';
  } else if (!state.autoSelected && tournament) {
    tournament.value = '';
    state.tournament = '';
  }
  const team = $('team');
  if (query.has('team')) {
    const wanted = query.get('team') ?? '';
    const valid = !!team && [...team.options].some((opt) => opt.value === wanted);
    if (team) team.value = valid ? wanted : '';
    state.team = team ? team.value : '';
  } else if (team) {
    team.value = '';
    state.team = '';
  }
  const search = $('search');
  if (search) search.value = state.query;
  setSearchClear('search-clear', search);
  document.querySelectorAll('[data-range]').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(btn.dataset.range === String(state.range)));
  });
}

/** 把当前筛选状态写回 URL query（变更时 replaceState，不触发 hashchange、不重绘）。 */
function updateUrl() {
  const route = state.route;
  if (!route || (route.view !== 'schedule' && route.view !== 'fav')) return;
  const params = new URLSearchParams();
  if (state.range !== 3) params.set('range', String(state.range));
  if (state.status !== 'all') params.set('status', state.status);
  if (state.tournament) params.set('tournament', state.tournament);
  if (state.team) params.set('team', state.team);
  if (state.query) params.set('q', state.query);
  if (state.finishedLimit !== FINISHED_PAGE) params.set('finishedLimit', String(state.finishedLimit));
  const qs = params.toString();
  const base = route.view === 'fav' ? '#/fav' : '#/';
  const next = qs ? `${base}?${qs}` : base;
  // 保留 history.state（含滚动条目键 __k），否则筛选变化会丢掉返回时的位置锚点。
  if (location.hash !== next) history.replaceState(history.state, '', next);
}

function showView(name) {
  const panel = name === 'fav' ? 'schedule' : name;
  for (const view of VIEWS) {
    const node = $(`view-${view}`);
    if (node) node.hidden = view !== panel;
  }
  const navKey = name === 'event' ? 'events'
    : name === 'team' ? 'teams'
      : name === 'match' ? 'schedule'
        : name;
  document.querySelectorAll('.site-nav [data-route]').forEach((button) => {
    const active = button.dataset.route === (navKey === 'schedule' ? '#/' : `#/${navKey}`);
    if (active) button.setAttribute('aria-current', 'true');
    else button.removeAttribute('aria-current');
  });
}

function setViewError(message, retry = false) {
  const box = $('error');
  if (message) {
    box.hidden = false;
    box.textContent = '';
    const text = document.createElement('span');
    text.textContent = message;
    box.appendChild(text);
    if (retry) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'error-retry';
      button.textContent = '重试';
      button.addEventListener('click', () => load(true, { fromUser: true }));
      box.appendChild(button);
    }
  } else {
    box.hidden = true;
    box.textContent = '';
  }
}

/* 焦点管理（C-6）：记录每个视图离开时的焦点元素，返回时归还。 */
const focusByView = new Map();

/** 视图名（读屏播报用）：详情为「进入〈视图名〉」，列表为「已进入〈名〉」。 */
const VIEW_NAMES = {
  schedule: '赛程',
  fav: '关注',
  events: '赛事',
  event: '赛事详情',
  teams: '战队',
  team: '战队档案',
  match: '比赛详情',
};

/** 前进式路由的父视图：命中即视为「返回」，让 focusByView 归还优先，不抢焦点。 */
const VIEW_PARENT = { event: 'events', team: 'teams', match: 'schedule' };

let lastAnnounce = '';
/** 独立于 #updated 的路由播报区（role=status）。同句需先清空再写入，读屏才会重读。 */
function announce(message) {
  const node = $('resultLive');
  if (!node || !message || message === lastAnnounce) return;
  lastAnnounce = message;
  node.textContent = '';
  node.textContent = message;
}

/** 前进到新视图时的焦点目标：优先视图标题（tabindex=-1），否则视图容器。 */
function routeFocusTarget(panel) {
  const root = $(`view-${panel}`);
  if (!root) return null;
  const title = root.querySelector('.view-title');
  if (title) {
    if (!title.hasAttribute('tabindex')) title.setAttribute('tabindex', '-1');
    return title;
  }
  return root;
}

function hideBootLoading() {
  const boot = $('boot-loading');
  if (boot) boot.hidden = true;
}

async function renderRoute() {
  // 离开视图前记住焦点，供返回时归还（例如从详情返回列表）。
  const leaving = state.route?.view ? (state.route.view === 'fav' ? 'schedule' : state.route.view) : null;
  const active = document.activeElement;
  if (leaving && active && active !== document.body && active.isConnected) {
    const host = active.closest('.view');
    if (host) focusByView.set(host.id, active);
  }
  // 滚动 / 来源：在 DOM 渲染前先采集离开视图的位置与路由差异。
  const prevView = state.route?.view ?? null;
  const prevRoute = { ...state.route };
  const leavingScrollY = window.scrollY;
  state.route = parseRoute();
  const { view, id } = state.route;
  const viewChanged = prevView === null
    || prevRoute.view !== state.route.view
    || prevRoute.id !== state.route.id
    || prevRoute.arg !== state.route.arg;
  // 渲染前规划：给 history 条目打点、记录来源（供详情返回按钮）与前进/返回方向。
  const navPlan = planRouteEntry({ prevRoute, leavingScrollY, viewChanged, view, id });
  const panel = view === 'fav' ? 'schedule' : view;
  showView(view);
  setViewError('');
  try {
    if (view === 'schedule' || view === 'fav') {
      state.favOnly = view === 'fav';
      await ensureSchedule();
      applyQuery(state.route.query);
      renderSchedule();
      refreshEventPanel();
    } else if (view === 'events') {
      await renderEventsView();
    } else if (view === 'event') {
      await renderEventView(id);
    } else if (view === 'teams') {
      await renderTeamsView();
    } else if (view === 'team') {
      await renderTeamView(id);
    } else if (view === 'match') {
      await renderMatchView(id);
    }
    hideBootLoading();
    // 路由焦点与播报：
    // - 首屏初始化（prevView === null）不抢焦点；
    // - 返回（子 → 父）时优先归还 focusByView 记录的焦点元素，不播报、不抢焦点；
    // - 前进 / 横向切镜：聚焦新视图标题（或容器）并播报「已进入〈视图名〉」。
    if (prevView === null) {
      /* initial load：保持焦点在 body，避免首屏自动抢焦点 */
    } else if (prevView !== view) {
      const remembered = focusByView.get(`view-${panel}`);
      const isReturn = !!VIEW_PARENT[prevView];
      if (isReturn && remembered && remembered.isConnected) {
        remembered.focus({ preventScroll: true });
      } else {
        const target = routeFocusTarget(panel);
        if (target) target.focus({ preventScroll: true });
        announce(`已进入${VIEW_NAMES[view] ?? '新视图'}`);
      }
    }
    if (focusSearchAfterRoute) {
      focusSearchAfterRoute = false;
      const input = $('search');
      if (input && input.offsetParent !== null) input.focus({ preventScroll: true });
    }
    applyRouteScroll(navPlan);
  } catch (error) {
    hideBootLoading();
    setViewError(`加载失败：${error.message}`, true);
  }
}

/* ---------- 数据加载与轮询 ---------- */

async function load(bustCache = false, options = {}) {
  const fromUser = Boolean(options.fromUser);
  const btn = $('refresh');
  if (fromUser && btn) {
    // 用 aria-disabled 而非 disabled：后者会让按钮退出 Tab 序、焦点掉到 body。
    btn.setAttribute('aria-disabled', 'true');
    btn.setAttribute('aria-busy', 'true');
    btn.dataset.loading = '1';
    btn.textContent = '刷新…';
  }
  try {
    if (bustCache) invalidate();
    // 轮询不再强制绕缓存：no-cache 会带条件请求，内容未变时拿 304，省下数百 KB。
    const res = await fetch(`${DATA_URL}${bustCache ? `?t=${Date.now()}` : ''}`, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    // 兼容旧数据：不再展示按时间推断的「进行中」，统一归入「待定」。
    for (const match of data.matches ?? []) {
      if (match.status === 'live') match.status = 'unknown';
    }
    const previousGeneratedAt = store.schedule?.generatedAt ?? null;
    store.schedule = data;
    store.fetchedAt.schedule = Date.now();
    // generatedAt 未变说明内容完全一致（同内容会沿用旧时间戳），无需重建选项和重绘 170 场。
    if (!bustCache && previousGeneratedAt && data.generatedAt === previousGeneratedAt) {
      renderUpdated(fromUser);
      if (fromUser) showToast('已是最新');
      return;
    }
    // 赛程内容变了：赛事详情/队伍缓存必须失效，否则长开标签页会一直用
    // 会话起点的旧数据，自动新增的赛事还会在旧 events 里查不到而被静默隐藏。
    invalidate('events');
    invalidate('teams');
    buildOptions(data);
    // 只有一个赛事时默认选中；仅首次自动选择，不能覆盖用户手动切的“全部赛事”。
    if (!state.autoSelected && !state.tournament && data.tournaments.length === 1) {
      state.autoSelected = true;
      state.tournament = data.tournaments[0].id;
      $('tournament').value = state.tournament;
    }
    renderUpdated(fromUser);
    if (fromUser) showToast('已是最新');
    document.title = data.tournaments.length === 1
      ? `${data.tournaments[0].name} · CS2 赛程台`
      : 'CS2 赛程台';
    await renderRoute();
  } catch (error) {
    hideBootLoading();
    setViewError(`数据加载失败：${error.message}。请稍后重试。`, true);
    $('updated').textContent = '数据不可用';
  } finally {
    if (fromUser && btn) {
      btn.removeAttribute('aria-disabled');
      btn.removeAttribute('aria-busy');
      delete btn.dataset.loading;
      btn.textContent = '刷新';
    }
  }
}

/* ---------- 现代交互：搜索清除 / `/` 聚焦 / Esc 清空失焦 / 吸顶滚动 / Toast ---------- */

/** 搜索框有值时显示清除按钮（×）。 */
function setSearchClear(clearId, input) {
  const button = $(clearId);
  if (button && input) button.hidden = !input.value;
}

/** 清空输入并触发既有 input 监听（筛选、计数、URL 同步都复用原逻辑）。 */
function clearSearchInput(input) {
  if (!input || !input.value) return;
  input.value = '';
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

/** 当前可见视图里的搜索框（赛程 / 战队各一个）。 */
function visibleSearchInput() {
  const schedule = $('search');
  if (schedule && schedule.offsetParent !== null) return schedule;
  const teams = $('team-search');
  if (teams && teams.offsetParent !== null) return teams;
  return null;
}

let toastTimer;
let toastHideTimer;

/** 底部通知栈：toast 与陈旧横幅都用 fixed 底部居中，同时出现会叠字。
 *  toast 可见时给 <body> 挂 has-toast 并用实测高度写 --toast-h，让 CSS 把陈旧横幅上移到
 *  toast 之上（8px 间距）；不占文档流、不改首屏几何。toast 隐藏即摘除，横幅回落原位。 */
function syncToastStack(visible) {
  const body = document.body;
  if (!body) return;
  if (visible) {
    const node = $('toast');
    const h = node ? node.getBoundingClientRect().height : 0;
    document.documentElement.style.setProperty('--toast-h', `${Math.round(h)}px`);
    body.classList.add('has-toast');
  } else {
    body.classList.remove('has-toast');
  }
}
/**
 * 一句短提示，约 2s 消失。toast 现在是 role=status 实时区，操作结果（剧透/复制/清空筛选）可被读屏听到；
 * 若文案已被页脚 #updated（数据状态）播报过，则本次只做视觉反馈（临时 aria-hidden），避免同一动作双播。
 */
function showToast(text, options = {}) {
  const node = $('toast');
  if (!node) return;
  const updatedText = $('updated')?.textContent ?? '';
  const duplicate = options.announce === false || (!!updatedText && updatedText.includes(text));
  clearTimeout(toastTimer);
  clearTimeout(toastHideTimer);
  node.setAttribute('aria-hidden', duplicate ? 'true' : 'false');
  // 可选动作按钮（如「新版本已就绪 · 刷新」）。无 action 时行为与旧版完全一致。
  const action = options.action;
  const hasAction = action && action.label && typeof action.fn === 'function';
  if (hasAction) {
    node.textContent = '';
    const span = document.createElement('span');
    span.textContent = text;
    node.appendChild(span);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'toast-act';
    btn.textContent = action.label;
    btn.addEventListener('click', () => {
      node.dataset.leaving = '1';
      node.hidden = true;
      syncToastStack(false);
      action.fn();
    });
    node.appendChild(btn);
  } else {
    node.textContent = text;
  }
  node.dataset.leaving = '0';
  node.hidden = true;
  void node.offsetWidth; // 重启动画
  node.hidden = false;
  syncToastStack(true);
  toastTimer = setTimeout(() => {
    node.dataset.leaving = '1';
    toastHideTimer = setTimeout(() => { node.hidden = true; syncToastStack(false); }, 160);
  }, hasAction ? 8000 : 2000);
}

/* ---------- 帮助浮层（R4）：? 打开，Esc / 点遮罩 / 关闭按钮关闭 ---------- */
let helpLastFocus = null;

/** Tab / Shift+Tab 在帮助浮层内循环，避免焦点跑到背后的列表。 */
function trapHelpFocus(event) {
  const panel = document.querySelector('#help .help-panel');
  if (!panel) return;
  const focusables = panel.querySelectorAll(
    'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
  );
  if (!focusables.length) return;
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

function openHelp() {
  const overlay = $('help');
  if (!overlay || !overlay.hidden) return;
  helpLastFocus = document.activeElement;
  // 锁滚：补滚动条宽度，避免打开瞬间页面横向抖动。
  const scrollbar = window.innerWidth - document.documentElement.clientWidth;
  document.body.style.overflow = 'hidden';
  if (scrollbar > 0) document.body.style.paddingRight = `${scrollbar}px`;
  overlay.hidden = false;
  overlay.querySelector('.help-panel')?.focus();
}

function closeHelp() {
  const overlay = $('help');
  if (!overlay || overlay.hidden) return;
  overlay.hidden = true;
  document.body.style.overflow = '';
  document.body.style.paddingRight = '';
  // 归还焦点：优先回触发元素，节点已移除 / 落在 body 时回页头 ? 按钮。
  const back = helpLastFocus;
  helpLastFocus = null;
  if (back && back !== document.body && back.isConnected && typeof back.focus === 'function') back.focus();
  else $('help-open')?.focus();
}

/** 吸顶页头滚 > 8px 后加细分隔 + 浅阴影（T6）。 */
const siteHeader = document.querySelector('.site-header');
function syncHeaderScrolled() {
  if (siteHeader) siteHeader.dataset.scrolled = window.scrollY > 8 ? '1' : '0';
}

/* ---------- 日期头吸顶（R6 取代 R5 浮层）：sticky 复用现有 .day-header，不新增浮层、不叠字 ---------- */
let stickyTopRaf = 0;

/** 把页头实测高度写进 --sticky-top，让 .day-header 的 sticky top 跟随吸顶页头。 */
function syncStickyTop() {
  stickyTopRaf = 0;
  if (!siteHeader || typeof siteHeader.getBoundingClientRect !== 'function') return;
  const h = siteHeader.getBoundingClientRect().height;
  if (h > 0) document.documentElement.style.setProperty('--sticky-top', `${Math.round(h)}px`);
}

function scheduleStickyTop() {
  if (stickyTopRaf) return;
  stickyTopRaf = requestAnimationFrame(syncStickyTop);
}

window.addEventListener('scroll', syncHeaderScrolled, { passive: true });
window.addEventListener('scroll', scheduleStickyTop, { passive: true });
window.addEventListener('resize', scheduleStickyTop, { passive: true });
window.addEventListener('load', scheduleStickyTop);
syncHeaderScrolled();
syncStickyTop();

/* ---------- 事件绑定 ---------- */

let searchTimer;
$('search').addEventListener('input', (event) => {
  // IME 组合期间不筛选（否则拼音候选被打断）。
  if (event.isComposing) return;
  setSearchClear('search-clear', event.target);
  state.query = event.target.value.trim();
  state.finishedLimit = FINISHED_PAGE;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    updateUrl();
    renderSchedule();
  }, 120);
});

$('tournament').addEventListener('change', (event) => {
  state.tournament = event.target.value;
  state.finishedLimit = FINISHED_PAGE;
  state.stageIndex = 0;
  updateUrl();
  renderSchedule();
  refreshEventPanel();
});

$('team').addEventListener('change', (event) => {
  state.team = event.target.value;
  state.finishedLimit = FINISHED_PAGE;
  updateUrl();
  renderSchedule();
});

document.querySelectorAll('[data-range]').forEach((button) => {
  button.addEventListener('click', () => {
    const raw = button.dataset.range;
    const range = raw === 'all' ? 'all' : Number(raw);
    if (state.range === range) return;
    state.range = range;
    document.querySelectorAll('[data-range]').forEach((item) => {
      item.setAttribute('aria-pressed', String(item.dataset.range === raw));
    });
    state.finishedLimit = FINISHED_PAGE;
    updateUrl();
    renderSchedule();
  });
});

$('more-finished').addEventListener('click', () => {
  state.finishedLimit += FINISHED_PAGE;
  updateUrl();
  renderSchedule();
});

$('refresh').addEventListener('click', () => {
  if ($('refresh').dataset.loading) return;
  load(true, { fromUser: true });
});

$('spoiler-toggle').addEventListener('click', () => {
  setSpoilers(spoilersHidden() ? 'shown' : 'hidden', { persist: true, announce: true });
});

// 帮助浮层（R4）：页头 ? 按钮 / 关闭按钮 / 点遮罩关闭。
$('help-open')?.addEventListener('click', openHelp);
$('help-close')?.addEventListener('click', closeHelp);
$('help')?.addEventListener('click', (event) => {
  if (event.target.closest('[data-help-close]')) closeHelp();
});

// 字号档分段：标准 / 大，点击即生效并持久化（写失败弹一次性提示）。
document.querySelectorAll('.fs-opt').forEach((btn) => {
  btn.addEventListener('click', () => setFontScale(btn.dataset.fs, { persist: true, announce: true }));
});

// 页签横滚时焦点移到屏外页签要自动滚入（block:nearest 防纵向跳页）。
document.querySelector('.status-tabs').addEventListener('focusin', (event) => {
  event.target.scrollIntoView({ inline: 'nearest', block: 'nearest' });
});

// 移动端筛选栏收起 / 展开（C-8）：默认收起为「筛选」按钮，点开展开完整筛选。
const filterToggle = $('filter-toggle');
if (filterToggle) {
  filterToggle.addEventListener('click', () => {
    const bar = $('schedule-toolbar');
    const open = bar.dataset.open === '1';
    bar.dataset.open = open ? '0' : '1';
    filterToggle.setAttribute('aria-expanded', String(!open));
  });
}

document.addEventListener('click', (event) => {
  // 搜索框清除按钮（×）：清空并保留焦点在输入框。
  const clearButton = event.target.closest('#search-clear, #team-search-clear');
  if (clearButton) {
    const input = $(clearButton.id === 'search-clear' ? 'search' : 'team-search');
    if (input) {
      clearSearchInput(input);
      input.focus();
    }
    return;
  }

  // 详情页返回按钮：来自 in-app 上一页时用 history.back() 以还原滚动位置；
  // 深链直进（无 in-app 来源）时退化为普通链接跳转。修饰键 / 中键保留默认（新标签打开）。
  const backLink = event.target.closest('a.back-link[data-back]');
  if (backLink && backLink.dataset.back === '1'
      && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
    event.preventDefault();
    history.back();
    return;
  }

  const routeButton = event.target.closest('.site-nav [data-route]');
  if (routeButton) {
    const target = routeButton.dataset.route;
    if (location.hash !== target) location.hash = target;
    return;
  }

  const statusTab = event.target.closest('.status-tab');
  if (statusTab) {
    if (state.status === statusTab.dataset.status) return;
    state.status = statusTab.dataset.status;
    state.finishedLimit = FINISHED_PAGE;
    updateUrl();
    renderSchedule();
    return;
  }

  const favButton = event.target.closest('.fav-btn');
  if (favButton) {
    const code = favButton.dataset.code;
    if (!code) return;
    const had = favorites.has(code);
    if (had) {
      favorites.delete(code);
      trashPut(code);
    } else {
      favorites.add(code);
      trashDrop(code);
    }
    saveFavorites();
    // 不整页重绘：就地更新星标与行高亮，键盘焦点不丢（原整表 innerHTML 重建会销毁按钮）。
    updateFavDom(code);
    if (state.favOnly) {
      // 关注镜头下增删会改变集合本身，必须重排。
      renderSchedule();
    }
    // 8s 撤销窗（其余四仓统一口径）：取消关注可撤销，加入也可撤销
    showToast(had ? ('已取消关注 ' + code) : ('已关注 ' + code), {
      action: {
        label: '撤销',
        fn: () => {
          if (had) { favorites.add(code); trashDrop(code); }
          else { favorites.delete(code); }
          saveFavorites();
          updateFavDom(code);
          if (state.favOnly) renderSchedule();
          trashRender();
        },
      },
    });
    return;
  }

  const eventTabButton = event.target.closest('#event-tabs [data-tab]');
  if (eventTabButton) {
    state.eventTab = eventTabButton.dataset.tab;
    const route = parseRoute();
    if (route.view === 'event') {
      ensureEvents().then((events) => {
        const event = events.tournaments?.[route.id];
        if (event) renderEventTab(event, store.schedule);
      }).catch(() => {});
    }
    return;
  }

  const stageButton = event.target.closest('#event-body [data-stage]');
  if (stageButton) {
    state.stageIndex = Number(stageButton.dataset.stage);
    const route = parseRoute();
    if (route.view === 'event') {
      ensureEvents().then((events) => {
        const event = events.tournaments?.[route.id];
        if (event) renderEventTab(event, store.schedule);
      }).catch(() => {});
    }
    return;
  }

  const teamButton = event.target.closest('[data-open-team]');
  if (teamButton) {
    const code = teamButton.dataset.openTeam ?? '';
    // 没有代号就按名字检索档案；找不到时留在原地。
    if (code) location.hash = hashPath('team', code);
    return;
  }

  // 空态 / 空列表的统一「下一步」（B-09 / C-12）。
  const emptyAction = event.target.closest('[data-empty-action]');
  if (emptyAction) {
    const action = emptyAction.dataset.emptyAction;
    if (action === 'show-all') {
      clearAllAndShowAll();
    } else if (action === 'reload') {
      load(true, { fromUser: true });
    } else if (action === 'reset-team') {
      const teamSearch = $('team-search');
      if (teamSearch) {
        teamSearch.value = '';
        teamSearch.dispatchEvent(new Event('input', { bubbles: true }));
      }
      const teamRegion = $('team-region');
      if (teamRegion) {
        teamRegion.value = '';
        teamRegion.dispatchEvent(new Event('change', { bubbles: true }));
      }
      showToast('已清空赛区与搜索');
    }
    return;
  }

  // 整行可点进详情（C-2）：点行内非交互区域或比分区都跳详情，箭头只是视觉提示。
  const row = event.target.closest('.match-row[data-match-id]');
  if (row && !event.target.closest('a, button, summary, details, input, select, label')) {
    location.hash = hashPath('match', row.dataset.matchId);
  }
});

/** 收藏切换的就地 DOM 更新：星标状态 + 所在行的 is-fav 高亮。 */
function updateFavDom(code) {
  const fav = favorites.has(code);
  document.querySelectorAll(`.fav-btn[data-code="${CSS.escape(code)}"]`).forEach((button) => {
    button.setAttribute('aria-pressed', String(fav));
    button.setAttribute('aria-label', `${fav ? '取消关注' : '关注'} ${button.dataset.teamName ?? ''}`);
    button.textContent = fav ? '★' : '☆';
  });
  // 按行内星标的 data-code 直接判断，避免用空格拆分 data-team-codes：
  // 队伍代号可能含空格（如 "nuclear tigeres"），拆分后永远匹配不到，行高亮会失效。
  document.querySelectorAll('.match-row').forEach((row) => {
    const highlight = [...row.querySelectorAll('.fav-btn[data-code]')]
      .some((button) => favorites.has(button.dataset.code));
    row.classList.toggle('is-fav', highlight);
  });
}

/** `/` 从其他视图跳回赛程后，路由渲染完成再聚焦搜索框。 */
let focusSearchAfterRoute = false;

document.addEventListener('keydown', (event) => {
  const target = event.target;
  const typing = target instanceof HTMLElement
    && Boolean(target.closest('input, textarea, select, [contenteditable="true"]'));

  // 帮助浮层置顶（Esc 链最上层）：开着时 Esc / ? 关闭，Tab 在浮层内循环，其余按键吞掉。
  if (!($('help')?.hidden ?? true)) {
    if (event.key === 'Escape' || event.key === '?') {
      event.preventDefault();
      closeHelp();
    } else if (event.key === 'Tab') {
      trapHelpFocus(event);
    }
    return;
  }

  // `/` 聚焦搜索（不在输入框内、不带修饰键）；其他视图先切回赛程。
  if (event.key === '/' && !typing && !event.ctrlKey && !event.metaKey && !event.altKey) {
    const input = visibleSearchInput();
    if (input) {
      event.preventDefault();
      input.focus();
      input.select?.();
    } else {
      event.preventDefault();
      focusSearchAfterRoute = true;
      if (location.hash !== '#/') location.hash = '#/';
    }
    return;
  }

  // `?` 打开帮助（非输入态、无修饰键）；输入框内输入问号因 typing 为 true 不触发。
  if (event.key === '?' && !typing && !event.ctrlKey && !event.metaKey && !event.altKey) {
    event.preventDefault();
    openHelp();
    return;
  }

  // Esc：搜索框有词先清空并保持焦点（便于续输），无词才失焦。
  if (event.key === 'Escape' && target instanceof HTMLInputElement && target.type === 'search') {
    if (target.value) {
      clearSearchInput(target);
      target.focus();
    } else {
      target.blur();
    }
    return;
  }

  // ←/→ 在所在 tablist 内移动并激活（状态页签 + 赛事二级页签同语义）。
  const step = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
  if (!step) return;
  const tab = event.target.closest('.status-tab, .panel-tab');
  if (!tab) return;
  const tabs = [...tab.parentElement.querySelectorAll('.status-tab, .panel-tab')];
  const next = tabs[(tabs.indexOf(tab) + (step < 0 ? tabs.length - 1 : 1)) % tabs.length];
  if (next) {
    event.preventDefault();
    next.focus();
    next.click();
  }
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') renderUpdated();
});

window.addEventListener('hashchange', () => {
  renderRoute();
});

if ('serviceWorker' in navigator) {
  // 首次安装时 clients.claim() 也会触发 controllerchange：那不是「更新」，不能刷新。
  const hadController = !!navigator.serviceWorker.controller;
  let reloadedForUpdate = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloadedForUpdate) return;
    reloadedForUpdate = true;
    location.reload();
  });
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' })
      .then((registration) => {
        registration.update();
        // SW 不自动 skipWaiting：新版本装好后停在 waiting，由这里提示，用户点「刷新」才接管。
        // 监听「注册前已 waiting」与「updatefound → installed」，同一 waiting worker 只提示一次。
        let announcedFor = null;
        const announceUpdate = (worker) => {
          if (!worker || announcedFor === worker) return;
          announcedFor = worker;
          showToast('新版本已就绪', {
            action: {
              label: '刷新',
              // 先让新 SW 接管，controllerchange 里统一 reload（一次性标志防刷新循环）
              fn: () => {
                announcedFor = null;
                worker.postMessage({ type: 'SKIP_WAITING' });
              },
            },
          });
        };
        if (registration.waiting && navigator.serviceWorker.controller) announceUpdate(registration.waiting);
        registration.addEventListener('updatefound', () => {
          const next = registration.installing;
          if (!next) return;
          next.addEventListener('statechange', () => {
            if (next.state === 'installed' && navigator.serviceWorker.controller) announceUpdate(next);
          });
        });
        // 长驻标签页：回到前台且联网时主动查一次更新，否则可能整周都停在旧版本。
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState !== 'visible' || navigator.onLine === false) return;
          registration.update().catch(() => {});
        });
      })
      .catch(() => {});
  });
}

// 申请持久存储：cs2 只有偏好（低价值），但仍申请一次，避免清理浏览器数据时偏好被清空。
// 幂等、静默、不阻塞首屏，不弹窗打扰；状态行省略。
if (navigator.storage && navigator.storage.persisted && navigator.storage.persist) {
  navigator.storage.persisted()
    .then((ok) => (ok ? true : navigator.storage.persist()))
    .catch(() => {});
}

syncSpoilerUi();
applyFontScale(loadFontScale());
load();
setInterval(() => {
  // 后台标签页不刷新：避免不可见页面每 10 分钟重拉数据、重建 170 场 DOM。
  if (!document.hidden) load(false);
}, 10 * 60 * 1000);

// ---- 回收站（本机保留 7 天，跨刷新可恢复）----
const TRASH_KEY = 'cs2.trashTeams';
const TRASH_KEEP_MS = 7 * 24 * 60 * 60 * 1000;
function trashLoad() {
  try {
    const raw = JSON.parse(localStorage.getItem(TRASH_KEY) ?? '{}');
    return raw && typeof raw === 'object' ? raw : {};
  } catch { return {}; }
}
let trashMap = trashLoad();
function trashPersist() {
  try { localStorage.setItem(TRASH_KEY, JSON.stringify(trashMap)); } catch {}
  trashSyncBadges();
}
function trashPrune() {
  const now = Date.now();
  let changed = false;
  for (const k of Object.keys(trashMap)) {
    const it = trashMap[k];
    if (!it || !it.deletedAt || now - it.deletedAt > TRASH_KEEP_MS) { delete trashMap[k]; changed = true; }
  }
  if (changed) trashPersist();
  return changed;
}
function trashPut(code) {
  trashMap[String(code)] = { deletedAt: Date.now() };
  trashPersist();
}
function trashDrop(code) {
  if (!trashMap[String(code)]) return;
  delete trashMap[String(code)];
  trashPersist();
}
function trashRestore(code) {
  code = String(code);
  if (!trashMap[code]) return false;
  favorites.add(code);
  delete trashMap[code];
  saveFavorites();
  trashPersist();
  updateFavDom(code);
  if (state.favOnly) renderSchedule();
  trashRender();
  showToast('已从回收站恢复关注：' + code);
  return true;
}
function trashSyncBadges() {
  const n = Object.keys(trashMap).length;
  document.querySelectorAll('[data-trash-open]').forEach((el) => { el.textContent = '回收站（' + n + '）'; });
}
function trashRender() {
  trashPrune();
  const box = document.getElementById('trashList');
  if (!box) return;
  const keys = Object.keys(trashMap).sort((a, b) => trashMap[b].deletedAt - trashMap[a].deletedAt);
  if (!keys.length) {
    box.innerHTML = '<p style="margin:8px 0;opacity:.75">回收站为空。取消关注的战队会在本机保留 7 天，可在刷新后到这里恢复。</p>';
    return;
  }
  box.innerHTML = keys.map((k) => {
    const left = Math.max(0, Math.ceil((trashMap[k].deletedAt + TRASH_KEEP_MS - Date.now()) / 86400000));
    const safe = String(k).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    return '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 0;border-bottom:1px solid rgba(127,127,127,.25)">' +
      '<span>' + safe + ' <small>剩余 ' + left + ' 天</small></span>' +
      '<button type="button" class="ghost-btn" data-trash-restore="' + safe + '">恢复</button></div>';
  }).join('');
}
function trashOpen() {
  const ov = document.getElementById('trashOverlay');
  if (!ov) return;
  ov.hidden = false;
  ov.style.display = 'flex';
  trashRender();
  trashSyncBadges();
  const c = document.getElementById('trashClose');
  if (c) c.focus();
}
function trashClose() {
  const ov = document.getElementById('trashOverlay');
  if (!ov) return;
  ov.hidden = true;
  ov.style.display = 'none';
}
function trashInit() {
  if (document.getElementById('trashOverlay')) return;
  const ov = document.createElement('div');
  ov.id = 'trashOverlay';
  ov.setAttribute('role', 'dialog');
  ov.setAttribute('aria-modal', 'true');
  ov.setAttribute('aria-label', '回收站');
  ov.style.cssText = 'position:fixed;inset:0;z-index:400;background:rgba(0,0,0,.45);align-items:center;justify-content:center;padding:16px;';
  ov.hidden = true;
  ov.style.display = 'none';
  ov.innerHTML = '<div style="max-width:560px;width:100%;max-height:70vh;overflow:auto;background:#15181f;color:#e8eaf0;border:1px solid #3a3f4b;padding:16px">' +
    '<div style="display:flex;justify-content:space-between;align-items:center;gap:12px"><b>回收站（本机保留 7 天）</b>' +
    '<button type="button" class="ghost-btn" id="trashClose">关闭</button></div>' +
    '<div id="trashList"></div></div>';
  document.body.appendChild(ov);
  const meta = document.querySelector('header .meta');
  if (meta) {
    const b = document.createElement('button');
    b.id = 'trash-open';
    b.className = 'ghost-btn';
    b.type = 'button';
    b.setAttribute('data-trash-open', '1');
    b.title = '回收站（本机保留 7 天，可恢复取消关注的战队）';
    meta.insertBefore(b, meta.firstChild);
  }
  document.addEventListener('click', (e) => {
    const t = e.target;
    if (!t || !t.closest) return;
    if (t.closest('[data-trash-open]')) { trashOpen(); return; }
    if (t.closest('#trashClose') || t === ov) { trashClose(); return; }
    const rb = t.closest('[data-trash-restore]');
    if (rb) { trashRestore(rb.getAttribute('data-trash-restore')); return; }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && ov.style.display !== 'none') trashClose();
  });
  trashPrune();
  trashSyncBadges();
  window.__cs2Trash = { open: trashOpen, close: trashClose, restore: trashRestore, count: () => Object.keys(trashMap).length };
}
trashInit();
