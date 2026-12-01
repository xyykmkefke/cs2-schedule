/* 独立页面（赛事 / 比赛 / 战队）共享逻辑：无框架、无依赖。 */

const TZ = 'Asia/Shanghai';
const DATA_URL = 'data/schedule.json';
const EVENTS_URL = 'data/events.json';
const TEAMS_URL = 'data/teams.json';

const fmtTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false,
});
const fmtDate = new Intl.DateTimeFormat('zh-CN', {
  timeZone: TZ, month: '2-digit', day: '2-digit', weekday: 'short',
});
const fmtShort = new Intl.DateTimeFormat('zh-CN', {
  timeZone: TZ, month: '2-digit', day: '2-digit',
});
const fmtKey = new Intl.DateTimeFormat('en-CA', {
  timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
});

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

const app = { schedule: null, events: null, teams: null };
const cache = {};
let eventStageIndex = 0;

const $ = (id) => document.getElementById(id);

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

function regionLabel(value) {
  if (!value) return '';
  return REGION_LABELS[String(value).toLowerCase()] ?? value;
}

function initials(name) {
  const parts = String(name ?? '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

function teamLogo(url, name, className = 'team-logo') {
  const image = url
    ? `<img src="${esc(url)}" alt="" loading="lazy" decoding="async" onerror="this.remove()">`
    : '';
  return `<span class="${className}"><span class="logo-fallback">${esc(initials(name))}</span>${image}</span>`;
}

function teamAnchor(code, name) {
  if (!code) return esc(name);
  return `<a class="team-link" href="team.html?id=${encodeURIComponent(code)}">${esc(name)}</a>`;
}

function teamLogoFor(code) {
  return app.schedule?.teams?.[code]?.logoPath ?? app.teams?.teams?.[code]?.logoPath ?? null;
}

async function fetchJson(url) {
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function loadSchedule() {
  if (!cache.schedule) cache.schedule = fetchJson(DATA_URL);
  return cache.schedule;
}

function loadEvents() {
  if (!cache.events) cache.events = fetchJson(EVENTS_URL);
  return cache.events;
}

function loadTeams() {
  if (!cache.teams) cache.teams = fetchJson(TEAMS_URL);
  return cache.teams;
}

/** 顶栏数据时效：与首页一致，超过 6 小时标记为可能过期。 */
function markUpdated() {
  const box = document.querySelector('.meta .updated');
  const generatedAt = app.schedule?.generatedAt;
  if (!box || !generatedAt) return;
  const minutes = Math.max(0, Math.round((Date.now() - Date.parse(generatedAt)) / 60000));
  let label;
  if (minutes < 1) label = '刚刚更新';
  else if (minutes < 60) label = `${minutes} 分钟前更新`;
  else label = `${Math.round(minutes / 60)} 小时前更新`;
  if (minutes > 360) label += '（可能已过期）';
  box.textContent = `${label} · 数据来自 Liquipedia`;
}

function param(name) {
  return new URLSearchParams(location.search).get(name);
}

function showError(error) {
  const box = $('page-status');
  if (box) {
    box.hidden = false;
    box.classList.add('error');
    box.textContent = `加载失败：${error.message}`;
  }
  console.error(error);
}

function dayKey(ms) {
  return fmtKey.format(new Date(ms));
}

function dayLabel(ms) {
  const now = Date.now();
  const key = dayKey(ms);
  if (key === dayKey(now)) return '今天';
  if (key === dayKey(now + 86400000)) return '明天';
  if (key === dayKey(now - 86400000)) return '昨天';
  return fmtDate.format(new Date(ms));
}

function matchWhen(match) {
  if (!match.startUtc) return '时间待定';
  return `${fmtShort.format(new Date(match.startUtc))} ${fmtTime.format(new Date(match.startUtc))}`;
}

function statusBadge(status) {
  const map = {
    upcoming: ['upcoming', '即将开始'],
    finished: ['finished', '已结束'],
    unknown: ['unknown', '待定'],
  };
  const [cls, text] = map[status] ?? map.unknown;
  return `<span class="badge ${cls}">${text}</span>`;
}

function eventStatus(meta) {
  const today = fmtKey.format(new Date());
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

function mapHalfHint(map) {
  const half = map.half;
  if (!half) return '';
  const { t1t, t1ct, t2t, t2ct } = half;
  if (t1t + t1ct + t2t + t2ct === 0) return '';
  if (map.firstSide === 'ct') return `上半 ${t1ct}:${t2t} · 下半 ${t1t}:${t2ct}`;
  if (map.firstSide === 't') return `上半 ${t1t}:${t2ct} · 下半 ${t1ct}:${t2t}`;
  return `T/CT ${t1t}+${t1ct} : ${t2t}+${t2ct}`;
}

function mapStatsUrl(map) {
  if (!map.stats) return null;
  return `https://www.hltv.org/?pageid=188&matchid=${encodeURIComponent(map.stats)}`;
}

function recordFor(code) {
  const matches = (app.schedule?.matches ?? []).filter((match) => (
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
  return (app.schedule?.matches ?? [])
    .filter((match) => (
      match.status === 'finished'
      && match.id !== excludeId
      && (match.team1.code === code || match.team2.code === code)
    ))
    .sort((a, b) => (Date.parse(b.startUtc ?? 0) || 0) - (Date.parse(a.startUtc ?? 0) || 0))
    .slice(0, limit)
    .map((match) => {
      const isTeam1 = match.team1.code === code;
      const won = match.winner != null
        && ((match.winner === 0 && isTeam1) || (match.winner === 1 && !isTeam1));
      return {
        id: match.id,
        ms: match.startUtc ? Date.parse(match.startUtc) : null,
        opponent: isTeam1 ? match.team2.name : match.team1.name,
        opponentCode: isTeam1 ? match.team2.code : match.team1.code,
        own: isTeam1 ? match.score1 : match.score2,
        other: isTeam1 ? match.score2 : match.score1,
        won,
        walkover: match.walkover,
      };
    });
}

function findEventForMatch(match) {
  return app.events?.tournaments?.[match.tournamentId] ?? null;
}

function findTeam(code) {
  if (!code) return null;
  const teams = app.teams?.teams ?? {};
  if (teams[code]) return teams[code];
  const target = normalizeName(code);
  return Object.values(teams)
    .find((team) => normalizeName(team.code) === target || normalizeName(team.name) === target) ?? null;
}

function standingFor(code) {
  const result = [];
  for (const event of Object.values(app.events?.tournaments ?? {})) {
    for (const stage of event.stages ?? []) {
      const row = stage.standings?.rows?.find((item) => item.code === code);
      if (row) result.push({ event, stage, row });
    }
  }
  return result;
}

/* ---------- 共用渲染块 ---------- */

function teamStrip(participants, limit = 24) {
  const withLogo = (participants ?? []).filter((team) => team.logoPath);
  if (withLogo.length === 0) return '';
  const shown = withLogo.slice(0, limit);
  return `
    <div class="team-strip">
      <span class="fact-label">参赛队伍</span>
      <div class="team-strip-logos">
        ${shown.map((team) => `<a class="strip-item" href="team.html?id=${encodeURIComponent(team.code ?? '')}"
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

function renderStandings(stage) {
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
      ? `${dayLabel(match.date.startUtc)} ${fmtTime.format(new Date(match.date.startUtc))}`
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
    <a class="match-line${match.status === 'finished' ? ' is-finished' : ''}" href="match.html?id=${encodeURIComponent(match.id)}">
      <span class="ml-when">${esc(matchWhen(match))}</span>
      <span class="ml-teams">${teams}${maps}</span>
      <span class="ml-meta">${match.bestOf ? `BO${match.bestOf}` : ''}${match.stage ? ` · ${esc(match.stage)}` : ''}</span>
      ${statusBadge(match.status)}
    </a>`;
}

function groupMatches(matches) {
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
  for (const group of list) {
    group.matches.sort((a, b) => (a.startUtc ? Date.parse(a.startUtc) : Infinity) - (b.startUtc ? Date.parse(b.startUtc) : Infinity));
  }
  return list;
}

function renderMatchGroups(matches) {
  if (matches.length === 0) return '<p class="muted">该赛事暂无赛程数据。</p>';
  return groupMatches(matches).map((group) => {
    const first = group.matches.find((match) => match.startUtc);
    const title = group.key === 'tbd' || !first ? '时间待定' : dayLabel(Date.parse(first.startUtc));
    const date = group.key === 'tbd' ? '' : first ? fmtDate.format(new Date(first.startUtc)) : '';
    return `
      <section class="day-group">
        <h2 class="day-header"><span class="day-title">${esc(title)}</span>
          ${date ? `<span class="day-date">${esc(date)}</span>` : ''}
          <span class="day-count">${group.matches.length} 场</span>
        </h2>
        <div class="match-lines">${group.matches.map(matchLine).join('')}</div>
      </section>`;
  }).join('');
}

/* ---------- 赛事列表页 ---------- */

async function initEventsPage() {
  [app.schedule, app.events] = await Promise.all([loadSchedule(), loadEvents()]);
  const grid = $('event-grid');
  const tournaments = app.schedule.tournaments ?? [];
  if (tournaments.length === 0) {
    grid.innerHTML = '<p class="muted">暂无已登记赛事。</p>';
    return;
  }
  grid.innerHTML = tournaments.map((summary) => {
    const event = app.events.tournaments?.[summary.id];
    const meta = event?.meta ?? summary;
    const status = eventStatus(meta);
    const participants = event?.participants ?? [];
    const logos = participants.filter((team) => team.logoPath).slice(0, 12);
    return `
      <a class="event-card" href="event.html?id=${encodeURIComponent(summary.id)}">
        <div class="event-card-head">
          <span class="event-status ${status.key}">${status.label}</span>
          ${summary.tier ? `<span class="tier ${tierClass(summary.tier)}">${esc(summary.tier)} 级</span>` : ''}
        </div>
        <h2>${esc(summary.name)}</h2>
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

/* ---------- 赛事详情页 ---------- */

async function initEventPage() {
  const id = param('id');
  [app.schedule, app.events] = await Promise.all([loadSchedule(), loadEvents()]);
  const event = app.events.tournaments?.[id];
  if (!event) throw new Error('未找到该赛事');
  const summary = app.schedule.tournaments?.find((item) => item.id === id) ?? event;
  const meta = event.meta ?? summary;

  $('event-hero').innerHTML = `
    <section class="event-panel">
      <div class="event-head">
        <div class="event-title-line">
          <h1>${esc(event.name)}</h1>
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
          <a class="ghost-btn" href="${esc(`https://liquipedia.net/counterstrike/${encodeURI(event.eventPage ?? '')}`)}" target="_blank" rel="noopener">在 Liquipedia 查看</a>
        </div>
      </div>
    </section>`;

  const tabs = [['overview', '概览'], ['matches', '赛程'], ['data', '数据']];
  const initial = ['overview', 'matches', 'data'].includes(param('tab')) ? param('tab') : 'overview';
  $('event-tabs').innerHTML = tabs.map(([key, label]) => `
    <button class="panel-tab" type="button" data-tab="${key}" aria-selected="${key === initial}">${label}</button>`).join('');

  const renderTab = (tab) => {
    document.querySelectorAll('.panel-tab').forEach((button) => {
      button.setAttribute('aria-selected', String(button.dataset.tab === tab));
    });
    const url = new URL(location.href);
    if (tab === 'overview') url.searchParams.delete('tab');
    else url.searchParams.set('tab', tab);
    history.replaceState(null, '', url);
    if (tab === 'matches') {
      $('event-body').innerHTML = renderMatchGroups(
        (app.schedule.matches ?? []).filter((match) => match.tournamentId === event.id),
      );
    } else if (tab === 'data') {
      $('event-body').innerHTML = renderEventData(event);
    } else {
      $('event-body').innerHTML = renderEventOverview(event);
    }
  };

  $('event-tabs').addEventListener('click', (clickEvent) => {
    const button = clickEvent.target.closest('[data-tab]');
    if (button) renderTab(button.dataset.tab);
  });
  $('event-body').addEventListener('click', (clickEvent) => {
    const button = clickEvent.target.closest('[data-stage]');
    if (!button) return;
    eventStageIndex = Number(button.dataset.stage);
    $('event-body').innerHTML = renderEventOverview(event);
  });
  eventStageIndex = 0;
  renderTab(initial);
}

function fact(label, value) {
  if (!value) return '';
  return `<div class="fact"><span class="fact-label">${esc(label)}</span><span class="fact-value">${esc(value)}</span></div>`;
}

function renderEventOverview(event) {
  const stages = (event.stages ?? []).filter((stage) => stage.standings || stage.bracket);
  if (stages.length === 0) return '<p class="muted">暂无阶段数据。</p>';
  const index = Math.min(eventStageIndex, stages.length - 1);
  const stage = stages[index];
  const leftTitle = stage.standings ? '积分榜' : '淘汰赛';
  const rightTitle = stage.standings && stage.bracket ? '淘汰赛对阵' : '奖金分配';
  const rightBody = stage.standings && stage.bracket
    ? renderBracket(stage)
    : renderPrizes(event.prizes);
  return `${stageTabs(stages, index)}
    <div class="overview-grid">
      <section class="detail-section">
        <h2 class="detail-title">${leftTitle}</h2>
        ${stage.standings ? renderStandings(stage) : renderBracket(stage)}
      </section>
      <aside class="detail-section">
        <h2 class="detail-title">${rightTitle}</h2>
        ${rightBody}
      </aside>
    </div>`;
}

function renderEventData(event) {
  const matches = (app.schedule.matches ?? []).filter((match) => match.tournamentId === event.id);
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
        <h2 class="detail-title">奖金归属</h2>
        ${renderPlacements(event)}
      </section>
      <aside class="detail-section">
        <h2 class="detail-title">赛事战绩</h2>
        ${rows.length ? `<div class="table-wrap"><table class="standings-table">
          <thead><tr><th>队伍</th><th>胜-负</th><th>胜率</th></tr></thead>
          <tbody>${rows.map((row) => {
    const played = row.wins + row.losses;
    return `<tr><td class="standings-team">${teamAnchor(row.code, row.name)}</td>
              <td class="record">${row.wins}-${row.losses}</td>
              <td class="maptally">${played ? Math.round((row.wins / played) * 100) : 0}%</td></tr>`;
  }).join('')}</tbody>
        </table></div>` : '<p class="muted">暂无已结束比赛。</p>'}
        <h2 class="detail-title">奖金分配</h2>
        ${renderPrizes(event.prizes)}
      </aside>
    </div>`;
}

/* ---------- 比赛详情页 ---------- */

async function initMatchPage() {
  const id = param('id');
  [app.schedule, app.events] = await Promise.all([loadSchedule(), loadEvents()]);
  const match = (app.schedule.matches ?? []).find((item) => item.id === id);
  if (!match) throw new Error('未找到该场比赛');
  const event = findEventForMatch(match);

  const score = match.status === 'finished'
    ? `<span class="score-num">${match.score1}</span><span class="score-sep">:</span><span class="score-num">${match.score2}</span>`
    : '<span class="score-vs">VS</span>';
  $('match-hero').innerHTML = `
    <section class="event-panel">
      <div class="match-hero-top">
        <a class="back-link" href="${event ? `event.html?id=${encodeURIComponent(event.id)}` : 'index.html'}">${event ? `← ${esc(event.name)}` : '← 返回赛程'}</a>
        <span class="match-hero-tags">${statusBadge(match.status)}${match.bestOf ? `<span class="bo-tag">BO${match.bestOf}</span>` : ''}</span>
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
        <a class="ghost-btn" href="${esc(match.pageUrl)}" target="_blank" rel="noopener">Liquipedia 页面</a>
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
        <h2 class="detail-title">地图与比分</h2>
        ${maps ? `<div class="map-list">${maps}</div>` : '<p class="muted">暂无地图明细。</p>'}
        <p class="note">Liquipedia 不提供本场选手 K-D/ADR/KAST 等单图统计，也不提供 BP/veto；可点「HLTV 单图数据」查看。</p>
      </section>
      <aside class="detail-section">
        <h2 class="detail-title">比赛信息</h2>
        <div class="event-facts">
          ${fact('赛事', event?.name ?? match.tournamentName)}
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
        <h3>${teamAnchor(code, name)}</h3>
        <span>${record.wins} 胜 ${record.losses} 负</span>
      </div>
      ${recent.length ? `<ul class="recent-list">${recent.map((item) => `
        <li class="recent-item ${item.won ? 'win' : 'loss'}">
          <span class="recent-date">${item.ms ? fmtShort.format(new Date(item.ms)) : '—'}</span>
          <span class="recent-opp">vs ${esc(item.opponent)}</span>
          <span class="recent-score">${item.own}:${item.other}</span>
          <span class="recent-result">${item.won ? '胜' : '负'}</span>
        </li>`).join('')}</ul>` : '<p class="muted">暂无近期战绩。</p>'}
    </div>`;
}

/* ---------- 战队列表页 ---------- */

async function initTeamsPage() {
  [app.schedule, app.teams] = await Promise.all([loadSchedule(), loadTeams()]);
  const teams = Object.values(app.teams.teams ?? {})
    .filter((team) => team.name)
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  const regions = [...new Set(teams.map((team) => team.region).filter(Boolean))].sort();
  $('team-region').innerHTML = '<option value="">全部赛区</option>'
    + regions.map((region) => `<option value="${esc(region)}">${esc(regionLabel(region))}</option>`).join('');

  const render = () => {
    const query = $('team-search').value.trim().toLowerCase();
    const region = $('team-region').value;
    const list = teams.filter((team) => (
      (!region || team.region === region)
      && (!query || team.name.toLowerCase().includes(query) || String(team.code).toLowerCase().includes(query))
    ));
    $('team-grid').innerHTML = list.length ? list.map((team) => {
      const record = recordFor(team.code);
      const roster = (team.squad ?? []).length;
      const logo = team.logoPath ?? app.schedule.teams?.[team.code]?.logoPath;
      return `
        <a class="team-card" href="team.html?id=${encodeURIComponent(team.code ?? '')}">
          ${teamLogo(logo, team.name, 'team-card-logo')}
          <span class="team-card-main">
            <span class="team-card-name">${esc(team.name)}</span>
            <span class="team-card-meta">${esc(regionLabel(team.region) || '赛区待定')}${roster ? ` · ${roster} 人阵容` : ''}</span>
          </span>
          <span class="team-card-record">${record.total ? `${record.wins}-${record.losses}` : '—'}</span>
        </a>`;
    }).join('') : '<p class="muted">没有符合条件的战队。</p>';
  };

  $('team-search').addEventListener('input', render);
  $('team-region').addEventListener('change', render);
  render();
}

/* ---------- 战队详情页 ---------- */

async function initTeamPage() {
  const id = param('id');
  [app.schedule, app.events, app.teams] = await Promise.all([loadSchedule(), loadEvents(), loadTeams()]);
  const team = findTeam(id);
  if (!team) throw new Error('未找到该战队');
  const code = team.code;
  const record = recordFor(code);
  const standings = standingFor(code);
  const honors = [];
  for (const event of Object.values(app.events.tournaments ?? {})) {
    for (const row of event.placements ?? []) {
      if (row.code === code && row.place != null) {
        honors.push({ event, row });
      }
    }
  }

  $('team-hero').innerHTML = `
    <section class="event-panel">
      <div class="team-hero">
        ${teamLogo(team.logoPath ?? app.schedule.teams?.[code]?.logoPath, team.name, 'team-hero-logo')}
        <div class="team-hero-main">
          <p class="eyebrow">TEAM</p>
          <h1>${esc(team.name)}</h1>
          <p class="team-hero-meta">${esc([regionLabel(team.region), team.location, team.location2].filter(Boolean).filter((item, index, list) => list.indexOf(item) === index).join(' · ') || '暂无地区信息')}</p>
          <div class="event-facts">
            ${team.created ? fact('成立', team.created) : ''}
            ${record.total ? fact('近期战绩', `${record.wins} 胜 ${record.losses} 负`) : ''}
            ${team.coaches?.length ? fact('教练', team.coaches.join(' / ')) : ''}
          </div>
          <div class="hero-actions">
            ${team.twitter ? `<a class="ghost-btn" href="${esc(team.twitter)}" target="_blank" rel="noopener">X / Twitter</a>` : ''}
            ${team.website?.url ? `<a class="ghost-btn" href="${esc(team.website.url)}" target="_blank" rel="noopener">${esc(team.website.label || '官网')}</a>` : ''}
            <a class="ghost-btn" href="${esc(`https://liquipedia.net/counterstrike/${encodeURI(team.page ?? '')}`)}" target="_blank" rel="noopener">Liquipedia</a>
          </div>
        </div>
      </div>
    </section>`;

  const recent = recentFor(code, 8);
  $('team-body').innerHTML = `
    <section class="detail-section">
      <h2 class="detail-title">阵容</h2>
      ${(team.squad ?? []).length ? `<ul class="roster-list">${team.squad.map((player) => `
        <li class="roster-item">
          <span class="p-flag">${esc((player.flag ?? '').toUpperCase() || '—')}</span>
          <span class="p-id">${esc(player.id)}</span>
          ${player.fullName ? `<span class="p-name">${esc(player.fullName)}</span>` : ''}
          ${player.role || player.igl ? `<span class="p-roles">${esc(player.igl ? 'IGL' : player.role)}</span>` : ''}
        </li>`).join('')}</ul>` : '<p class="muted">暂无阵容信息。</p>'}
      <h2 class="detail-title">近期比赛</h2>
      ${recent.length ? `<ul class="recent-list">${recent.map((item) => `
        <li class="recent-item ${item.won ? 'win' : 'loss'}">
          <a class="recent-date" href="match.html?id=${encodeURIComponent(item.id)}">${item.ms ? fmtShort.format(new Date(item.ms)) : '—'}</a>
          <span class="recent-opp">vs ${esc(item.opponent)}</span>
          <span class="recent-score">${item.own}:${item.other}</span>
          <span class="recent-result">${item.won ? '胜' : '负'}</span>
        </li>`).join('')}</ul>` : '<p class="muted">暂无已结束比赛。</p>'}
    </section>
    <aside class="detail-section">
      <h2 class="detail-title">赛事表现</h2>
      ${standings.length ? standings.map((item) => `
        <p class="drawer-record">${esc(item.event.name)} · ${esc(item.stage.name)}：
          <strong>#${item.row.rank}</strong> · ${esc(item.row.status)}</p>`).join('') : '<p class="muted">暂无赛事排名。</p>'}
      <h2 class="detail-title">历史名次</h2>
      ${honors.length ? `<div class="table-wrap"><table class="standings-table">
        <thead><tr><th>名次</th><th>赛事</th><th>奖金</th></tr></thead>
        <tbody>${honors.map(({ event, row }) => `
          <tr><td class="award-place">${esc(row.placeLabel)}</td>
            <td><a class="team-link" href="event.html?id=${encodeURIComponent(event.id)}">${esc(event.name)}</a></td>
            <td class="award-prize">${row.prizeUsd != null ? formatUsd(row.prizeUsd) : '—'}</td></tr>`).join('')}</tbody>
      </table></div>` : '<p class="muted">该队暂无已产生的赛事名次。</p>'}
      <p class="note">名次依据已结束的淘汰赛对阵推导；未产生结果时显示为空。</p>
    </aside>`;
}

/* ---------- 启动 ---------- */

const pageInitializers = {
  events: initEventsPage,
  event: initEventPage,
  match: initMatchPage,
  teams: initTeamsPage,
  team: initTeamPage,
};

const pageName = document.body.dataset.page;
if (pageInitializers[pageName]) {
  pageInitializers[pageName]().then(markUpdated).catch(showError);
}
