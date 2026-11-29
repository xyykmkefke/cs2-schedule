/* CS2 赛事日程 —— 无框架、无依赖的前端逻辑。 */

const DATA_URL = 'data/schedule.json';
const FAV_KEY = 'cs2.favTeams';
const TZ = 'Asia/Shanghai';
const FINISHED_PAGE = 12;

const state = {
  data: null,
  query: '',
  tournament: '',
  team: '',
  favOnly: false,
  finishedLimit: FINISHED_PAGE,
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
  const name = team.page
    ? `<a href="https://liquipedia.net/counterstrike/${encodeURI(team.page)}" target="_blank" rel="noopener">${esc(team.name)}</a>`
    : esc(team.name);
  const scoreText = match.status === 'upcoming' || match.status === 'unknown' ? '–' : String(score);
  return `
    <div class="team-row${isWinner ? ' winner' : ''}${isLoser ? ' loser' : ''}">
      <button class="fav-btn" type="button" data-code="${esc(team.code)}"
        aria-pressed="${fav}" aria-label="${fav ? '取消关注' : '关注'} ${esc(team.name)}">★</button>
      <span class="team-name">${name}</span>
      <span class="team-score">${scoreText}</span>
    </div>`;
}

function matchCard(match) {
  const fav = favorites.has(match.team1.code) || favorites.has(match.team2.code);
  const tier = match.tier ? `<span class="tier">${esc(match.tier)} 级</span>` : '';
  const stage = match.stage ? ` · ${esc(match.stage)}` : '';
  const bo = match.bestOf ? ` · BO${match.bestOf}` : '';
  const maps = match.maps.length
    ? `<span class="maps">${match.maps.map((map) => {
      const cls = map.score1 > map.score2 ? 'win1' : map.score2 > map.score1 ? 'win2' : '';
      return `<span class="map-chip ${cls}">${esc(map.name || '地图')} ${map.score1}:${map.score2}</span>`;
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

  return `
    <article class="match-card${fav ? ' is-fav' : ''}">
      <div class="card-top">
        <div class="event-line">${tier}<span class="event-name">${esc(match.tournamentName)}</span>${stage}${bo}</div>
        ${statusBadge(match)}
      </div>
      <div class="teams">
        ${teamRow(match, 1)}
        ${teamRow(match, 2)}
      </div>
      <div class="card-bottom">
        ${when}
        ${maps}
        <span class="links"><a href="${esc(match.pageUrl)}" target="_blank" rel="noopener">Liquipedia</a></span>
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
    const res = await fetch(`${DATA_URL}${bustCache ? `?t=${Date.now()}` : ''}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    state.data = data;
    errorBox.hidden = true;
    buildOptions(data);
    render();
    renderUpdated();
    document.title = 'CS2 赛事日程';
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
  render();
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
  const button = event.target.closest('.fav-btn');
  if (!button) return;
  const code = button.dataset.code;
  if (!code) return;
  if (favorites.has(code)) favorites.delete(code);
  else favorites.add(code);
  saveFavorites();
  render();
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
