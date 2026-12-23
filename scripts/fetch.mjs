/**
 * 抓取 Liquipedia 赛事数据，生成：
 *   data/schedule.json  首屏赛程（每 6 小时）
 *   data/events.json    赛事详情、参赛队、奖金、积分榜、对阵图（按需加载）
 *   data/teams.json     队伍地区与阵容（每周刷新，带本地缓存）
 *
 * 用法：node scripts/fetch.mjs [--dry-run] [--tolerant]
 * 退出码：成功 0；抓取或校验失败 1（不写任何产物，保留上一次数据）。
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  computeStandings,
  derivePlacements,
  extractMatches,
  inferStatus,
  parseBracket,
  parseInfoboxLeague,
  parseParticipants,
  parsePrizePool,
  parseSwissStandingsMeta,
  parseTeamInfo,
  validateEvents,
  validateSchedule,
  validateTeams,
} from './parse.mjs';
import { LiquipediaClient, PAGE_BASE, USER_AGENT } from './liquipedia.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCHEDULE_OUTPUT = path.join(ROOT, 'data', 'schedule.json');
const EVENTS_OUTPUT = path.join(ROOT, 'data', 'events.json');
const TEAMS_OUTPUT = path.join(ROOT, 'data', 'teams.json');
const TEAM_NAMES_OUTPUT = path.join(ROOT, 'data', 'team-names.json');
const LOGOS_DIR = path.join(ROOT, 'data', 'logos');
const DRY_RUN = process.argv.includes('--dry-run');
/** CI 用：抓取失败时保留旧数据并正常退出，避免定时任务每天报红。 */
const TOLERANT = process.argv.includes('--tolerant');
/** 队伍页（地区/阵容）每周刷新一次即可。 */
const TEAM_CACHE_MS = 7 * 24 * 3600 * 1000;
/** 队伍短代码到全名的映射变化很少，缓存 30 天，只解析新出现的队伍。 */
const TEAM_NAMES_TTL_MS = 30 * 24 * 3600 * 1000;
/** 主页/阶段页持续缺失时，沿用旧 meta 最多 7 天，之后报错提醒修配置。 */
const FALLBACK_MAX_MS = 7 * 86400000;

const SOURCE = {
  name: 'Liquipedia',
  url: 'https://liquipedia.net/counterstrike',
  license: 'CC BY-SA 3.0',
  licenseUrl: 'https://creativecommons.org/licenses/by-sa/3.0/',
};

function slugify(text) {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

const PLACEHOLDER_CODES = new Set(['', 'tbd', 'tba']);

/** 淘汰未来轮次的空占位：双方都未定、无时间、无 HLTV 编号。 */
function isPlaceholder(match) {
  return (
    PLACEHOLDER_CODES.has(match.team1)
    && PLACEHOLDER_CODES.has(match.team2)
    && match.date.startUtc == null
    && !match.hltv
  );
}

/** Liquipedia 页面路径：保留斜杠，只转义各段。 */
function pageUrl(page) {
  const target = page
    .split('/')
    .map((segment) => encodeURIComponent(segment.replace(/ /g, '_')))
    .join('/');
  return PAGE_BASE + target;
}

function teamLabel(code) {
  if (code === '' || code === 'tbd') return '待定';
  if (code === 'tba') return '待宣布';
  return code.toUpperCase();
}

function teamObject(code, names) {
  const resolved = names.get(code);
  if (!resolved) return { code: code || 'tbd', name: teamLabel(code), page: null };
  return { code, name: resolved.name, page: resolved.page };
}

/** 无 HLTV 编号时的稳定 id：不含全局计数，避免前置比赛增删改变分享链接。 */
export function matchBaseId(tournamentId, match) {
  return match.hltv
    ? `${tournamentId}:${match.hltv}`
    : `${tournamentId}:${match.date.startUtc ?? 'na'}:${match.team1}-${match.team2}`;
}

/**
 * 复用缓存比赛时按当前时间刷新状态：阶段页缺失期间开赛的比赛不能一直停在 upcoming。
 * 输入是已产出的 schedule match（startUtc 为 ISO 字符串，没有 date/finished 字段）。
 */
export function refreshCachedStatus(match, nowMs) {
  if (match.status === 'finished') return 'finished';
  const need = Number.isFinite(match.bestOf) && match.bestOf > 0
    ? Math.floor(match.bestOf / 2) + 1
    : null;
  if (need && (match.score1 === need || match.score2 === need)) return 'finished';
  if (match.startUtc == null) return match.status ?? 'unknown';
  const startMs = Date.parse(match.startUtc);
  if (!Number.isFinite(startMs)) return 'unknown';
  return startMs <= nowMs ? 'unknown' : 'upcoming';
}

/**
 * 为阶段比赛分配稳定 id：跨阶段重复的同一场（同 baseId，如同一 hltv 同时
 * 出现在根页 Main Event 与子页）直接跳过，避免生成 -1 后缀的重复赛程。
 */
/**
 * 为阶段比赛分配稳定 id；跨阶段重复的同一场直接跳过。
 * 去重键不能用 baseId：baseId 保留先后手顺序且不含轮次，会把同序双轮误删、
 * 又放过反序重复。这里 hltv 优先，其次日期+排序双方，最后排序双方+轮次。
 */
export function assignMatchIds(matches, tournamentId, usedIds, seen = new Set()) {
  const out = [];
  for (const match of matches ?? []) {
    const pair = [match.team1, match.team2].sort().join('|');
    const day = match.date?.startUtc == null
      ? ''
      : new Date(match.date.startUtc).toISOString().slice(0, 10);
    const dedupe = match.hltv
      ? `h:${match.hltv}`
      : day
        ? `d:${day}:${pair}`
        : `p:${pair}:${match.section ?? ''}:${match.round ?? ''}`;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);
    const baseId = matchBaseId(tournamentId, match);
    let id = baseId;
    let suffix = 1;
    // 合法双轮可能撞 baseId（同两队、无日期），保留双方但 id 必须唯一。
    while (usedIds.has(id)) {
      id = `${baseId}-${suffix}`;
      suffix += 1;
    }
    usedIds.add(id);
    out.push({ id, match });
  }
  return out;
}

/** 队伍页抓取集合：参赛队 ∪ 赛程里出现过的队伍（Matchlist 独有队伍也要有资料）。 */
export function teamPageNameSet(participantNames, names) {
  const out = new Set(participantNames);
  for (const info of names?.values?.() ?? []) {
    if (info?.name) out.add(info.name);
  }
  return out;
}

/** 阶段页缺失时，整份沿用上次的赛事数据（events 记录 + schedule 中的比赛）。 */
export function cachedTournamentData(cachedEvents, cachedSchedule, tournamentId) {
  const event = cachedEvents?.tournaments?.[tournamentId] ?? null;
  const matches = (cachedSchedule?.matches ?? []).filter((match) => match.tournamentId === tournamentId);
  if (!event || matches.length === 0) return null;
  return { event, matches };
}

/** 阶段页缺失走整份复用时，队伍集合只取缓存比赛，丢弃本轮已解析阶段的新 code。 */
export function codesForReuse(cachedMatches) {
  const out = new Set();
  for (const match of cachedMatches ?? []) {
    if (match.team1?.code) out.add(match.team1.code);
    if (match.team2?.code) out.add(match.team2.code);
  }
  return out;
}

/** 回退旧 events 的起始时间；持续超过阈值时标记 expired，调用方应报错。 */
export function nextFallbackSince(previous, nowIso, maxMs = FALLBACK_MAX_MS) {
  const since = previous?.fallbackSince ?? nowIso;
  const sinceMs = Date.parse(since);
  const nowMs = Date.parse(nowIso);
  // 时间戳损坏时按已过期处理（fail-closed），不能让它无限沿用旧数据。
  const expired = !Number.isFinite(sinceMs)
    || !Number.isFinite(nowMs)
    || nowMs - sinceMs > maxMs;
  return { since, expired };
}

/**
 * 阶段页缺失的独立计时：沿用上次的 stageFallbackSince，否则从本轮开始。
 * 主页恢复不能重置这个计时，否则「持续缺失超过 7 天」永远不会触发。
 */
export function stageFallbackSince({ cachedEvent, nowIso, maxMs = FALLBACK_MAX_MS }) {
  const since = cachedEvent?.stageFallbackSince ?? nowIso;
  const sinceMs = Date.parse(since);
  const nowMs = Date.parse(nowIso);
  const expired = !Number.isFinite(sinceMs)
    || !Number.isFinite(nowMs)
    || nowMs - sinceMs > maxMs;
  return { since, expired };
}

/** 队伍数据键：优先 code，缺失时用规范化队名（与 teams.json 的 page: 键一致）。 */
export function teamDataKey(participant) {
  return participant.code ?? `page:${normalizeName(participant.name)}`;
}

/**
 * 一次解析阶段页：返回比赛、Bracket 与瑞士轮元信息。
 * 组装 events 时直接复用，不再对同一页重复 parseBracket/parseSwissStandingsMeta。
 */
export function collectStage(text) {
  const listed = extractMatches(text);
  const bracket = parseBracket(text);
  const swissMeta = parseSwissStandingsMeta(text);
  if (!bracket) return { matches: listed, bracket: null, swissMeta };
  const extra = bracket.rounds.flatMap((round) => round.matches.map((match) => ({
    ...match,
    section: round.name,
    round: typeof round.round === 'number' ? round.round : null,
  })));
  if (listed.length === 0) return { matches: extra, bracket, swissMeta };
  // 同一场淘汰赛常同时出现在 Matchlist 和 Bracket；Bracket 里还可能有
  // Matchlist 未收录的对局（如后续轮次），漏掉会让赛程缺场、队伍无法归属。
  const keyOf = (match) => {
    if (match.hltv) return `hltv:${match.hltv}`;
    const pair = [match.team1, match.team2].sort().join('|');
    const day = match.date?.startUtc == null
      ? ''
      : new Date(match.date.startUtc).toISOString().slice(0, 10);
    if (day) return `pair:${day}:${pair}`;
    // 无日期/编号时同两队可能在多轮相遇：轮次与阶段也进键，避免后续轮被当成重复吞掉。
    return `pair::${pair}:${match.section ?? ''}:${match.round ?? ''}`;
  };
  const seen = new Set(listed.map(keyOf));
  const matches = [...listed, ...extra.filter((match) => {
    const key = keyOf(match);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  })];
  return { matches, bracket, swissMeta };
}

/** 阶段页的比赛：Matchlist 与 Bracket 取并集，同一场按 hltv 或日期+双方去重。 */
export function collectStageMatches(text) {
  return collectStage(text).matches;
}

/** 解析结果为空但旧记录非空时沿用旧值（模板改名/结构回归的兜底）。 */
export function preferNonEmpty(current, previous) {
  if (Array.isArray(current)) {
    return current.length === 0 && Array.isArray(previous) && previous.length > 0 ? previous : current;
  }
  return current ?? previous ?? null;
}

/** 合并队伍名缓存：投影为 {name,page}，只保留本轮需要的键，fetched 优先。 */
export function mergeTeamNames(cached, fetched, wanted) {
  const out = {};
  for (const [code, info] of Object.entries(cached ?? {})) {
    if (!info) continue;
    out[code] = { name: info.name ?? code, page: info.page ?? null };
  }
  for (const [code, info] of fetched ?? []) {
    out[code] = { name: info.name ?? code, page: info.page ?? null };
  }
  const keep = new Set([...(wanted ?? []), ...(fetched ? [...fetched.keys()] : [])]);
  for (const code of Object.keys(out)) {
    if (!keep.has(code)) delete out[code];
  }
  return out;
}

/** 同一队伍多个短代码时，把后来的 code 映射到先出现的 canonical code。 */
export function canonicalTeamCodes(resolved) {
  const byName = new Map();
  const byPage = new Map();
  const alias = new Map();
  for (const [code, info] of resolved ?? []) {
    const nameKey = normalizeName(info?.name);
    const pageKey = info?.page ? normalizeName(info.page.replace(/_/g, ' ')) : null;
    const canonical = (nameKey && byName.get(nameKey)) || (pageKey && byPage.get(pageKey)) || null;
    if (canonical && canonical !== code) {
      alias.set(code, canonical);
      continue;
    }
    if (nameKey && !byName.has(nameKey)) byName.set(nameKey, code);
    if (pageKey && !byPage.has(pageKey)) byPage.set(pageKey, code);
  }
  return alias;
}

/**
 * 只从真实比赛 code 推导别名：resolved 里还有参赛队展示名键（team-names 缓存
 * 以名字为键的旧条目），让它们参与归一会把 code 映射成展示名，写出的赛程 code
 * 就不在 teams.json 里，下一轮 data 门禁会在 fetch 前变红、同步永久阻塞。
 */
export function teamAliases(resolved, codes) {
  const codeSet = codes ?? new Set();
  const codesOnly = new Map(
    [...(resolved ?? [])].filter(([key]) => codeSet.has(key)),
  );
  const alias = canonicalTeamCodes(codesOnly);
  // 双保险：别名目标也必须是真实 code。
  for (const [from, to] of [...alias]) {
    if (!codeSet.has(to)) alias.delete(from);
  }
  return alias;
}

/** 队伍缓存是否完整；Logo 下载失败的队伍标记 logoPending，迫使下一轮重试。 */
export function teamsCacheComplete(cachedTeams, neededKeys) {
  return neededKeys.every((key) => (
    cachedTeams?.teams?.[key]
    && 'logoPath' in cachedTeams.teams[key]
    && 'coaches' in cachedTeams.teams[key]
    && !cachedTeams.teams[key].logoPending
  ));
}

/**
 * 队伍缓存需要的键：过滤占位码，并与 teams 构建的键空间一致
 * （解析不到 code 的队伍用 page:<name>，不能用裸全名）。
 */
export function neededTeamKeys(events, codes, names, alias) {
  const keys = [];
  for (const event of Object.values(events ?? {})) {
    for (const participant of event.participants ?? []) {
      if (PLACEHOLDER_CODES.has(participant.code)) continue;
      keys.push(teamDataKey(participant));
    }
  }
  for (const code of codes ?? []) {
    if (PLACEHOLDER_CODES.has(code)) continue;
    const canonical = alias?.get(code) ?? code;
    const info = names?.get(canonical) ?? names?.get(code);
    // teams 构建只遍历 participantNames ∪ names，未解析 code 永远不会产出该键，
    // 要求它只会让 teamsCacheComplete 恒假、每小时全量重抓。
    if (!info) continue;
    keys.push(teamDataKey({ code: canonical, name: info.name ?? canonical }));
  }
  return keys;
}

/** 记录一次 Logo 失败；连续失败 3 次后停止重试，避免整份队伍缓存永远判不完整。 */
export function markLogoFailure(team) {
  team.logoAttempts = (team.logoAttempts ?? 0) + 1;
  team.logoPending = team.logoAttempts < 3;
  return team;
}
function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** 内容未变时沿用旧 generatedAt，避免每小时产生只改时间戳的提交。 */
export function stableGeneratedAt(next, previous, nowIso) {
  if (!previous?.generatedAt) return nowIso;
  const strip = (data) => {
    const copy = { ...data };
    delete copy.generatedAt;
    return stableStringify(copy);
  };
  return strip(next) === strip(previous) ? previous.generatedAt : nowIso;
}

function normalizeName(value) {
  return String(value ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function mapLookup(map, title) {
  if (!map) return null;
  return map.get(title) ?? map.get(title.replace(/ /g, '_')) ?? null;
}

async function readJson(file) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

/** 全部写临时文件成功后再统一改名，避免半个产物。 */
export async function writeAll(files, rename = fs.rename) {
  const staged = [];
  for (const [target, value] of files) {
    const contents = `${JSON.stringify(value, null, 2)}\n`;
    // 内容完全一致时不要重写：mtime 前进会让静态服务器的 Last-Modified/304 失效。
    try {
      if (await fs.readFile(target, 'utf8') === contents) continue;
    } catch { /* 目标不存在或不可读时按新文件写 */ }
    // 固定 .tmp/.bak 名会撞上上次崩溃的残留或并发运行，回滚时可能覆盖甚至删掉旧数据。
    const suffix = `${process.pid}-${randomUUID()}`;
    const tmp = `${target}.tmp-${suffix}`;
    await fs.writeFile(tmp, contents, 'utf8');
    staged.push({ tmp, target, suffix });
  }
  const done = [];
  try {
    for (const { tmp, target, suffix } of staged) {
      let backup = null;
      try {
        // 目标存在才备份；唯一 bak 名避免把上轮残留的 .bak 覆盖掉。
        if (await pathExists(target)) {
          backup = `${target}.bak-${suffix}`;
          await rename(target, backup);
        }
      } catch {
        backup = null;
      }
      done.push({ target, backup });
      await rename(tmp, target);
    }
  } catch (error) {
    // 任一文件替换失败时回滚已替换（含刚备份）的文件，避免混合代际产物。
    for (const { target, backup } of done.reverse()) {
      try {
        if (backup) {
          // 有备份就优先恢复旧数据：目标存在时先清掉半成品，再放回备份。
          if (await pathExists(target)) await fs.unlink(target);
          await rename(backup, target);
        } else if (await pathExists(target)) {
          // 没有备份说明目标原本不存在，只删本次可能落下的半成品；不在则绝不动手。
          await fs.unlink(target);
        }
      } catch { /* 尽力回滚 */ }
    }
    for (const { tmp } of staged) {
      try { await fs.unlink(tmp); } catch { /* 没有 tmp 可删 */ }
    }
    throw error;
  }
  for (const { backup } of done) {
    if (!backup) continue;
    try { await fs.unlink(backup); } catch { /* 忽略清理失败 */ }
  }
}

const LOGO_MAX_BYTES = 2 * 1024 * 1024;

/**
 * 删除 logos 目录里不再被任何产物引用的位图（队伍改名/换图后的孤儿文件）。
 * 只处理图片扩展名，.tmp/.bak 交给 .gitignore 与各自清理逻辑。
 */
export async function pruneLogos(dir, keepPaths, readdir = fs.readdir, unlink = fs.unlink) {
  let files;
  try {
    files = await readdir(dir);
  } catch {
    return [];
  }
  const keep = new Set(
    [...keepPaths].filter(Boolean).map((logoPath) => path.basename(logoPath)),
  );
  const removed = [];
  for (const file of files) {
    if (!/\.(png|jpe?g|webp|gif)$/i.test(file)) continue;
    if (keep.has(file)) continue;
    try {
      await unlink(path.join(dir, file));
      removed.push(file);
    } catch { /* 删除失败不影响本轮产物 */ }
  }
  return removed;
}

/** 下载 Logo 到本地（Liquipedia 禁止外站 Referer 热链）。 */
export async function downloadFile(url, target, fetchImpl = fetch) {
  const res = await fetchImpl(url, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'image/*' },
    // 图源异常时不能无限等待：同步 job 会被挂住。
    signal: AbortSignal.timeout(15000),
    // 直链应直接返回图片；跳转到未知主机一律拒绝。
    redirect: 'error',
  });
  if (!res.ok) {
    try { await res.body?.cancel(); } catch { /* 释放连接 */ }
    throw new Error(`HTTP ${res.status}`);
  }
  const rawType = res.headers.get('content-type') ?? '';
  const type = rawType.split(';')[0].trim().toLowerCase();
  // 只接受位图；SVG 同源直出可执行脚本，不落盘。
  if (!/^image\/(png|jpeg|webp|gif)$/.test(type)) {
    try { await res.body?.cancel(); } catch { /* 释放连接 */ }
    throw new Error(`Content-Type 非位图：${rawType || '未知'}`);
  }
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > LOGO_MAX_BYTES) {
    try { await res.body?.cancel(); } catch { /* 释放连接 */ }
    throw new Error(`图片超过大小上限：${declared}`);
  }
  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.length > LOGO_MAX_BYTES) throw new Error(`图片超过大小上限：${buffer.length}`);
  if (buffer.length < 100) throw new Error('图片内容过小');
  // 唯一 tmp 名：并发/残留的 .tmp 不会互相覆盖，避免把半张图片 rename 成正式 Logo。
  const tmp = `${target}.tmp-${process.pid}-${randomUUID()}`;
  try {
    await fs.writeFile(tmp, buffer);
    await fs.rename(tmp, target);
  } catch (error) {
    // 中途失败不要留下 .tmp 残骸（CI 的 git add data/ 可能把它带进仓库）。
    try { await fs.unlink(tmp); } catch { /* 没有 tmp 可删 */ }
    throw error;
  }
}

const sleepMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let lastLogoDownloadAt = 0;
/** Logo 下载沿用同一限频：Liquipedia 要求请求间隔 ≥2 秒。 */
async function throttleLogoDownload() {
  const wait = lastLogoDownloadAt + 2100 - Date.now();
  if (wait > 0) await sleepMs(wait);
  lastLogoDownloadAt = Date.now();
}

async function fileExists(relativePath) {
  if (!relativePath) return false;
  try {
    await fs.access(path.join(ROOT, relativePath));
    return true;
  } catch {
    return false;
  }
}

/** 路径是否存在（writeAll 回滚前用，避免把旧数据当半成品删掉）。 */
async function pathExists(file) {
  try {
    await fs.access(file);
    return true;
  } catch {
    return false;
  }
}

/**
 * Liquipedia 返回的部分批次失败/限流不能静默当成功：直接抛错阻断本轮落盘。
 * 限流错误必须带「HTTP 429」，让 main 的 catch 按退出码 2 处理（软失败、只告警）。
 */
function assertFetchHealthy(pageTexts, label) {
  if (pageTexts?.rateLimited) throw new Error(`HTTP 429（${label}被限流，部分批次未返回）`);
  if (pageTexts?.fetchFailures > 0) {
    throw new Error(`${label}抓取失败：${pageTexts.fetchFailures} 个批次未返回`);
  }
}

/**
 * Logo 下一步：没有图源信息时跳过；本地缓存仍对应同一张图时跳过；
 * 有图源但本轮取不到直链时标记 pending，迫使下轮重试而不是静默缺图。
 */
export function logoAction({ team, cachedUsable, url }) {
  if (!team?.image) return 'skip';
  if (cachedUsable) return 'skip';
  if (!url) return 'pending';
  return 'download';
}

export function decorateBracket(bracket, names, alias = null) {
  if (!bracket) return null;
  return {
    totalRounds: bracket.totalRounds,
    rounds: bracket.rounds.map((round) => ({
      ...round,
      matches: round.matches.map((match) => {
        // 与赛程、参赛队统一用 canonical code，名次推导才能对上 participant.code。
        const code1 = alias?.get(match.team1) ?? match.team1;
        const code2 = alias?.get(match.team2) ?? match.team2;
        return {
          ...match,
          team1: code1,
          team2: code2,
          team1Name: names.get(code1)?.name ?? teamLabel(code1),
          team2Name: names.get(code2)?.name ?? teamLabel(code2),
        };
      }),
    })),
  };
}

/**
 * 收集单个赛事的记录与队伍 code（不写全局状态，便于测试回退与恢复路径）。
 * record 为 null 表示主页缺失且没有历史数据可沿用；持续缺失超 7 天时抛出。
 */
export function collectTournamentRecord({
  tournament,
  pageTexts,
  cachedEvents,
  cachedSchedule,
  nowIso = new Date().toISOString(),
  lookup = mapLookup,
}) {
  const eventText = lookup(pageTexts, tournament.eventPage);
  const id = slugify(tournament.id);
  const previous = cachedEvents?.tournaments?.[id];
  let meta = null;
  let participants = [];
  let prizes = null;
  let fallbackSince = null;
  const missing = [];
  if (eventText) {
    meta = parseInfoboxLeague(eventText) ?? previous?.meta ?? null;
    participants = preferNonEmpty(parseParticipants(eventText), previous?.participants);
    prizes = parsePrizePool(eventText) ?? previous?.prizes ?? null;
    if (!participants.length && previous?.participants?.length) {
      console.warn(`赛事主页解析不到参赛队，沿用上次数据：${tournament.eventPage}`);
    }
  } else {
    missing.push(tournament.eventPage);
    // 主页 404/改名时沿用上一次的 meta/参赛队/奖金，避免整份赛事数据被清空。
    if (!previous) {
      console.warn(`赛事主页缺失且无历史数据，跳过：${tournament.eventPage}`);
      return { record: null, missing, skipped: 0, codes: new Set() };
    }
    const fallback = nextFallbackSince(previous, nowIso);
    if (fallback.expired) throw new Error(`赛事主页持续缺失超过 7 天：${tournament.eventPage}`);
    fallbackSince = fallback.since;
    meta = previous.meta ?? null;
    participants = previous.participants ?? [];
    prizes = previous.prizes ?? null;
    console.warn(`赛事主页缺失，沿用上次数据：${tournament.eventPage}`);
  }

  const stages = [];
  // 每个赛事用局部集合：阶段页缺失时这些 code 会被整份丢弃，不能提前污染全局集合。
  const codes = new Set();
  let skipped = 0;
  let stageMissing = false;
  for (const stage of tournament.stages) {
    const text = lookup(pageTexts, stage.page);
    if (!text) {
      missing.push(stage.page);
      stageMissing = true;
      break;
    }
    // 纯 Bracket 阶段没有 Matchlist，也要把对局并入首屏赛程。
    const { matches: parsed, bracket, swissMeta } = collectStage(text);
    const matches = [];
    for (const match of parsed) {
      if (isPlaceholder(match)) {
        skipped += 1;
        continue;
      }
      codes.add(match.team1);
      codes.add(match.team2);
      matches.push(match);
    }
    stages.push({ config: stage, text, matches, bracket, swissMeta });
  }
  if (stageMissing) {
    // 阶段页 404/改名时不能提交残缺赛程：整份沿用上一次的赛事数据。
    const cached = cachedTournamentData(cachedEvents, cachedSchedule, id);
    if (!cached) throw new Error(`阶段页缺失且无历史数据：${tournament.eventPage}`);
    const fallback = stageFallbackSince({ cachedEvent: cached.event, nowIso });
    if (fallback.expired) throw new Error(`阶段页持续缺失超过 7 天：${tournament.eventPage}`);
    console.warn(`阶段页缺失，沿用上次整份赛事数据：${tournament.eventPage}`);
    return {
      record: {
        config: tournament,
        reuse: cached,
        fallbackSince,
        stageFallbackSince: fallback.since,
        stages: [],
      },
      missing,
      skipped,
      codes: codesForReuse(cached.matches),
    };
  }
  // 全部阶段页都解析成功，才把这些队伍 code 并入全局集合（由调用方处理）。
  return {
    record: { config: tournament, meta, participants, prizes, stages, fallbackSince },
    missing,
    skipped,
    codes,
  };
}

async function main() {
  const config = JSON.parse(await fs.readFile(path.join(ROOT, 'config', 'tournaments.json'), 'utf8'));
  const tournaments = config.tournaments ?? [];
  if (tournaments.length === 0) throw new Error('config/tournaments.json 未配置任何赛事');
  for (const tournament of tournaments) {
    if (!tournament.eventPage || !Array.isArray(tournament.stages)) {
      throw new Error(`赛事 ${tournament.name ?? tournament.id} 缺少 eventPage 或 stages，请使用新版配置结构`);
    }
    if (!tournament.id) throw new Error(`赛事 ${tournament.name ?? tournament.eventPage} 缺少 id`);
    for (const stage of tournament.stages) {
      if (!stage || typeof stage.page !== 'string' || !stage.page.trim()) {
        throw new Error(`赛事 ${tournament.name ?? tournament.id} 存在缺少 page 的阶段`);
      }
    }
  }

  const client = new LiquipediaClient();
  const cachedEvents = await readJson(EVENTS_OUTPUT);
  const cachedSchedule = await readJson(SCHEDULE_OUTPUT);
  const titles = new Set();
  for (const tournament of tournaments) {
    titles.add(tournament.eventPage);
    for (const stage of tournament.stages) titles.add(stage.page);
  }
  const pageTexts = await client.getWikitexts([...titles]);
  // 部分批次失败/限流时不能继续用缓存拼出「成功」产物。
  assertFetchHealthy(pageTexts, '赛事页面');

  const missingPages = new Set();
  const records = [];
  const allCodes = new Set();
  let skipped = 0;

  for (const tournament of tournaments) {
    const collected = collectTournamentRecord({ tournament, pageTexts, cachedEvents, cachedSchedule });
    for (const page of collected.missing) missingPages.add(page);
    if (!collected.record) continue;
    skipped += collected.skipped;
    for (const code of collected.codes) allCodes.add(code);
    records.push(collected.record);
  }
  // 缺页（404/改名/批次失败）此前会整份沿用缓存，stableGeneratedAt 又不推进，
  // workflow 看到「无变化」就把告警 issue 关了。缺页必须作为失败退出，绝不写产物。
  if (missingPages.size) {
    throw new Error(`页面缺失：${[...missingPages].join('、')}；拒绝沿用缓存提交`);
  }
  if (skipped) console.log(`已跳过 ${skipped} 条空占位赛程`);

  const participantNames = new Set();
  for (const record of records) {
    for (const participant of record.participants ?? []) participantNames.add(participant.name);
  }

  // 一次 parse 同时解析赛程短代码与参赛队全名，便于把两者对齐。
  // 名称映射命中 data/team-names.json 时只解析新出现的队伍，省掉这里的 parse 等待。
  const nameCache = await readJson(TEAM_NAMES_OUTPUT);
  const nameCacheFresh = nameCache?.generatedAt
    && Date.now() - Date.parse(nameCache.generatedAt) < TEAM_NAMES_TTL_MS;
  // 即使过期也保留旧条目做兜底；过期只意味着要重新解析全部 wanted。
  const cachedNames = { ...(nameCache?.names ?? {}) };
  const wantedNames = [...new Set(
    [...allCodes, ...participantNames].filter((key) => key && key !== 'tbd' && key !== 'tba'),
  )];
  const missingNames = nameCacheFresh
    ? wantedNames.filter((key) => !cachedNames[key])
    : wantedNames;
  const resolved = new Map();
  for (const key of wantedNames) {
    if (cachedNames[key]) resolved.set(key, cachedNames[key]);
  }
  let teamNamesOut = null;
  if (missingNames.length) {
    let fetched = new Map();
    try {
      fetched = await client.resolveTeamNames(missingNames);
    } catch (error) {
      // 队名只是展示优化，解析失败不能中止整轮抓取。
      console.warn(`队伍名解析失败，沿用旧缓存：${error.message}`);
    }
    for (const [key, info] of fetched) resolved.set(key, info);
    if (fetched.size > 0) {
      const merged = mergeTeamNames(cachedNames, fetched, wantedNames);
      teamNamesOut = { generatedAt: new Date().toISOString(), names: merged };
    }
    console.log(`解析队伍名 ${missingNames.length} 个（成功 ${fetched.size}，缓存命中 ${wantedNames.length - missingNames.length}）`);
  }
  const names = new Map();
  for (const code of allCodes) {
    const info = resolved.get(code);
    if (info) names.set(code, info);
  }
  // 同一队伍多个短代码（bb team / betboom）归一到一个 canonical code。
  const alias = teamAliases(resolved, allCodes);

  const nameToCode = new Map();
  const pageToCode = new Map();
  for (const [code, info] of names) {
    if (alias.has(code)) continue;
    nameToCode.set(normalizeName(info.name), code);
    if (info.page) pageToCode.set(normalizeName(info.page.replace(/_/g, ' ')), code);
  }
  const participantCode = (participant) => {
    const info = resolved.get(participant.name);
    if (info) {
      const byPage = info.page
        ? pageToCode.get(normalizeName(info.page.replace(/_/g, ' ')))
        : null;
      if (byPage) return byPage;
      const byName = nameToCode.get(normalizeName(info.name));
      if (byName) return byName;
    }
    return nameToCode.get(normalizeName(participant.name))
      ?? pageToCode.get(normalizeName(participant.page.replace(/_/g, ' ')))
      ?? null;
  };

  const now = Date.now();
  const usedIds = new Set();
  const matches = [];

  for (const record of records) {
    if (record.reuse) {
      // 沿用上次的完整比赛记录，只做 id 唯一化与状态刷新。
      for (const match of record.reuse.matches) {
        let id = match.id;
        let suffix = 1;
        while (usedIds.has(id)) {
          id = `${match.id}-reuse-${suffix}`;
          suffix += 1;
        }
        usedIds.add(id);
        const status = refreshCachedStatus(match, now);
        const next = status === match.status ? match : { ...match, status };
        matches.push(id === next.id ? next : { ...next, id });
      }
      continue;
    }
    const tournamentId = slugify(record.config.id);
    // 同一赛事的多个阶段共享去重集合，跨阶段同场才能跳过。
    const seenMatches = new Set();
    for (const stage of record.stages) {
      for (const { id, match } of assignMatchIds(stage.matches, tournamentId, usedIds, seenMatches)) {
        const code1 = alias.get(match.team1) ?? match.team1;
        const code2 = alias.get(match.team2) ?? match.team2;
        const team1 = teamObject(code1, names);
        const team2 = teamObject(code2, names);
        matches.push({
          id,
          tournamentId,
          tournamentName: record.config.name,
          tournamentPage: stage.config.page,
          stage: stage.config.name ?? match.section ?? '',
          round: match.round ?? null,
          tier: record.config.tier ?? '',
          status: inferStatus(match, now),
          startUtc: match.date.startUtc == null ? null : new Date(match.date.startUtc).toISOString(),
          dateRaw: match.date.raw,
          timezone: {
            abbr: match.date.tzAbbr,
            offsetHours: match.date.offsetHours,
            certain: match.date.certain,
          },
          bestOf: match.bestOf,
          score1: match.score1,
          score2: match.score2,
          winner: match.winner,
          walkover: match.walkover,
          comment: match.comment ?? null,
          team1: { ...team1, score: match.score1 },
          team2: { ...team2, score: match.score2 },
          maps: match.maps.map((map) => ({
            name: map.name,
            score1: map.score1,
            score2: map.score2,
            finished: map.finished,
            firstSide: map.firstSide,
            half: map.half,
            overtime: map.overtime,
            stats: map.stats ?? null,
          })),
          hltv: match.hltv,
          pageUrl: pageUrl(stage.config.page),
        });
      }
    }
  }

  const counts = { upcoming: 0, finished: 0, unknown: 0 };
  for (const match of matches) counts[match.status] = (counts[match.status] ?? 0) + 1;

  const tournamentSummaries = records.map((record) => {
    const id = slugify(record.config.id);
    if (record.reuse) {
      const previous = cachedSchedule?.tournaments?.find((item) => item.id === id);
      if (previous) return previous;
    }
    return {
      id,
      name: record.config.name,
      tier: record.config.tier ?? '',
      eventPage: record.config.eventPage,
      prizePoolUsd: record.meta?.prizePoolUsd ?? null,
      prizePoolCurrency: record.meta?.prizePoolUsd == null ? null : 'USD',
      startDate: record.meta?.startDate ?? null,
      endDate: record.meta?.endDate ?? null,
      country: record.meta?.country ?? '',
      city: record.meta?.city ?? '',
      venue: record.meta?.venue ?? '',
      teamNumber: record.meta?.teamNumber ?? null,
      stages: record.config.stages.map((stage) => ({
        name: stage.name,
        page: stage.page,
        format: stage.format ?? null,
      })),
    };
  });

  const schedule = {
    generatedAt: new Date(now).toISOString(),
    source: SOURCE,
    timezoneDefault: config.timezoneDefault ?? 'Asia/Shanghai',
    counts,
    tournaments: tournamentSummaries,
    missingPages: [...missingPages],
    teams: Object.fromEntries(
      [...names.entries()]
        .filter(([code]) => !alias.has(code))
        .map(([code, info]) => [code, { ...info }]),
    ),
    matches,
  };

  const events = {
    generatedAt: new Date(now).toISOString(),
    source: SOURCE,
    tournaments: {},
  };

  for (const record of records) {
    const tournamentId = slugify(record.config.id);
    if (record.reuse) {
      // 主页恢复后要清掉旧的 fallbackSince；阶段缺失用独立计时，避免互相覆盖。
      const merged = { ...record.reuse.event };
      if (record.fallbackSince) merged.fallbackSince = record.fallbackSince;
      else delete merged.fallbackSince;
      if (record.stageFallbackSince) merged.stageFallbackSince = record.stageFallbackSince;
      else delete merged.stageFallbackSince;
      events.tournaments[tournamentId] = merged;
      continue;
    }
    const meta = record.meta ?? { name: record.config.name, mapPool: [] };
    const participants = (record.participants ?? []).map((participant) => ({
      ...participant,
      code: participantCode(participant),
    }));

    const stages = record.stages.map((stage) => {
      // 复用 collectStage 的解析结果，避免同一页再扫一遍。
      const swissMeta = stage.swissMeta ?? parseSwissStandingsMeta(stage.text);
      const bracket = stage.bracket ?? parseBracket(stage.text);
      const format = stage.config.format
        ?? (bracket ? 'bracket' : swissMeta ? 'swiss' : 'group');
      let standings = null;
      if (format === 'swiss') {
        const winsNeeded = swissMeta?.winsNeeded ?? 3;
        const rows = computeStandings(stage.matches, { winsNeeded, alias }).map((row) => ({
          ...row,
          name: names.get(row.code)?.name ?? teamLabel(row.code),
          page: names.get(row.code)?.page ?? null,
        }));
        standings = { winsNeeded, provisional: true, rows };
      }
      return {
        name: stage.config.name ?? '',
        page: stage.config.page,
        format,
        standings,
        bracket: decorateBracket(bracket, names, alias),
      };
    });

    events.tournaments[tournamentId] = {
      id: tournamentId,
      name: record.config.name,
      tier: record.config.tier ?? '',
      eventPage: record.config.eventPage,
      meta,
      mapPool: meta.mapPool ?? [],
      prizes: record.prizes
        ? {
          ...record.prizes,
          consistent: meta.prizePoolUsd == null ? null : record.prizes.total === meta.prizePoolUsd,
        }
        : null,
      participants,
      stages,
      ...(record.fallbackSince ? { fallbackSince: record.fallbackSince } : {}),
    };
  }

  // 队伍地区/阵容：优先用缓存，超过 7 天或缺少新队伍时才批量抓取。
  const cachedTeams = await readJson(TEAMS_OUTPUT);
  // 只出现在 Matchlist、没进参赛队名单的队伍也要有资料。
  const teamPageNames = teamPageNameSet(participantNames, names);
  const neededKeys = neededTeamKeys(events.tournaments, allCodes, names, alias);
  const cacheFresh = cachedTeams?.generatedAt
    && now - Date.parse(cachedTeams.generatedAt) < TEAM_CACHE_MS;
  // v1.3 新增教练/成立时间/社交链接，旧缓存缺少这些字段时强制刷新一次。
  const cacheComplete = teamsCacheComplete(cachedTeams, neededKeys);

  let teamsData;
  let pendingLogoDownloads = [];
  // 本轮是否真正重抓了队伍页：重抓后必须续期 TTL，否则内容稳定化会冻结
  // generatedAt，7 天后每轮都判定过期、永久全量重抓。
  let teamsRefetched = false;
  // 队伍/Logo 抓取的失败标记要穿过下面的兜底 catch，不能在这里被 warn 吞掉。
  let fetchRateLimited = false;
  let fetchFailed = null;
  if (cachedTeams && cacheFresh && cacheComplete) {
    teamsData = cachedTeams;
  } else if (participantNames.size === 0) {
    // 所有赛事都解析不到参赛队时，不能拿空表覆盖旧缓存。
    teamsData = cachedTeams ?? { generatedAt: new Date(now).toISOString(), source: SOURCE, teams: {} };
  } else {
    try {
      const teamTexts = await client.getWikitexts([...teamPageNames]);
      if (teamTexts.rateLimited) fetchRateLimited = true;
      if (teamTexts.fetchFailures > 0) {
        fetchFailed = `队伍页面抓取失败：${teamTexts.fetchFailures} 个批次未返回`;
      }
      const teams = {};
      const images = [];
      for (const name of teamPageNames) {
        const text = mapLookup(teamTexts, name);
        const code = participantCode({ name, page: name.replace(/ /g, '_') });
        const key = code ?? `page:${normalizeName(name)}`;
        // 必须在 if 块外声明：下面的对象字面量也要用它取 cache 里的 logoAttempts。
        const cached = cachedTeams?.teams?.[key];
        if (!text) {
          // 单页缺失时沿用缓存条目，避免把地区/阵容/Logo 清空后锁 7 天。
          if (cached) {
            teams[key] = { ...cached };
            console.warn(`队伍页缺失，沿用缓存：${name}`);
            continue;
          }
        }
        const info = text ? parseTeamInfo(text) : { squad: [] };
        if (info.image) images.push(info.image);
        teams[key] = {
          key,
          code,
          name: info.name || name,
          page: name.replace(/ /g, '_'),
          region: info.region || '',
          location: info.location || '',
          location2: info.location2 || '',
          created: info.created ?? null,
          coaches: info.coaches ?? [],
          twitter: info.twitter ?? null,
          website: info.website ?? null,
          image: info.image ?? null,
          logoPath: null,
          logoAttempts: cached?.logoAttempts ?? 0,
          squad: info.squad,
        };
      }

      // Logo 直链：一次 commons 批量请求；实际下载延后到数据校验通过之后。
      let imageUrls = new Map();
      if (images.length) {
        try {
          imageUrls = await client.getImageUrls(images);
          if (imageUrls.rateLimited) fetchRateLimited = true;
        } catch (error) {
          if (/HTTP 429/.test(error.message)) fetchRateLimited = true;
          console.warn(`队伍 Logo 地址获取失败，保留文字徽标：${error.message}`);
        }
      }
      for (const [key, team] of Object.entries(teams)) {
        const cached = cachedTeams?.teams?.[key];
        team.logoPath = cached?.logoPath ?? null;
        // dry-run 只解析不写盘；图源未变且文件仍在时也跳过下载。
        if (DRY_RUN) continue;
        const cachedUsable = Boolean(
          cached?.logoPath && cached.image === team.image && await fileExists(cached.logoPath),
        );
        const url = team.image ? imageUrls.get(team.image) : null;
        const action = logoAction({ team, cachedUsable, url });
        if (action === 'skip') continue;
        if (action === 'pending') {
          // 有图源但拿不到直链：标记不完整让下轮重试，连续 3 次后停止。
          // image 回退到缓存同代，否则下轮会因 cached.image === team.image 直接 skip。
          if (cached?.image) team.image = cached.image;
          markLogoFailure(team);
          continue;
        }
        const ext = (url.match(/\.([a-z0-9]+)(?:\?|$)/i)?.[1] ?? 'png').toLowerCase();
        const filename = `${slugify(key.replace(/^page:/, '')) || 'team'}.${ext}`;
        pendingLogoDownloads.push({
          key,
          team,
          url,
          filename,
          target: path.join(LOGOS_DIR, filename),
          cachedLogo: cached?.logoPath ?? null,
          cachedImage: cached?.image ?? null,
        });
      }
      teamsData = { generatedAt: new Date(now).toISOString(), source: SOURCE, teams };
      teamsRefetched = true;
    } catch (error) {
      if (/HTTP 429/.test(error.message)) fetchRateLimited = true;
      if (!fetchFailed) fetchFailed = `队伍信息刷新失败：${error.message}`;
      console.warn(`队伍信息刷新失败，沿用旧缓存：${error.message}`);
      teamsData = cachedTeams ?? { generatedAt: new Date(now).toISOString(), source: SOURCE, teams: {} };
    }
  }
  // 限流/批次失败必须让本轮整体失败，而不是拿缓存拼出「无变化」的成功产物。
  if (fetchRateLimited) throw new Error('HTTP 429（队伍/Logo 抓取被限流）');
  if (fetchFailed) throw new Error(fetchFailed);

  // 把本地 Logo 路径一并写进首屏与赛事详情，前端无需额外查找。
  for (const [code, info] of Object.entries(schedule.teams)) {
    info.logoPath = teamsData.teams[code]?.logoPath ?? null;
  }
  for (const event of Object.values(events.tournaments)) {
    for (const participant of event.participants) {
      const key = teamDataKey(participant);
      participant.logoPath = teamsData.teams[key]?.logoPath ?? null;
    }
    // 奖金归属依赖参赛队与淘汰赛结果，放在 Logo 回填之后生成。
    event.placements = derivePlacements(event);
  }

  validateSchedule(schedule);
  validateEvents(events);
  validateTeams(teamsData);

  // 校验通过后才落 Logo，避免失败时留下半套图片；失败标记 logoPending 让下轮重试。
  if (!DRY_RUN && pendingLogoDownloads.length) {
    await fs.mkdir(LOGOS_DIR, { recursive: true });
    for (const item of pendingLogoDownloads) {
      try {
        await throttleLogoDownload();
        await downloadFile(item.url, item.target);
        item.team.logoPath = `data/logos/${item.filename}`;
        delete item.team.logoPending;
        delete item.team.logoAttempts;
      } catch (error) {
        console.warn(`Logo 下载失败（${item.team.name}）：${error.message}`);
        item.team.logoPath = item.cachedLogo;
        // 保留旧图时 image 也要回退到旧代，否则下轮会被误判为「已下载」。
        if (item.cachedImage) item.team.image = item.cachedImage;
        markLogoFailure(item.team);
      }
    }
    for (const [code, info] of Object.entries(schedule.teams)) {
      info.logoPath = teamsData.teams[code]?.logoPath ?? null;
    }
    for (const event of Object.values(events.tournaments)) {
      for (const participant of event.participants) {
        participant.logoPath = teamsData.teams[teamDataKey(participant)]?.logoPath ?? null;
      }
    }
  }

  if (!DRY_RUN) {
    // Logo 回写后重算 placements：此前生成时 participant.logoPath 还是旧值。
    for (const event of Object.values(events.tournaments)) {
      event.placements = derivePlacements(event);
    }
  }

  // 内容未变时沿用旧时间戳，避免每小时产生只改 generatedAt 的提交。
  // 必须在 Logo 下载/回写之后计算：logoPending 与 logoPath 也属于产物内容。
  const nowIso = new Date(now).toISOString();
  schedule.generatedAt = stableGeneratedAt(schedule, cachedSchedule, nowIso);
  events.generatedAt = stableGeneratedAt(events, cachedEvents, nowIso);
  teamsData.generatedAt = teamsRefetched
    ? nowIso
    : stableGeneratedAt(teamsData, cachedTeams, nowIso);

  if (DRY_RUN) {
    console.log(`[dry-run] 比赛 ${matches.length} 场，赛事 ${tournamentSummaries.length} 个，队伍 ${Object.keys(teamsData.teams).length} 支`);
    console.log(JSON.stringify(counts));
    return;
  }

  await fs.mkdir(path.dirname(SCHEDULE_OUTPUT), { recursive: true });
  await writeAll([
    [SCHEDULE_OUTPUT, schedule],
    [EVENTS_OUTPUT, events],
    [TEAMS_OUTPUT, teamsData],
    ...(teamNamesOut ? [[TEAM_NAMES_OUTPUT, teamNamesOut]] : []),
  ]);

  // 写盘成功后才清理孤儿 Logo：若 writeAll 回滚，旧 JSON 仍能引用到图片。
  // teams 为空时绝不清理，避免把整个 logo 目录删光。
  if (Object.keys(teamsData.teams).length > 0) {
    const removed = await pruneLogos(
      LOGOS_DIR,
      Object.values(teamsData.teams).map((team) => team.logoPath),
    );
    if (removed.length) console.log(`已清理 ${removed.length} 个无引用 Logo`);
  }

  console.log(`已写入 data/schedule.json、data/events.json、data/teams.json${teamNamesOut ? '、data/team-names.json' : ''}`);
  console.log(`比赛 ${matches.length} 场：即将开始 ${counts.upcoming}，已结束 ${counts.finished}，状态未知 ${counts.unknown}`);
  if (missingPages.size) console.warn(`未找到页面：${[...missingPages].join('、')}`);
  const unresolved = [...allCodes].filter((code) => !PLACEHOLDER_CODES.has(code) && !names.has(code));
  if (unresolved.length) console.warn(`部分队伍名未解析：${unresolved.join('、')}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    const rateLimited = error.rateLimited === true || /HTTP 429/.test(error.message ?? '');
    if (TOLERANT || rateLimited) {
      console.warn(`抓取失败，保留上一次数据：${error.message}`);
      // 退出码 2：被 Liquipedia 限流，属于软失败；CI 只告警、不标红、不提交。
      if (rateLimited) process.exitCode = 2;
      return;
    }
    console.error(`抓取失败：${error.message}`);
    process.exitCode = 1;
  });
}
