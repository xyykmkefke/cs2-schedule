/* CS2 赛事日程 —— 无框架、无依赖的前端逻辑。 */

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
const QUALIFICATION_LABELS = {
  eu: '欧洲', am: '美洲', ap: '亚太', cn: '中国', as: '亚洲',
  oce: '大洋洲', me: '中东', af: '非洲', sa: '南美', na: '北美',
};

const state = {
  data: null,
  events: null,
  teams: null,
  eventsPromise: null,
  teamsPromise: null,
  query: '',
  tournament: '',
  team: '',
  favOnly: false,
  range: 3,
  status: 'all',
  finishedLimit: FINISHED_PAGE,
  eventTab: 'standings',
  stageIndex: 0,
  autoSelected: false,
  lastFocus: null,
};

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

async function fetchJson(url) {
  // no-cache 仍会带 If-None-Match/If-Modified-Since 校验，内容没变时拿 304；
  // no-store 会让浏览器完全绕过缓存，每次都重新下载 JSON。
  const res = await fetch(url, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function ensureEvents() {
  if (state.events) return Promise.resolve(state.events);
  if (!state.eventsPromise) {
    state.eventsPromise = fetchJson(EVENTS_URL)
      .then((data) => {
        state.events = data;
        return data;
      })
      .catch((error) => {
        state.eventsPromise = null;
        throw error;
      });
  }
  return state.eventsPromise;
}

function ensureTeams() {
  if (state.teams) return Promise.resolve(state.teams);
  if (!state.teamsPromise) {
    state.teamsPromise = fetchJson(TEAMS_URL)
      .then((data) => {
        state.teams = data;
        return data;
      })
      .catch((error) => {
        state.teamsPromise = null;
        throw error;
      });
  }
  return state.teamsPromise;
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

function initials(name) {
  const parts = String(name ?? '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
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

function statusBadge(match) {
  const map = {
    upcoming: ['upcoming', '即将开始'],
    finished: ['finished', '已结束'],
    unknown: ['unknown', '待定'],
  };
  const [cls, text] = map[match.status] ?? map.unknown;
  return `<span class="badge ${cls}">${text}</span>`;
}

/** 5E 风格的对阵侧：左队右对齐、右队左对齐，围绕中间比分。 */
function matchSide(team, align) {
  const fav = favorites.has(team.code);
  const logo = state.data?.teams?.[team.code]?.logoPath;
  const star = `<button class="fav-btn" type="button" data-code="${esc(team.code)}"
      aria-pressed="${fav}" aria-label="${fav ? '取消关注' : '关注'} ${esc(team.name)}">★</button>`;
  const name = `<button class="team-link mr-name" type="button" data-open-team="${esc(team.code)}" data-team-name="${esc(team.name)}">${esc(team.name)}</button>`;
  const inner = align === 'left'
    ? `${star}${name}${teamLogo(logo, team.name)}`
    : `${teamLogo(logo, team.name)}${name}${star}`;
  return `<div class="mr-side ${align}">${inner}</div>`;
}

/** 单场比赛的密集行：时间 / 双方 / 比分 / 地图 / 状态 / 赛事。 */
function matchCard(match) {
  const fav = favorites.has(match.team1.code) || favorites.has(match.team2.code);
  const tier = match.tier ? `<span class="tier ${tierClass(match.tier)}">${esc(match.tier)}</span>` : '';
  const stage = [match.stage, match.round ? `第 ${match.round} 轮` : ''].filter(Boolean).join(' · ');
  const rel = relativeLabel(match);
  const time = match.startUtc
    ? `<span class="mr-clock">${timeFmt.format(new Date(match.startUtc))}</span>`
    : '<span class="mr-clock uncertain">待定</span>';
  const date = match.startUtc ? shortFmt.format(new Date(match.startUtc)) : '';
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
        ? `<a class="map-chip ${cls} has-link" href="https://www.hltv.org/?pageid=188&matchid=${encodeURIComponent(map.stats)}" target="_blank" rel="noopener"${title ? ` title="${esc(title)}"` : ''}>${label}</a>`
        : `<span class="map-chip ${cls}"${hint ? ` title="${esc(hint)}"` : ''}>${label}</span>`;
    }).join('')
    : '';
  const walkover = match.walkover ? '<span class="badge walkover">弃权</span>' : '';
  const comment = match.comment ? `<span class="mr-comment" title="${esc(match.comment)}">${esc(match.comment)}</span>` : '';

  return `
    <article class="match-row${fav ? ' is-fav' : ''}${match.status === 'finished' ? ' is-finished' : ''}">
      <div class="mr-time">${time}<span class="mr-sub">${bo}${date ? `<span class="mr-date">${date}</span>` : ''}</span>${rel ? `<span class="mr-rel">${rel}</span>` : ''}</div>
      ${matchSide(match.team1, 'left')}
      <div class="mr-series">${series}</div>
      ${matchSide(match.team2, 'right')}
      <div class="mr-maps">${maps || '<span class="mr-empty">地图待定</span>'}${comment}</div>
      <div class="mr-badges">${walkover}${statusBadge(match)}</div>
      <div class="mr-event">${tier}<span class="event-name">${esc(match.tournamentName)}</span>${stage ? ` · ${esc(stage)}` : ''}</div>
      <a class="mr-detail" href="match.html?id=${encodeURIComponent(match.id)}" aria-label="查看比赛详情">›</a>
    </article>`;
}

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
      if (['今天', '明天', '昨天'].includes(title)) date = dateFmt.format(new Date(ms));
    }
    return `
      <section class="day-group">
        <h2 class="day-header"><span class="day-title">${esc(title)}</span>
          ${date ? `<span class="day-date">${esc(date)}</span>` : ''}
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
    <span class="next-teams">${esc(next.team1.name)} <span style="color:var(--dim)">vs</span> ${esc(next.team2.name)}</span>
    <span class="next-time">${esc(next.tournamentName)}${next.stage ? ` · ${esc(next.stage)}` : ''} — ${dayLabel(Date.parse(next.startUtc))} ${timeFmt.format(new Date(next.startUtc))}</span>`;
}

/* ---------- 赛事详情面板 ---------- */

function currentEvent() {
  return state.events?.tournaments?.[state.tournament] ?? null;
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
    renderEvent(event);
  } catch (error) {
    panel.innerHTML = `<p class="error">赛事详情加载失败：${esc(error.message)}</p>`;
  }
}

function eventStatus(meta) {
  if (!meta?.startDate || !meta?.endDate) return null;
  const today = keyFmt.format(new Date());
  if (today < meta.startDate) return { key: 'upcoming', label: '未开始' };
  if (today > meta.endDate) return { key: 'finished', label: '已结束' };
  return { key: 'live', label: '进行中' };
}

function renderEvent(event) {
  const panel = $('event-panel');
  const meta = event.meta ?? {};
  const status = eventStatus(meta);
  const statusChip = status ? `<span class="event-status ${status.key}">${status.label}</span>` : '';
  const facts = [];
  if (meta.organizer) facts.push(['主办', meta.organizer]);
  if (meta.type) {
    facts.push(['形式', meta.type === 'Offline' ? '线下' : meta.type === 'Online' ? '线上' : meta.type]);
  }
  if (meta.prizePoolUsd != null) facts.push(['总奖金', formatUsd(meta.prizePoolUsd)]);
  if (meta.teamNumber) facts.push(['队伍', `${meta.teamNumber} 支`]);
  if (meta.startDate || meta.endDate) {
    facts.push(['日期', `${meta.startDate ?? '?'} → ${meta.endDate ?? '?'}`]);
  }
  const place = [meta.city, meta.country].filter(Boolean).join('、');
  if (place) facts.push(['地点', place]);
  if (meta.venue) facts.push(['场馆', meta.venue]);
  if (meta.publisherTier) facts.push(['级别', meta.publisherTier]);

  const factsHtml = facts.map(([label, value]) => `
    <div class="fact"><span class="fact-label">${esc(label)}</span><span class="fact-value">${esc(value)}</span></div>
  `).join('');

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

  const tabs = [
    ['standings', '积分榜'],
    ['bracket', '淘汰赛'],
    ['teams', '参赛队伍'],
    ['awards', '奖金归属'],
  ];
  const tabsHtml = tabs.map(([key, label]) => `
    <button class="panel-tab" type="button" role="tab" data-event-tab="${key}"
      aria-selected="${state.eventTab === key}">${label}</button>
  `).join('');

  panel.innerHTML = `
    <div class="event-head">
      <div class="event-title-line">
        <h2>${esc(event.name)}</h2>
        ${statusChip}
        ${event.tier ? `<span class="tier ${tierClass(event.tier)}">${esc(event.tier)} 级</span>` : ''}
        ${meta.publisherTier ? `<span class="tag">${esc(meta.publisherTier)}</span>` : ''}
        <a class="event-open-link" href="event.html?id=${encodeURIComponent(event.id)}">打开赛事页 →</a>
      </div>
      <div class="event-facts">${factsHtml}</div>
      ${mapPool}
      ${logoStrip}
    </div>
    ${prize}
    <div class="panel-tabs" role="tablist" aria-label="赛事详情">${tabsHtml}</div>
    <div id="event-tab-body" class="tab-body"></div>`;
  renderEventTab();
}

function renderEventTab() {
  const body = $('event-tab-body');
  const event = currentEvent();
  if (!body || !event) return;
  document.querySelectorAll('.panel-tab').forEach((button) => {
    button.setAttribute('aria-selected', String(button.dataset.eventTab === state.eventTab));
  });
  if (state.eventTab === 'bracket') {
    body.innerHTML = renderBracket(event);
  } else if (state.eventTab === 'teams') {
    body.innerHTML = renderTeams(event);
  } else if (state.eventTab === 'awards') {
    body.innerHTML = renderAwards(event);
  } else {
    body.innerHTML = renderStandings(event);
  }
}

function renderStandings(event) {
  const stages = (event.stages ?? []).filter((stage) => stage.standings);
  if (stages.length === 0) return '<p class="muted">暂无积分榜数据。</p>';
  const index = Math.min(state.stageIndex, stages.length - 1);
  const stage = stages[index];
  const stageTabs = stages.map((item, i) => `
    <button class="chip-btn${i === index ? ' active' : ''}" type="button" data-stage-index="${i}"
      aria-pressed="${i === index}">${esc(item.name)}</button>
  `).join('');

  if (!stage.standings.rows.length) {
    return `<div class="stage-tabs">${stageTabs}</div><p class="muted">该阶段暂无已结束的比赛。</p>`;
  }

  const rows = stage.standings.rows.map((row) => {
    const statusClass = row.status === '晋级' ? 'advance' : row.status === '淘汰' ? 'out' : 'pending';
    return `
      <tr>
        <td class="rank">${row.rank}</td>
        <td class="standings-team">
          <button class="team-link" type="button" data-open-team="${esc(row.code)}" data-team-name="${esc(row.name)}">${esc(row.name)}</button>
        </td>
        <td class="record">${row.wins}-${row.losses}</td>
        <td class="maptally">${row.mapWins}-${row.mapLosses}</td>
        <td><span class="status-chip ${statusClass}">${esc(row.status)}</span></td>
      </tr>`;
  }).join('');

  return `
    <div class="stage-tabs">${stageTabs}</div>
    <div class="table-wrap"><table class="standings-table">
      <thead><tr><th>#</th><th>队伍</th><th>胜-负</th><th>地图</th><th>状态</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
    <p class="note">共 ${stage.standings.rows.length} 支队伍；依据已结束比赛自动统计（${stage.standings.winsNeeded} 胜晋级），非官方排名。</p>`;
}

function renderBracket(event) {
  const stage = (event.stages ?? []).find((item) => item.bracket);
  if (!stage) return '<p class="muted">暂无淘汰赛数据。</p>';
  const columns = stage.bracket.rounds.map((round) => `
    <div class="bracket-col">
      <h4 class="bracket-round">${esc(round.name)}</h4>
      <div class="bracket-matches">
        ${round.matches.map((match) => {
    const finished = match.finished || match.winner != null;
    const score1 = finished ? match.score1 : '–';
    const score2 = finished ? match.score2 : '–';
    const winner1 = match.winner === 0 ? ' win' : '';
    const winner2 = match.winner === 1 ? ' win' : '';
    const when = match.date?.startUtc
      ? `${dayLabel(match.date.startUtc)} ${timeFmt.format(new Date(match.date.startUtc))}`
      : '时间待定';
    const hltv = match.hltv
      ? `<a href="https://www.hltv.org/matches/${encodeURIComponent(match.hltv)}" target="_blank" rel="noopener">HLTV</a>`
      : '';
    return `
      <div class="bracket-match">
        <div class="bracket-side${winner1}"><span>${esc(match.team1Name)}</span><span class="bracket-score">${score1}</span></div>
        <div class="bracket-side${winner2}"><span>${esc(match.team2Name)}</span><span class="bracket-score">${score2}</span></div>
        <div class="bracket-meta">${esc(when)}${match.bestOf ? ` · BO${match.bestOf}` : ''} ${hltv}</div>
      </div>`;
  }).join('')}
      </div>
    </div>
  `).join('');
  return `<div class="bracket-scroll"><div class="bracket">${columns}</div></div>`;
}

function renderTeams(event) {
  const participants = event.participants ?? [];
  if (participants.length === 0) return '<p class="muted">暂无参赛队伍数据。</p>';
  const cards = participants.map((team) => {
    const players = (team.players ?? []).filter((player) => player.role !== 'coach');
    const roster = players.slice(0, 5).map((player) => esc(player.id)).join(' · ');
    const extra = players.length > 5 ? ` +${players.length - 5}` : '';
    return `
      <button class="participant-card" type="button" data-open-team="${esc(team.code ?? '')}" data-team-name="${esc(team.name)}">
        ${teamLogo(team.logoPath, team.name, 'participant-logo')}
        <span class="participant-body">
          <span class="participant-name">${esc(team.name)}</span>
          <span class="participant-meta">${team.qualification ? `资格 ${esc(qualificationLabel(team.qualification))}` : '参赛队伍'}</span>
          <span class="participant-roster">${roster}${extra}</span>
        </span>
      </button>`;
  }).join('');
  return `<div class="participant-grid">${cards}</div>`;
}

function renderAwards(event) {
  const rows = event.placements ?? [];
  if (rows.length === 0) return '<p class="muted">暂无奖金归属数据。</p>';
  const body = rows.map((row) => {
    const pending = row.place == null;
    return `
      <tr class="${pending ? 'is-pending' : ''}">
        <td class="award-place">${esc(row.placeLabel)}</td>
        <td class="standings-team">
          <button class="team-link" type="button" data-open-team="${esc(row.code ?? '')}" data-team-name="${esc(row.name)}">${esc(row.name)}</button>
        </td>
        <td class="award-prize">${row.prizeUsd != null ? formatUsd(row.prizeUsd) : '—'}</td>
        <td class="award-stage">${row.stage ? esc(row.stage) : (pending ? '待定' : '')}</td>
      </tr>`;
  }).join('');
  const placed = rows.filter((row) => row.place != null).length;
  return `
    <div class="table-wrap"><table class="standings-table awards-table">
      <thead><tr><th>名次</th><th>队伍</th><th>奖金</th><th>阶段</th></tr></thead>
      <tbody>${body}</tbody>
    </table></div>
    <p class="note">已推导 ${placed} / ${rows.length} 支队伍的名次：依据已结束的淘汰赛对阵反推，再按奖金分配表匹配。瑞士轮阶段被淘汰或比赛尚未结束的队伍显示「待定」。</p>`;
}

/* ---------- 队伍抽屉 ---------- */

function findTeam(code, name) {
  const teams = state.teams?.teams ?? {};
  // hasOwn 挡住 __proto__/constructor 这类原型键，避免渲染伪队伍页。
  if (code && Object.hasOwn(teams, code)) return teams[code];
  const target = normalizeName(name);
  return Object.values(teams)
    .find((team) => normalizeName(team.name) === target || normalizeName(team.page) === target) ?? null;
}

function teamRecord(code) {
  if (!code) return null;
  const matches = (state.data?.matches ?? [])
    .filter((match) => (
      match.status === 'finished'
      && (match.team1.code === code || match.team2.code === code)
    ))
    .sort((a, b) => (Date.parse(b.startUtc ?? 0) || 0) - (Date.parse(a.startUtc ?? 0) || 0));
  let wins = 0;
  let losses = 0;
  for (const match of matches) {
    if (match.winner == null) continue;
    if ((match.winner === 0 && match.team1.code === code)
      || (match.winner === 1 && match.team2.code === code)) wins += 1;
    else losses += 1;
  }
  const recent = matches.slice(0, 5).map((match) => {
    const isTeam1 = match.team1.code === code;
    const won = match.winner != null
      && ((match.winner === 0 && isTeam1) || (match.winner === 1 && !isTeam1));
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
  return { wins, losses, total: matches.length, recent };
}

function standingFor(event, code) {
  if (!event || !code) return null;
  for (const stage of event.stages ?? []) {
    const rows = stage.standings?.rows;
    if (!rows) continue;
    const row = rows.find((item) => item.code === code);
    if (row) return { stage: stage.name, rank: row.rank, status: row.status };
  }
  return null;
}

function renderDrawer(team, participant, event) {
  const name = team?.name || participant?.name || '队伍';
  $('drawer-title').textContent = name;
  $('drawer-logo').innerHTML = teamLogo(
    participant?.logoPath ?? team?.logoPath,
    name,
    'drawer-logo-box',
  );

  const metaParts = [];
  if (team?.region) metaParts.push(team.region);
  const location = [team?.location, team?.location2].filter(Boolean).filter((item, i, arr) => arr.indexOf(item) === i).join(' / ');
  if (location) metaParts.push(location);
  if (participant?.qualification) metaParts.push(`赛区 ${qualificationLabel(participant.qualification)}`);
  $('drawer-meta').textContent = metaParts.join(' · ') || '暂无地区信息';

  const code = team?.code ?? participant?.code;
  const record = teamRecord(code);
  const recordHtml = record && record.total
    ? `<p class="drawer-record">赛事战绩：<strong>${record.wins} 胜 ${record.losses} 负</strong></p>`
    : '';
  const standing = standingFor(event, code);
  const rankHtml = standing
    ? `<p class="drawer-record drawer-rank">本届排名 <strong>#${standing.rank}</strong> · ${esc(standing.stage)}${standing.status ? ` · ${esc(standing.status)}` : ''}</p>`
    : '';
  const recentHtml = record?.recent?.length
    ? `<h3 class="drawer-subtitle">近期战绩</h3>
      <ul class="recent-list">
        ${record.recent.map((item) => `
          <li class="recent-item ${item.won ? 'win' : 'loss'}">
            <span class="recent-date">${item.ms ? shortFmt.format(new Date(item.ms)) : '—'}</span>
            <span class="recent-opp">vs ${esc(item.opponent)}</span>
            <span class="recent-score">${item.own}:${item.other}${item.walkover ? ' 弃权' : ''}</span>
            <span class="recent-result">${item.won ? '胜' : '负'}</span>
          </li>`).join('')}
      </ul>`
    : '';

  const squadById = new Map((team?.squad ?? []).map((player) => [player.id, player]));
  const roster = (participant?.players?.length)
    ? participant.players.map((player) => ({
      ...squadById.get(player.id),
      ...player,
      fullName: player.fullName ?? squadById.get(player.id)?.fullName ?? null,
      flag: player.flag ?? squadById.get(player.id)?.flag ?? null,
    }))
    : (team?.squad ?? []);

  const rosterHtml = roster.length
    ? `<ul class="roster-list">${roster.map((player) => {
      const roles = [];
      if (player.role) roles.push(player.role.toLowerCase() === 'coach' ? '教练' : player.role);
      if (player.igl && !roles.includes('IGL')) roles.push('IGL');
      if (player.status === 'sub') roles.push('替补');
      if (player.played === false) roles.push('未上场');
      if (player.team) roles.push(`来自 ${player.team}`);
      return `
        <li class="roster-item">
          <span class="p-flag">${esc((player.flag ?? '').toUpperCase() || '—')}</span>
          <span class="p-id">${esc(player.id)}</span>
          ${player.fullName ? `<span class="p-name">${esc(player.fullName)}</span>` : ''}
          ${roles.length ? `<span class="p-roles">${roles.map(esc).join(' · ')}</span>` : ''}
        </li>`;
    }).join('')}</ul>`
    : '<p class="muted">暂无阵容信息。</p>';

  const overviewHtml = (recordHtml || rankHtml)
    ? `<h3 class="drawer-subtitle">赛事概况</h3>${recordHtml}${rankHtml}`
    : '';

  const infoRows = [];
  if (team?.coaches?.length) infoRows.push(['教练', team.coaches.map(esc).join(' / ')]);
  if (team?.created) infoRows.push(['成立', esc(team.created)]);
  const social = [];
  if (team?.twitter) {
    social.push(`<a href="${esc(team.twitter)}" target="_blank" rel="noopener">X / Twitter</a>`);
  }
  if (team?.website?.url) {
    social.push(`<a href="${esc(team.website.url)}" target="_blank" rel="noopener">${esc(team.website.label || '官网')}</a>`);
  }
  if (social.length) infoRows.push(['链接', social.join(' · ')]);
  const infoHtml = infoRows.length
    ? `<h3 class="drawer-subtitle">队伍信息</h3><div class="drawer-info">
        ${infoRows.map(([label, value]) => `<div class="info-row"><span class="info-label">${esc(label)}</span><span class="info-value">${value}</span></div>`).join('')}
      </div>`
    : '';

  const teamPageLink = code
    ? `<a class="drawer-more" href="team.html?id=${encodeURIComponent(code)}">查看完整战队资料 →</a>`
    : '';
  $('drawer-body').innerHTML = `${overviewHtml}${infoHtml}${recentHtml}<h3 class="drawer-subtitle">阵容</h3>${rosterHtml}${teamPageLink}`;

  const link = $('drawer-link');
  const page = participant?.page || team?.page;
  if (page) {
    link.href = `https://liquipedia.net/counterstrike/${encodeURI(page)}`;
    link.hidden = false;
  } else {
    link.hidden = true;
    // 不清掉 href 会残留上一个队伍的外链。
    link.removeAttribute('href');
  }
}

/** 抽屉打开时把背景设为 inert，避免 Tab/读屏进入被遮挡内容。 */
function setBackgroundInert(inert) {
  document.querySelectorAll('body > header, body > main, body > footer').forEach((node) => {
    node.inert = inert;
  });
}

async function openTeam(code, name) {
  const drawer = $('drawer');
  if (drawer.hidden) state.lastFocus = document.activeElement;
  drawer.hidden = false;
  document.body.classList.add('drawer-open');
  setBackgroundInert(true);
  $('drawer-title').textContent = name || '队伍';
  $('drawer-meta').textContent = '';
  $('drawer-body').innerHTML = '<p class="muted">正在载入队伍资料…</p>';
  $('drawer-link').hidden = true;
  drawer.querySelector('.drawer-panel')?.focus();

  try {
    // 先用 teams.json 渲染抽屉，不为一支队伍阻塞下载整份 events.json。
    await ensureTeams();
    const participantOf = (event) => event?.participants?.find((item) => (
      (code && item.code === code) || (name && normalizeName(item.name) === normalizeName(name))
    )) ?? null;
    const event = currentEvent() ?? Object.values(state.events?.tournaments ?? {})[0] ?? null;
    const participant = participantOf(event);
    renderDrawer(findTeam(code, name ?? participant?.name), participant, event);
    // events 尚未加载时后台补齐参赛队信息，抽屉关闭后不再回写。
    if (!state.events) {
      ensureEvents().then((events) => {
        if (drawer.hidden) return;
        const ev = currentEvent() ?? Object.values(events.tournaments ?? {})[0] ?? null;
        const person = participantOf(ev);
        if (person) renderDrawer(findTeam(code, name ?? person.name), person, ev);
      }).catch(() => {});
    }
  } catch (error) {
    $('drawer-body').innerHTML = `<p class="error">队伍资料加载失败：${esc(error.message)}</p>`;
  }
}

function closeDrawer() {
  const drawer = $('drawer');
  if (drawer.hidden) return;
  drawer.hidden = true;
  document.body.classList.remove('drawer-open');
  setBackgroundInert(false);
  if (state.lastFocus?.focus) state.lastFocus.focus();
  state.lastFocus = null;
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

function render() {
  const data = state.data;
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
  if (!state.data?.generatedAt) return;
  const diff = Date.now() - Date.parse(state.data.generatedAt);
  const minutes = Math.max(0, Math.round(diff / 60000));
  let label;
  if (minutes < 1) label = '刚刚更新';
  else if (minutes < 60) label = `${minutes} 分钟前更新`;
  else label = `${Math.round(minutes / 60)} 小时前更新`;
  const stale = minutes > 360;
  $('updated').textContent = stale ? `${label}（可能已过期）` : label;
}

async function load(bustCache = false) {
  const errorBox = $('error');
  try {
    if (bustCache) {
      state.events = null;
      state.eventsPromise = null;
      state.teams = null;
      state.teamsPromise = null;
    }
    // 轮询不再强制绕缓存：no-cache 会带条件请求，内容未变时拿 304，省下数百 KB。
    const res = await fetch(`${DATA_URL}${bustCache ? `?t=${Date.now()}` : ''}`, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    // 兼容旧数据：不再展示按时间推断的「进行中」，统一归入「待定」。
    for (const match of data.matches ?? []) {
      if (match.status === 'live') match.status = 'unknown';
    }
    const previousGeneratedAt = state.data?.generatedAt ?? null;
    state.data = data;
    errorBox.hidden = true;
    // generatedAt 未变说明内容完全一致（同内容会沿用旧时间戳），无需重建选项和重绘 170 场。
    if (!bustCache && previousGeneratedAt && data.generatedAt === previousGeneratedAt) {
      renderUpdated();
      return;
    }
    // 赛程内容变了：赛事详情/队伍缓存必须失效，否则长开标签页的赛事面板会一直用
    // 会话起点的旧数据，自动新增的赛事还会在旧 events 里查不到而被静默隐藏。
    state.events = null;
    state.eventsPromise = null;
    state.teams = null;
    state.teamsPromise = null;
    buildOptions(data);
    // 只有一个赛事时默认选中；仅首次自动选择，不能覆盖用户手动切的“全部赛事”。
    if (!state.autoSelected && !state.tournament && data.tournaments.length === 1) {
      state.autoSelected = true;
      state.tournament = data.tournaments[0].id;
      $('tournament').value = state.tournament;
    }
    render();
    renderUpdated();
    document.title = data.tournaments.length === 1
      ? `${data.tournaments[0].name} · CS2 赛事日程`
      : 'CS2 赛事日程';
    refreshEventPanel();
  } catch (error) {
    errorBox.hidden = false;
    errorBox.textContent = `数据加载失败：${error.message}。请稍后刷新。`;
    $('updated').textContent = '数据不可用';
  }
}

let searchTimer;
$('search').addEventListener('input', (event) => {
  state.query = event.target.value.trim().toLowerCase();
  state.finishedLimit = FINISHED_PAGE;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(render, 120);
});

$('tournament').addEventListener('change', (event) => {
  state.tournament = event.target.value;
  state.finishedLimit = FINISHED_PAGE;
  state.stageIndex = 0;
  render();
  refreshEventPanel();
});

$('team').addEventListener('change', (event) => {
  state.team = event.target.value;
  state.finishedLimit = FINISHED_PAGE;
  render();
});

$('fav-only').addEventListener('click', (event) => {
  state.favOnly = !state.favOnly;
  event.currentTarget.setAttribute('aria-pressed', String(state.favOnly));
  state.finishedLimit = FINISHED_PAGE;
  render();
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
    render();
  });
});

$('more-finished').addEventListener('click', () => {
  state.finishedLimit += FINISHED_PAGE;
  render();
});

$('refresh').addEventListener('click', () => load(true));

document.addEventListener('click', (event) => {
  const statusTab = event.target.closest('.status-tab');
  if (statusTab) {
    if (state.status === statusTab.dataset.status) return;
    state.status = statusTab.dataset.status;
    state.finishedLimit = FINISHED_PAGE;
    render();
    return;
  }

  const favButton = event.target.closest('.fav-btn');
  if (favButton) {
    const code = favButton.dataset.code;
    if (!code) return;
    if (favorites.has(code)) favorites.delete(code);
    else favorites.add(code);
    saveFavorites();
    render();
    return;
  }

  const closeButton = event.target.closest('#drawer-close, [data-close-drawer]');
  if (closeButton) {
    closeDrawer();
    return;
  }

  const tabButton = event.target.closest('[data-event-tab]');
  if (tabButton) {
    state.eventTab = tabButton.dataset.eventTab;
    renderEventTab();
    return;
  }

  const stageButton = event.target.closest('[data-stage-index]');
  if (stageButton) {
    state.stageIndex = Number(stageButton.dataset.stageIndex);
    renderEventTab();
    return;
  }

  const teamButton = event.target.closest('[data-open-team]');
  if (teamButton) {
    openTeam(teamButton.dataset.openTeam ?? '', teamButton.dataset.teamName ?? '');
  }
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !$('drawer').hidden) {
    event.preventDefault();
    closeDrawer();
    return;
  }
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
