/* CS2 赛程台 —— 单页转播台：无框架、无依赖。
   hash 路由：#/（赛程） #/fav（关注） #/events #/event/{id} #/teams #/team/{code} #/match/{id}
   六页合并自原 app.js + pages.js；旧 ?id= URL 不保留（宪章决定）。 */

const DATA_URL = 'data/schedule.json';
const EVENTS_URL = 'data/events.json';
const TEAMS_URL = 'data/teams.json';
const FAV_KEY = 'cs2.favTeams';
const TZ = 'Asia/Shanghai';
const FINISHED_PAGE = 12;
const RANGE_PAST_DAYS = 1;
const RANGE_FUTURE_DAYS = 3;
/** 赛程时间窗：默认昨天的后 3 天，可切到 7 天或全部。 */
const RANGE_PRESETS = {
  3: { past: RANGE_PAST_DAYS, future: RANGE_FUTURE_DAYS },
  7: { past: RANGE_PAST_DAYS, future: 7 },
  all: null,
};
/** 数据内存缓存 TTL：超过后下一次 ensure 重新拉取（原 pages.js cache{} 永不失效）。 */
const DATA_TTL = 5 * 60 * 1000;
const QUALIFICATION_LABELS = {
  eu: '欧洲', am: '美洲', ap: '亚太', cn: '中国', as: '亚洲',
  oce: '大洋洲', me: '中东', af: '非洲', sa: '南美', na: '北美',
};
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
  route: { view: 'schedule', id: '', arg: '' },
};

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
  } catch {
    /* 隐私模式下忽略 */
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

function qualificationLabel(value) {
  if (!value) return '';
  return QUALIFICATION_LABELS[String(value).toLowerCase()] ?? String(value).toUpperCase();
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

function teamAnchor(code, name) {
  if (!code) return esc(name);
  return `<a class="team-link" href="${hashPath('team', code)}">${esc(name)}</a>`;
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
    if (!haystack.includes(state.query)) return false;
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
    tab.setAttribute('aria-selected', String(key === state.status));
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
  const tier = match.tier ? `<span class="tier ${tierClass(match.tier)} mr-tier">${esc(match.tier)}</span>` : '';
  const stage = [match.stage, match.round ? `第 ${match.round} 轮` : ''].filter(Boolean).join(' · ');
  const rel = relativeLabel(match);
  const time = match.startUtc
    ? `<span class="mr-clock">${timeFmt.format(new Date(match.startUtc))}</span>`
    : '<span class="mr-clock uncertain">待定</span>';
  const bo = match.bestOf ? `<span class="mr-bo">BO${match.bestOf}</span>` : '';
  const series = match.status === 'finished'
    ? `<span class="mr-s${match.winner === 0 ? ' win' : ''}">${match.score1}</span><span class="mr-colon">:</span><span class="mr-s${match.winner === 1 ? ' win' : ''}">${match.score2}</span>`
    : '<span class="mr-vs">VS</span>';
  const maps = match.maps.length
    ? match.maps.map((map) => {
      const cls = map.score1 > map.score2 ? 'win1' : map.score2 > map.score1 ? 'win2' : '';
      const hint = mapHalfHint(map);
      const label = `${esc(map.name || '地图')} ${map.score1}:${map.score2}`;
      const title = [hint, map.stats ? '在 HLTV 查看单图选手数据' : ''].filter(Boolean).join(' · ');
      // Liquipedia 不存单图选手统计，只有 stats 参数指向的 HLTV 单图数据页。
      return map.stats
        ? `<a class="map-chip ${cls} has-link" href="${mapStatsUrl(map)}" target="_blank" rel="noopener"${title ? ` title="${esc(title)}"` : ''}>${label}</a>`
        : `<span class="map-chip ${cls}"${hint ? ` title="${esc(hint)}"` : ''}>${label}</span>`;
    }).join('')
    : '';
  const walkover = match.walkover ? '<span class="badge walkover">弃权</span>' : '';
  const comment = match.comment ? `<span class="mr-comment" title="${esc(match.comment)}">${esc(match.comment)}</span>` : '';

  return `
    <article class="match-row${fav ? ' is-fav' : ''}${match.status === 'finished' ? ' is-finished' : ''}"
      data-team-codes="${esc(match.team1.code)} ${esc(match.team2.code)}">
      <div class="mr-time">${time}${rel ? `<span class="mr-rel">${rel}</span>` : ''}</div>
      ${matchSide(match.team1, 'left')}
      <div class="mr-series">${series}</div>
      ${matchSide(match.team2, 'right')}
      <div class="mr-meta">
        <div class="mr-event">${bo}<span class="event-name">${esc(match.tournamentName)}</span>${stage ? `<span class="event-stage">· ${esc(stage)}</span>` : ''}</div>
        <div class="mr-maps">${maps}${comment}</div>
        <div class="mr-badges">${walkover}${matchStatusBadge(match)}</div>
      </div>
      ${tier}
      <a class="mr-detail" href="${hashPath('match', match.id)}" aria-label="查看比赛详情">›</a>
    </article>`;
}

/** 5E 风格的对阵侧：左队右对齐、右队左对齐，围绕中间比分。 */
function matchSide(team, align) {
  const fav = favorites.has(team.code);
  const logo = store.schedule?.teams?.[team.code]?.logoPath;
  const star = `<button class="fav-btn" type="button" data-code="${esc(team.code)}"
      aria-pressed="${fav}" aria-label="${fav ? '取消关注' : '关注'} ${esc(team.name)}">★</button>`;
  const name = `<button class="team-link mr-name" type="button" data-open-team="${esc(team.code)}" data-team-name="${esc(team.name)}">${esc(team.name)}</button>`;
  const inner = align === 'left'
    ? `${star}${name}${teamLogo(logo, team.name)}`
    : `${teamLogo(logo, team.name)}${name}${star}`;
  return `<div class="mr-side ${align}">${inner}</div>`;
}

function groupsHtml(groups) {
  return groups.map((group) => {
    const first = group.matches.find((match) => match.startUtc);
    let title;
    let date = '';
    if (group.key === 'tbd' || !first) {
      title = '时间待定';
    } else {
      const ms = Date.parse(first.startUtc);
      title = dayLabel(ms);
      if (['今天', '明天', '昨天'].includes(title)) date = dayDateHtml(ms);
    }
    return `
      <section class="day-group">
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
  const next = matches
    // 数据可能陈旧：状态仍标 upcoming 但开赛时间已过的场次不能当“下一场”。
    .filter((match) => match.status === 'upcoming' && match.startUtc && Date.parse(match.startUtc) >= now)
    .sort((a, b) => Date.parse(a.startUtc) - Date.parse(b.startUtc))[0];
  const box = $('next');
  if (!next) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  box.innerHTML = `
    <span class="next-label">NEXT MATCH</span>
    <span class="next-teams">${esc(next.team1.name)} <span class="dim">vs</span> ${esc(next.team2.name)}</span>
    <span class="next-time">${esc(next.tournamentName)}${next.stage ? ` · ${esc(next.stage)}` : ''} — ${dayLabel(Date.parse(next.startUtc))} ${timeFmt.format(new Date(next.startUtc))}</span>`;
}

function renderScopeNote(window, count) {
  const suffix = `，共 ${count} 场。`;
  if (!window) {
    $('scope-note').textContent = `显示全部已登记赛事的比赛；时间待定的比赛单独列出${suffix}`;
    return;
  }
  const label = (key) => `${key.slice(5, 7)}/${key.slice(8, 10)}`;
  $('scope-note').textContent = `显示 ${label(window.start)}–${label(window.end)} 的比赛；时间待定的比赛单独列出${suffix}`;
}

function renderSchedule() {
  const data = store.schedule;
  if (!data) return;
  const window = scheduleWindow();
  const filtered = data.matches.filter((match) => (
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

  renderMatchGroups(groupMatches(active), groupMatches(shownFinished));

  const more = $('more-finished');
  more.hidden = !paged || finished.length <= state.finishedLimit;
  more.textContent = `显示更多（还有 ${Math.max(0, finished.length - state.finishedLimit)} 场）`;

  $('empty').hidden = visible.length !== 0;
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

function renderUpdated() {
  if (!store.schedule?.generatedAt) return;
  const diff = Date.now() - Date.parse(store.schedule.generatedAt);
  const minutes = Math.max(0, Math.round(diff / 60000));
  let label;
  if (minutes < 1) label = '刚刚更新';
  else if (minutes < 60) label = `${minutes} 分钟前更新`;
  else label = `${Math.round(minutes / 60)} 小时前更新`;
  const stale = minutes > 360;
  $('updated').dataset.stale = stale ? '1' : '0';
  $('updated').textContent = stale ? `${label}（可能已过期）` : label;
}

/* ---------- 赛程镜头内嵌的赛事详情面板 ---------- */

function currentEvent() {
  return store.events?.tournaments?.[state.tournament] ?? null;
}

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
    grid.innerHTML = '<p class="muted">暂无已登记赛事。</p>';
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

function renderEventHero(event, summary) {
  const meta = event.meta ?? summary;
  $('event-hero').innerHTML = `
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
  const rows = stage?.standings?.rows ?? [];
  if (rows.length === 0) return '<p class="muted">该阶段暂无已结束的比赛。</p>';
  return `
    <div class="table-wrap"><table class="standings-table">
      <thead><tr><th>#</th><th>队伍</th><th>胜-负</th><th>地图</th><th>状态</th></tr></thead>
      <tbody>${rows.map((row) => {
    const cls = row.status === '晋级' ? 'advance' : row.status === '淘汰' ? 'out' : 'pending';
    return `<tr>
        <td class="rank">${row.rank}</td>
        <td class="standings-team">${teamAnchor(row.code, row.name)}</td>
        <td class="record">${row.wins}-${row.losses}</td>
        <td class="maptally">${row.mapWins}-${row.mapLosses}</td>
        <td><span class="status-chip ${cls}">${esc(row.status)}</span></td>
      </tr>`;
  }).join('')}</tbody>
    </table></div>
    <p class="note">依据已结束比赛自动统计（${stage.standings.winsNeeded} 胜晋级），非官方排名。</p>`;
}

function renderBracket(stage) {
  const bracket = stage?.bracket;
  if (!bracket) return '<p class="muted">暂无淘汰赛对阵。</p>';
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
          <div class="bracket-side${match.winner === 0 ? ' win' : ''}"><span>${esc(match.team1Name)}</span><span class="bracket-score">${finished ? match.score1 : '–'}</span></div>
          <div class="bracket-side${match.winner === 1 ? ' win' : ''}"><span>${esc(match.team2Name)}</span><span class="bracket-score">${finished ? match.score2 : '–'}</span></div>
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
  const placed = rows.filter((row) => row.place != null).length;
  return `
    <div class="table-wrap"><table class="standings-table awards-table">
      <thead><tr><th>名次</th><th>队伍</th><th>奖金</th><th>阶段</th></tr></thead>
      <tbody>${rows.map((row) => `
        <tr class="${row.place == null ? 'is-pending' : ''}">
          <td class="award-place">${esc(row.placeLabel)}</td>
          <td class="standings-team">${teamAnchor(row.code, row.name)}</td>
          <td class="award-prize">${row.prizeUsd != null ? formatUsd(row.prizeUsd) : '—'}</td>
          <td class="award-stage">${row.stage ? esc(row.stage) : (row.place == null ? '待定' : '')}</td>
        </tr>`).join('')}</tbody>
    </table></div>
    <p class="note">已推导 ${placed} / ${rows.length} 支队伍的名次：依据已结束的淘汰赛对阵反推，再按奖金分配表匹配；未结束或瑞士轮淘汰的队伍显示「待定」。</p>`;
}

function matchLine(match) {
  const teams = `<span class="ml-names">${esc(match.team1.name)} <span class="ml-score">${match.status === 'finished' ? `${match.score1} : ${match.score2}` : 'vs'}</span> ${esc(match.team2.name)}</span>`;
  const maps = (match.maps ?? []).length
    ? `<span class="ml-maps">${match.maps.map((map) => `${esc(map.name)} ${map.score1}:${map.score2}`).join(' · ')}</span>`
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
  const rows = [...records.values()].sort((a, b) => b.wins - a.wins || a.losses - b.losses || a.name.localeCompare(b.name));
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
              <td class="record">${row.wins}-${row.losses}</td>
              <td class="maptally">${played ? Math.round((row.wins / played) * 100) : 0}%</td></tr>`;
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

  renderEventHero(event, summary);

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
          <span class="team-card-record">${record.total ? `${record.wins}-${record.losses}` : '—'}</span>
        </a>`;
    }).join('') : '<p class="muted">没有符合条件的战队。</p>';
    $('team-filter-status').textContent = list.length ? `共 ${list.length} 支战队` : '没有符合条件的战队';
  };

  const search = $('team-search');
  const regionSelect = $('team-region');
  // 视图反复进入时避免重复绑定：先克隆替换监听器。
  const freshSearch = search.cloneNode(true);
  const freshRegion = regionSelect.cloneNode(true);
  search.replaceWith(freshSearch);
  regionSelect.replaceWith(freshRegion);
  freshSearch.addEventListener('input', renderList);
  freshRegion.addEventListener('change', renderList);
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
  const record = recordFor(teamCode);
  const standings = standingRowsFor(teamCode);
  const honors = [];
  for (const event of Object.values(events.tournaments ?? {})) {
    for (const row of event.placements ?? []) {
      if (row.code === teamCode && row.place != null) honors.push({ event, row });
    }
  }

  $('team-hero').innerHTML = `
    <section class="event-panel">
      <div class="team-hero">
        ${teamLogo(team.logoPath ?? schedule.teams?.[teamCode]?.logoPath, team.name, 'team-hero-logo')}
        <div class="team-hero-main">
          <p class="eyebrow">TEAM</p>
          <h2 class="view-title">${esc(team.name)}</h2>
          <p class="team-hero-meta">${esc([regionLabel(regionKey(team.region)), team.location, team.location2].filter(Boolean).filter((item, index, list) => list.indexOf(item) === index).join(' · ') || '暂无地区信息')}</p>
          <div class="event-facts">
            ${team.created ? fact('成立', team.created) : ''}
            ${record.total ? fact('近期战绩', `${record.wins} 胜 ${record.losses} 负`) : ''}
            ${team.coaches?.length ? fact('教练', team.coaches.join(' / ')) : ''}
          </div>
          <div class="hero-actions">
            ${team.twitter ? `<a class="ghost-btn" href="${esc(team.twitter)}" target="_blank" rel="noopener">X / Twitter</a>` : ''}
            ${team.website?.url ? `<a class="ghost-btn" href="${esc(team.website.url)}" target="_blank" rel="noopener" title="${esc(team.website.url)}">官网</a>` : ''}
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
      ${recent.length ? `<ul class="recent-list">${recent.map((item) => `
        <li class="recent-item ${item.won == null ? '' : item.won ? 'win' : 'loss'}">
          <a class="recent-date" href="${hashPath('match', item.id)}">${item.ms ? shortFmt.format(new Date(item.ms)) : '—'}</a>
          <span class="recent-opp">vs ${esc(item.opponent)}</span>
          <span class="recent-score">${item.own}:${item.other}</span>
          <span class="recent-result">${item.won == null ? '—' : item.won ? '胜' : '负'}</span>
        </li>`).join('')}</ul>` : '<p class="muted">暂无已结束比赛。</p>'}
    </section>
    <aside class="detail-section">
      <h3 class="detail-title">赛事表现</h3>
      ${standings.length ? standings.map((item) => `
        <p class="drawer-record">${esc(item.event.name)} · ${esc(item.stage.name)}：
          <strong>#${item.row.rank}</strong> · ${esc(item.row.status)}</p>`).join('') : emptyHint('暂无赛事排名', '这支队伍还没有进入任何已结束的赛事排名。')}
      <h3 class="detail-title">历史名次</h3>
      ${honors.length ? `<div class="table-wrap"><table class="standings-table">
        <thead><tr><th>名次</th><th>赛事</th><th>奖金</th></tr></thead>
        <tbody>${honors.map(({ event, row }) => `
          <tr><td class="award-place">${esc(row.placeLabel)}</td>
            <td><a class="team-link" href="${hashPath('event', event.id)}">${esc(event.name)}</a></td>
            <td class="award-prize">${row.prizeUsd != null ? formatUsd(row.prizeUsd) : '—'}</td></tr>`).join('')}</tbody>
      </table></div>` : emptyHint('暂无历史名次', '该队暂无已产生的赛事名次。')}
      <p class="note">名次依据已结束的淘汰赛对阵推导；未产生结果时显示为空。</p>
    </aside>`;
}

/* ---------- 比赛档案 ---------- */

function recordText(code) {
  if (!code) return '';
  const record = recordFor(code);
  return record.total ? `${record.wins} 胜 ${record.losses} 负` : '暂无战绩';
}

function recordBlock(code, name, excludeId) {
  if (!code) return '';
  const record = recordFor(code);
  const recent = recentFor(code, 5, excludeId);
  return `
    <div class="record-block">
      <div class="record-block-head">
        <h4>${teamAnchor(code, name)}</h4>
        <span>${record.wins} 胜 ${record.losses} 负</span>
      </div>
      ${recent.length ? `<ul class="recent-list">${recent.map((item) => `
        <li class="recent-item ${item.won == null ? '' : item.won ? 'win' : 'loss'}">
          <span class="recent-date">${item.ms ? shortFmt.format(new Date(item.ms)) : '—'}</span>
          <span class="recent-opp">vs ${esc(item.opponent)}</span>
          <span class="recent-score">${item.own}:${item.other}</span>
          <span class="recent-result">${item.won == null ? '—' : item.won ? '胜' : '负'}</span>
        </li>`).join('')}</ul>` : '<p class="muted">暂无近期战绩。</p>'}
    </div>`;
}

async function renderMatchView(id) {
  // 比赛行已带 tournamentId/tournamentName，无需为赛事名加载整份 events.json。
  const schedule = await ensureSchedule();
  const match = (schedule.matches ?? []).find((item) => item.id === id);
  if (!match) throw new Error('未找到该场比赛');
  const eventId = match.tournamentId || '';
  const eventName = match.tournamentName || eventId;

  const score = match.status === 'finished'
    ? `<span class="score-num">${match.score1}</span><span class="score-sep">:</span><span class="score-num">${match.score2}</span>`
    : '<span class="score-vs">VS</span>';
  const liquipedia = safeLink(match.pageUrl);
  $('match-hero').innerHTML = `
    <section class="event-panel">
      <div class="match-hero-top">
        <h2 class="sr-only">${esc(match.team1.name)} vs ${esc(match.team2.name)}</h2>
        <a class="back-link" href="${eventId ? hashPath('event', eventId) : '#/'}">${eventId ? `← ${esc(eventName)}` : '← 返回赛程'}</a>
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
      ${match.comment ? `<p class="match-comment">备注：${esc(match.comment)}</p>` : ''}
      ${match.walkover ? '<p class="match-comment">本场判定为弃权。</p>' : ''}
      <div class="hero-actions">
        ${match.hltv ? `<a class="ghost-btn" href="https://www.hltv.org/matches/${encodeURIComponent(match.hltv)}" target="_blank" rel="noopener">HLTV 比赛页</a>` : ''}
        ${liquipedia ? `<a class="ghost-btn" href="${esc(liquipedia)}" target="_blank" rel="noopener">Liquipedia 页面</a>` : ''}
      </div>
    </section>`;

  const maps = (match.maps ?? []).map((map) => {
    const url = mapStatsUrl(map);
    return `
      <div class="map-row">
        <span class="map-row-name">${esc(map.name || '地图')}</span>
        <span class="map-row-score${map.score1 > map.score2 ? ' win1' : map.score2 > map.score1 ? ' win2' : ''}">${map.score1} : ${map.score2}</span>
        <span class="map-row-half">${esc(mapHalfHint(map) || '半场数据待补')}</span>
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
          ${fact('源时区', match.timezone?.abbr ?? 'UTC')}
        </div>
        ${recordBlock(match.team1.code, match.team1.name, match.id)}
        ${recordBlock(match.team2.code, match.team2.name, match.id)}
      </aside>
    </div>`;
}

/* ---------- 路由 ---------- */

const VIEWS = ['schedule', 'fav', 'events', 'event', 'teams', 'team', 'match'];

function parseRoute() {
  const hash = decodeURIComponent(location.hash.replace(/^#\/?/, ''));
  const parts = hash.split('/').filter(Boolean);
  const view = VIEWS.includes(parts[0] ?? '') ? parts[0] : 'schedule';
  return { view, id: parts[1] ?? '', arg: parts[2] ?? '' };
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

function setViewError(message) {
  const box = $('error');
  if (message) {
    box.hidden = false;
    box.textContent = message;
  } else {
    box.hidden = true;
    box.textContent = '';
  }
}

async function renderRoute() {
  state.route = parseRoute();
  const { view, id } = state.route;
  showView(view);
  setViewError('');
  try {
    if (view === 'schedule' || view === 'fav') {
      state.favOnly = view === 'fav';
      await ensureSchedule();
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
  } catch (error) {
    setViewError(`加载失败：${error.message}`);
  }
}

/* ---------- 数据加载与轮询 ---------- */

async function load(bustCache = false) {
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
      renderUpdated();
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
    renderUpdated();
    document.title = data.tournaments.length === 1
      ? `${data.tournaments[0].name} · CS2 赛程台`
      : 'CS2 赛程台';
    await renderRoute();
  } catch (error) {
    setViewError(`数据加载失败：${error.message}。请稍后刷新。`);
    $('updated').textContent = '数据不可用';
  }
}

/* ---------- 事件绑定 ---------- */

let searchTimer;
$('search').addEventListener('input', (event) => {
  state.query = event.target.value.trim().toLowerCase();
  state.finishedLimit = FINISHED_PAGE;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(renderSchedule, 120);
});

$('tournament').addEventListener('change', (event) => {
  state.tournament = event.target.value;
  state.finishedLimit = FINISHED_PAGE;
  state.stageIndex = 0;
  renderSchedule();
  refreshEventPanel();
});

$('team').addEventListener('change', (event) => {
  state.team = event.target.value;
  state.finishedLimit = FINISHED_PAGE;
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
    renderSchedule();
  });
});

$('more-finished').addEventListener('click', () => {
  state.finishedLimit += FINISHED_PAGE;
  renderSchedule();
});

$('refresh').addEventListener('click', () => load(true));

// 空态引导：当前时间范围内没有比赛时，给一个「查看全部」的下一步动作，
// 而不是只留一句「没有符合条件的比赛」。复用顶部「全部」范围按钮的既有逻辑。
const emptyAllBtn = document.getElementById('emptyAll');
if (emptyAllBtn) {
  emptyAllBtn.addEventListener('click', () => {
    document.querySelector('[data-range="all"]').click();
  });
}

document.addEventListener('click', (event) => {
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
    renderSchedule();
    return;
  }

  const favButton = event.target.closest('.fav-btn');
  if (favButton) {
    const code = favButton.dataset.code;
    if (!code) return;
    if (favorites.has(code)) favorites.delete(code);
    else favorites.add(code);
    saveFavorites();
    // 不整页重绘：就地更新星标与行高亮，键盘焦点不丢（原整表 innerHTML 重建会销毁按钮）。
    updateFavDom(code);
    if (state.favOnly) {
      // 关注镜头下增删会改变集合本身，必须重排。
      renderSchedule();
    }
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
  }
});

/** 收藏切换的就地 DOM 更新：星标状态 + 所在行的 is-fav 高亮。 */
function updateFavDom(code) {
  const fav = favorites.has(code);
  document.querySelectorAll(`.fav-btn[data-code="${CSS.escape(code)}"]`).forEach((button) => {
    button.setAttribute('aria-pressed', String(fav));
    button.setAttribute('aria-label', `${fav ? '取消关注' : '关注'} ${button.dataset.teamName ?? ''}`);
  });
  // 按行内星标的 data-code 直接判断，避免用空格拆分 data-team-codes：
  // 队伍代号可能含空格（如 "nuclear tigeres"），拆分后永远匹配不到，行高亮会失效。
  document.querySelectorAll('.match-row').forEach((row) => {
    const highlight = [...row.querySelectorAll('.fav-btn[data-code]')]
      .some((button) => favorites.has(button.dataset.code));
    row.classList.toggle('is-fav', highlight);
  });
}

document.addEventListener('keydown', (event) => {
  if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight')
    && event.target.closest('.status-tab')) {
    const tabs = [...document.querySelectorAll('.status-tab')];
    const idx = tabs.indexOf(event.target.closest('.status-tab'));
    const next = tabs[(idx + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
    if (next) {
      event.preventDefault();
      next.focus();
      next.click();
    }
  }
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') renderUpdated();
});

window.addEventListener('hashchange', () => {
  renderRoute();
});

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' })
      .then((registration) => registration.update())
      .catch(() => {});
  });
}

load();
setInterval(() => {
  // 后台标签页不刷新：避免不可见页面每 10 分钟重拉数据、重建 170 场 DOM。
  if (!document.hidden) load(false);
}, 10 * 60 * 1000);
