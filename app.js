/* CS2 赛事日程 —— 无框架、无依赖的前端逻辑。 */

const DATA_URL = 'data/schedule.json';
const EVENTS_URL = 'data/events.json';
const TEAMS_URL = 'data/teams.json';
const FAV_KEY = 'cs2.favTeams';
const TZ = 'Asia/Shanghai';
const FINISHED_PAGE = 12;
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
  finishedLimit: FINISHED_PAGE,
  eventTab: 'standings',
  stageIndex: 0,
  lastFocus: null,
};

const favorites = new Set(loadFavorites());
const timeFmt = new Intl.DateTimeFormat('zh-CN', {
  timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false,
});
const dateFmt = new Intl.DateTimeFormat('zh-CN', {
  timeZone: TZ, month: '2-digit', day: '2-digit', weekday: 'short',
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

function qualificationLabel(value) {
  if (!value) return '';
  return QUALIFICATION_LABELS[String(value).toLowerCase()] ?? String(value).toUpperCase();
}

async function fetchJson(url) {
  const res = await fetch(url, { cache: 'no-store' });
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

function mapHalfLine(match) {
  if (!match.maps?.length) return '';
  const parts = match.maps
    .map((map) => ({ map, hint: mapHalfHint(map) }))
    .filter((item) => item.hint)
    .map((item) => `${item.map.name || '地图'} ${item.hint}`);
  if (parts.length === 0) return '';
  return `<div class="map-halves">半场：${parts.map(esc).join(' · ')}</div>`;
}

function teamNameFor(code, fallback) {
  return state.data?.teams?.[code]?.name ?? fallback ?? (code ? code.toUpperCase() : '待定');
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

function sourceTime(match) {
  if (!match.startUtc || match.timezone?.offsetHours == null) return '';
  const shifted = new Date(Date.parse(match.startUtc) + match.timezone.offsetHours * 3600000);
  const hh = String(shifted.getUTCHours()).padStart(2, '0');
  const mm = String(shifted.getUTCMinutes()).padStart(2, '0');
  const prefix = match.timezone.certain ? '' : '推定 ';
  return `${prefix}源 ${match.timezone.abbr ?? 'UTC'} ${hh}:${mm}`;
}

function statusBadge(match) {
  const map = {
    live: ['live', '进行中'],
    upcoming: ['upcoming', '即将开始'],
    finished: ['finished', '已结束'],
    unknown: ['unknown', '时间待定'],
  };
  const [cls, text] = map[match.status] ?? map.unknown;
  return `<span class="badge ${cls}">${text}</span>`;
}

function teamRow(match, side) {
  const team = side === 1 ? match.team1 : match.team2;
  const score = side === 1 ? match.score1 : match.score2;
  const isWinner = match.winner === side - 1 && match.status === 'finished';
  const isLoser = match.winner != null && match.winner !== side - 1 && match.status === 'finished';
  const fav = favorites.has(team.code);
  const logo = state.data?.teams?.[team.code]?.logoPath;
  const name = `<button class="team-link" type="button" data-open-team="${esc(team.code)}" data-team-name="${esc(team.name)}">${esc(team.name)}</button>`;
  const scoreText = match.status === 'upcoming' || match.status === 'unknown' ? '–' : String(score);
  return `
    <div class="team-row${isWinner ? ' winner' : ''}${isLoser ? ' loser' : ''}">
      <button class="fav-btn" type="button" data-code="${esc(team.code)}"
        aria-pressed="${fav}" aria-label="${fav ? '取消关注' : '关注'} ${esc(team.name)}">★</button>
      ${teamLogo(logo, team.name)}
      <span class="team-name">${name}</span>
      <span class="team-score">${scoreText}</span>
    </div>`;
}

function matchCard(match) {
  const fav = favorites.has(match.team1.code) || favorites.has(match.team2.code);
  const tier = match.tier ? `<span class="tier">${esc(match.tier)} 级</span>` : '';
  const round = match.round ? ` · 第 ${match.round} 轮` : '';
  const stage = match.stage ? ` · ${esc(match.stage)}${round}` : '';
  const bo = match.bestOf ? ` · BO${match.bestOf}` : '';
  const maps = match.maps.length
    ? `<span class="maps">${match.maps.map((map) => {
      const cls = map.score1 > map.score2 ? 'win1' : map.score2 > map.score1 ? 'win2' : '';
      const hint = mapHalfHint(map);
      return `<span class="map-chip ${cls}"${hint ? ` title="${esc(hint)}"` : ''}>${esc(map.name || '地图')} ${map.score1}:${map.score2}</span>`;
    }).join('')}</span>`
    : '';

  let when;
  if (match.startUtc) {
    const rel = relativeLabel(match);
    when = `<span class="when"><strong>${dayLabel(Date.parse(match.startUtc))} ${timeFmt.format(new Date(match.startUtc))}</strong>
      <span class="tz-note">${esc(sourceTime(match))}</span>
      ${rel ? `<span class="tz-note">· ${rel}</span>` : ''}</span>`;
  } else {
    when = `<span class="when"><strong class="uncertain">时间待定</strong></span>`;
  }

  const hltv = match.hltv
    ? `<a href="https://www.hltv.org/matches/${encodeURIComponent(match.hltv)}" target="_blank" rel="noopener">HLTV</a>`
    : '';
  const walkover = match.walkover ? '<span class="badge walkover">弃权</span>' : '';

  return `
    <article class="match-card${fav ? ' is-fav' : ''}">
      <div class="card-top">
        <div class="event-line">${tier}<span class="event-name">${esc(match.tournamentName)}</span>${stage}${bo}</div>
        <span class="badge-group">${walkover}${statusBadge(match)}</span>
      </div>
      <div class="teams">
        ${teamRow(match, 1)}
        ${teamRow(match, 2)}
      </div>
      <div class="card-bottom">
        ${when}
        ${maps}
        ${mapHalfLine(match)}
        <span class="links">${hltv}<a href="${esc(match.pageUrl)}" target="_blank" rel="noopener">Liquipedia</a></span>
      </div>
    </article>`;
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
  const rank = { live: 0, upcoming: 1, unknown: 2, finished: 3 };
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

function renderStats(matches) {
  const counts = { live: 0, upcoming: 0, finished: 0, unknown: 0 };
  for (const match of matches) counts[match.status] = (counts[match.status] ?? 0) + 1;
  $('stat-live').textContent = counts.live;
  $('stat-upcoming').textContent = counts.upcoming;
  $('stat-finished').textContent = counts.finished;
  $('stat-tbd').textContent = counts.unknown;
}

function renderNext(matches) {
  const next = matches
    .filter((match) => match.status === 'upcoming' && match.startUtc)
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
    state.stageIndex = 0;
    renderEvent(event);
  } catch (error) {
    panel.innerHTML = `<p class="error">赛事详情加载失败：${esc(error.message)}</p>`;
  }
}

function renderEvent(event) {
  const panel = $('event-panel');
  const meta = event.meta ?? {};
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
  ];
  const tabsHtml = tabs.map(([key, label]) => `
    <button class="panel-tab" type="button" role="tab" data-event-tab="${key}"
      aria-selected="${state.eventTab === key}">${label}</button>
  `).join('');

  panel.innerHTML = `
    <div class="event-head">
      <div class="event-title-line">
        ${event.tier ? `<span class="tier">${esc(event.tier)} 级</span>` : ''}
        <h2>${esc(event.name)}</h2>
        ${meta.publisherTier ? `<span class="tag">${esc(meta.publisherTier)}</span>` : ''}
      </div>
      <div class="event-facts">${factsHtml}</div>
      ${mapPool}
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

/* ---------- 队伍抽屉 ---------- */

function findTeam(code, name) {
  const teams = state.teams?.teams ?? {};
  if (code && teams[code]) return teams[code];
  const target = normalizeName(name);
  return Object.values(teams)
    .find((team) => normalizeName(team.name) === target || normalizeName(team.page) === target) ?? null;
}

function teamRecord(code) {
  if (!code) return null;
  const matches = (state.data?.matches ?? []).filter((match) => (
    match.status === 'finished'
    && (match.team1.code === code || match.team2.code === code)
  ));
  let wins = 0;
  let losses = 0;
  for (const match of matches) {
    if (match.winner == null) continue;
    if ((match.winner === 0 && match.team1.code === code)
      || (match.winner === 1 && match.team2.code === code)) wins += 1;
    else losses += 1;
  }
  return { wins, losses, total: matches.length };
}

function renderDrawer(team, participant) {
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

  const record = teamRecord(team?.code ?? participant?.code);
  const recordHtml = record && record.total
    ? `<p class="drawer-record">本届战绩：<strong>${record.wins} 胜 ${record.losses} 负</strong></p>`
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

  $('drawer-body').innerHTML = `${recordHtml}<h3 class="drawer-subtitle">阵容</h3>${rosterHtml}`;

  const link = $('drawer-link');
  const page = participant?.page || team?.page;
  if (page) {
    link.href = `https://liquipedia.net/counterstrike/${encodeURI(page)}`;
    link.hidden = false;
  } else {
    link.hidden = true;
  }
}

async function openTeam(code, name) {
  const drawer = $('drawer');
  if (drawer.hidden) state.lastFocus = document.activeElement;
  drawer.hidden = false;
  document.body.classList.add('drawer-open');
  $('drawer-title').textContent = name || '队伍';
  $('drawer-meta').textContent = '';
  $('drawer-body').innerHTML = '<p class="muted">正在载入队伍资料…</p>';
  $('drawer-link').hidden = true;
  drawer.querySelector('.drawer-panel')?.focus();

  try {
    const [, teams] = await Promise.all([ensureEvents(), ensureTeams()]);
    const event = currentEvent() ?? Object.values(state.events?.tournaments ?? {})[0] ?? null;
    const participant = event?.participants?.find((item) => (
      (code && item.code === code) || (name && normalizeName(item.name) === normalizeName(name))
    )) ?? null;
    renderDrawer(findTeam(code, name ?? participant?.name), participant);
  } catch (error) {
    $('drawer-body').innerHTML = `<p class="error">队伍资料加载失败：${esc(error.message)}</p>`;
  }
}

function closeDrawer() {
  const drawer = $('drawer');
  if (drawer.hidden) return;
  drawer.hidden = true;
  document.body.classList.remove('drawer-open');
  if (state.lastFocus?.focus) state.lastFocus.focus();
  state.lastFocus = null;
}

function setGroup(sectionId, listId, matches, html) {
  const section = $(sectionId);
  const list = $(listId);
  if (matches.length === 0) {
    section.hidden = true;
    list.innerHTML = '';
    return;
  }
  section.hidden = false;
  list.innerHTML = html;
}

function render() {
  const data = state.data;
  if (!data) return;
  const filtered = data.matches.filter(matchesFilter);
  renderStats(data.matches);
  renderNext(filtered);

  const live = sortMatches(filtered.filter((match) => match.status === 'live'));
  const upcoming = sortMatches(filtered.filter((match) => match.status === 'upcoming'));
  const unknown = sortMatches(filtered.filter((match) => match.status === 'unknown'));
  const finished = sortMatches(filtered.filter((match) => match.status === 'finished'));
  const finishedShown = finished.slice(0, state.finishedLimit);

  setGroup('live-section', 'live-list', live, live.map(matchCard).join(''));
  setGroup('upcoming-section', 'upcoming-list', upcoming, upcoming.map(matchCard).join(''));
  setGroup('tbd-section', 'tbd-list', unknown, unknown.map(matchCard).join(''));
  setGroup('finished-section', 'finished-list', finished, finishedShown.map(matchCard).join(''));

  const more = $('more-finished');
  more.hidden = finished.length <= state.finishedLimit;
  more.textContent = `显示更多（还有 ${Math.max(0, finished.length - state.finishedLimit)} 场）`;

  const total = live.length + upcoming.length + unknown.length + finished.length;
  $('empty').hidden = total !== 0;
}

function buildOptions(data) {
  const tournament = $('tournament');
  const currentTournament = tournament.value;
  tournament.innerHTML = '<option value="">全部赛事</option>'
    + data.tournaments.map((item) => `<option value="${esc(item.id)}">${esc(item.name)}</option>`).join('');
  tournament.value = data.tournaments.some((item) => item.id === currentTournament) ? currentTournament : '';

  const team = $('team');
  const currentTeam = team.value;
  const teams = Object.entries(data.teams ?? {})
    .map(([code, value]) => ({ code, name: value.name }))
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  team.innerHTML = '<option value="">全部队伍</option>'
    + teams.map((item) => `<option value="${esc(item.code)}">${esc(item.name)}</option>`).join('');
  team.value = teams.some((item) => item.code === currentTeam) ? currentTeam : '';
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
    const res = await fetch(`${DATA_URL}${bustCache ? `?t=${Date.now()}` : ''}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    state.data = data;
    errorBox.hidden = true;
    buildOptions(data);
    // 只有一个赛事时默认选中，直接展开赛事详情。
    if (!state.tournament && data.tournaments.length === 1) {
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

$('more-finished').addEventListener('click', () => {
  state.finishedLimit += FINISHED_PAGE;
  render();
});

$('refresh').addEventListener('click', () => load(true));

document.addEventListener('click', (event) => {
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
  }
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') renderUpdated();
});

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  });
}

load();
setInterval(() => load(true), 10 * 60 * 1000);
