/**
 * Liquipedia CS2 wikitext 解析器（纯函数，便于单测）。
 * 只处理赛程相关模板：{{Matchlist}} / {{Match}} / {{Map}} / {{TeamOpponent}}。
 */

/** 常见时区缩写 → UTC 偏移（小时）。ambiguous 标记的缩写有歧义，会标记为不确定。 */
export const TZ_OFFSETS = {
  UTC: 0, GMT: 0, WET: 0, WEST: 1,
  CET: 1, CEST: 2, BST: 1, IST_UK: 1,
  EET: 2, EEST: 3, MSK: 3, TRT: 3,
  GST: 4, AST: 3,
  IST: 5.5,
  ICT: 7, WIB: 7,
  CST: 8, SGT: 8, HKT: 8, PHT: 8, AWST: 8,
  KST: 9, JST: 9,
  AEST: 10, AEDT: 11, ACST: 9.5,
  NZST: 12, NZDT: 13,
  ART: -3, BRT: -3, CLT: -4, COT: -5,
  EST: -5, EDT: -4, CST_US: -6, CDT: -5, MST: -7, MDT: -6, PST: -8, PDT: -7,
};

/** 有歧义、只做推定并标记为不确定的缩写。 */
const AMBIGUOUS_TZ = new Set(['CST', 'IST', 'AST', 'BST', 'AMT', 'CET']);

const MONTHS = {
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6,
  july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
};

/**
 * 按顶层分隔符切分，忽略 {{...}} 与 [[...]] 内部的分隔符。
 * @param {string} text
 * @param {string} sep 单字符分隔符
 */
export function splitTopLevel(text, sep = '|') {
  const parts = [];
  let buf = '';
  let brace = 0;
  let bracket = 0;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (c === '{' && text[i + 1] === '{') { brace += 1; buf += '{{'; i += 1; continue; }
    if (c === '}' && text[i + 1] === '}') { brace -= 1; buf += '}}'; i += 1; continue; }
    if (c === '[' && text[i + 1] === '[') { bracket += 1; buf += '[['; i += 1; continue; }
    if (c === ']' && text[i + 1] === ']') { bracket -= 1; buf += ']]'; i += 1; continue; }
    if (c === sep && brace === 0 && bracket === 0) { parts.push(buf); buf = ''; continue; }
    buf += c;
  }
  parts.push(buf);
  return parts;
}

/** 找到第一个顶层的 `=`，找不到返回 -1。 */
export function findTopLevelEq(text) {
  let brace = 0;
  let bracket = 0;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (c === '{' && text[i + 1] === '{') { brace += 1; i += 1; continue; }
    if (c === '}' && text[i + 1] === '}') { brace -= 1; i += 1; continue; }
    if (c === '[' && text[i + 1] === '[') { bracket += 1; i += 1; continue; }
    if (c === ']' && text[i + 1] === ']') { bracket -= 1; i += 1; continue; }
    if (c === '=' && brace === 0 && bracket === 0) return i;
  }
  return -1;
}

/** 从 start（指向 `{{`）开始截取一个配平的模板，返回内部文本与结束位置。 */
export function extractTemplateAt(text, start) {
  let depth = 0;
  for (let i = start; i < text.length - 1; i += 1) {
    if (text[i] === '{' && text[i + 1] === '{') { depth += 1; i += 1; continue; }
    if (text[i] === '}' && text[i + 1] === '}') {
      depth -= 1;
      i += 1;
      if (depth === 0) return { inner: text.slice(start + 2, i - 1), end: i + 1 };
    }
  }
  return null;
}

/** 去掉 HTML 注释：被注释掉的模板与参数不能当有效 wikitext 解析。 */
function stripComments(text) {
  return String(text ?? '').replace(/<!--[\s\S]*?-->/g, '');
}

/** 解析模板内部文本为 { name, positional, named }。 */
export function parseParams(inner) {
  const parts = splitTopLevel(stripComments(inner), '|');
  const name = (parts.shift() ?? '').trim();
  const positional = [];
  const named = {};
  for (const part of parts) {
    const eq = findTopLevelEq(part);
    if (eq === -1) {
      positional.push(part.trim());
    } else {
      const key = part.slice(0, eq).trim();
      named[key] = part.slice(eq + 1).trim();
    }
  }
  return { name, positional, named };
}

/** 找到文本中所有指定名字的顶层模板。 */
export function findTemplates(text, name) {
  const source = stripComments(text);
  const found = [];
  let idx = 0;
  while (idx < source.length - 1) {
    const start = source.indexOf('{{', idx);
    if (start === -1) break;
    const extracted = extractTemplateAt(source, start);
    if (!extracted) break;
    const params = parseParams(extracted.inner);
    if (params.name === name) found.push({ params, start, end: extracted.end });
    idx = extracted.end;
  }
  return found;
}

/**
 * 解析日期，例如 `November 29, 2026 - 16:00 {{Abbr/SGT}}`。
 * @returns {{startUtc: number|null, raw: string, tzAbbr: string|null, offsetHours: number|null, certain: boolean}}
 */
export function parseMatchDate(raw) {
  const text = (raw ?? '').trim();
  const result = { startUtc: null, raw: text, tzAbbr: null, offsetHours: null, certain: false };
  if (!text) return result;

  let year;
  let month;
  let day;
  let hour;
  let minute;

  const named = text.match(/^([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})\s*-\s*(\d{1,2}):(\d{2})/);
  const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})\s*-\s*(\d{1,2}):(\d{2})/);
  if (named) {
    month = MONTHS[named[1].toLowerCase()];
    day = Number(named[2]);
    year = Number(named[3]);
    hour = Number(named[4]);
    minute = Number(named[5]);
  } else if (iso) {
    year = Number(iso[1]);
    month = Number(iso[2]);
    day = Number(iso[3]);
    hour = Number(iso[4]);
    minute = Number(iso[5]);
  } else {
    return result;
  }
  if (!month || !Number.isFinite(year) || !Number.isFinite(day)) return result;

  const abbrMatch = text.match(/\{\{\s*Abbr\/([^}|]+?)\s*\}\}/);
  const tzAbbr = abbrMatch ? abbrMatch[1].trim().toUpperCase() : null;
  let offsetHours = 0;
  let certain = false;
  if (tzAbbr && Object.prototype.hasOwnProperty.call(TZ_OFFSETS, tzAbbr)) {
    offsetHours = TZ_OFFSETS[tzAbbr];
    certain = !AMBIGUOUS_TZ.has(tzAbbr);
  } else if (tzAbbr) {
    offsetHours = 0;
    certain = false;
  }

  const utcMs = Date.UTC(year, month - 1, day, hour, minute) - offsetHours * 3600 * 1000;
  result.startUtc = utcMs;
  result.tzAbbr = tzAbbr;
  result.offsetHours = offsetHours;
  result.certain = certain;
  return result;
}

/** 解析 {{TeamOpponent|fut}} → { code, score, win }。 */
export function parseTeamOpponent(value) {
  const text = (value ?? '').trim();
  const tpl = findTemplates(text, 'TeamOpponent')[0];
  if (!tpl) {
    const plain = text.replace(/[{}]/g, '').trim();
    return { code: plain || 'tbd', score: null, win: null };
  }
  const n = tpl.params.named;
  const rawScore = n.score;
  const parsedScore = rawScore === undefined || rawScore === '' ? null : Number(rawScore);
  return {
    code: ((tpl.params.positional[0] ?? n.team ?? '').trim() || 'tbd'),
    score: Number.isFinite(parsedScore) ? parsedScore : null,
    win: n.win === '1' ? true : n.win === '0' ? false : null,
  };
}

/** 解析 {{Map|...}}，返回地图名、双方回合数与是否结束。 */
export function parseMap(value) {
  const tpl = findTemplates(value ?? '', 'Map')[0];
  if (!tpl) return null;
  const n = tpl.params.named;
  const num = (key) => {
    const v = n[key];
    if (v === undefined || v === '') return 0;
    const parsed = Number(v);
    return Number.isFinite(parsed) ? parsed : 0;
  };
  let score1 = num('t1t') + num('t1ct');
  let score2 = num('t2t') + num('t2ct');
  for (const key of Object.keys(n)) {
    const ot = key.match(/^o(\d+)t([12])(t|ct)$/);
    if (ot) {
      if (ot[2] === '1') score1 += num(key);
      else score2 += num(key);
    }
  }
  const mapName = (n.map ?? '').trim();
  // 只有真的打出回合、或上游标了 finished 才算已打地图。Liquipedia 对未开打
  // 的槽位常写 t1t=0|t1ct=0 等零值，不能仅凭字段存在就当成已打地图。
  const hasAny = score1 + score2 > 0 || n.finished === 'true';
  const overtime = [];
  // 加时编号不设上限：比分累加已统计所有 oN，明细不能只取前 4 轮。
  const otIndexes = [...new Set(
    Object.keys(n)
      .map((key) => key.match(/^o(\d+)t[12](?:t|ct)$/))
      .filter(Boolean)
      .map((match) => Number(match[1])),
  )].sort((a, b) => a - b);
  for (const index of otIndexes) {
    const key = `o${index}`;
    overtime.push({
      t1t: num(`${key}t1t`),
      t1ct: num(`${key}t1ct`),
      t2t: num(`${key}t2t`),
      t2ct: num(`${key}t2ct`),
    });
  }
  return {
    name: mapName,
    score1,
    score2,
    finished: n.finished === 'true',
    hasAny,
    stats: cleanWikiValue(n.stats) || null,
    firstSide: (n.t1firstside ?? '').trim() || null,
    half: {
      t1t: num('t1t'),
      t1ct: num('t1ct'),
      t2t: num('t2t'),
      t2ct: num('t2ct'),
    },
    overtime,
  };
}

/**
 * 地图是否已决出胜负：上游标记 finished，或已达 13 分且净胜 ≥2（含加时）。
 * 进行中的地图即使当前领先也不能计入系列赛胜场。
 */
function isMapDecided(map) {
  if (map.finished) return true;
  const high = Math.max(map.score1, map.score2);
  const low = Math.min(map.score1, map.score2);
  return high >= 13 && high - low >= 2;
}

/**
 * 解析一个 {{Match}} 模板。
 * @param {string} inner 模板内部文本
 */
export function parseMatch(inner) {
  const { named } = parseParams(inner);
  const team1 = parseTeamOpponent(named.opponent1);
  const team2 = parseTeamOpponent(named.opponent2);
  const date = parseMatchDate(named.date);

  const maps = [];
  for (let i = 1; i <= 9; i += 1) {
    const key = `map${i}`;
    if (!(key in named)) continue;
    const map = parseMap(named[key]);
    if (map) maps.push(map);
  }

  const played = maps.filter((m) => m.hasAny);
  let wins1 = 0;
  let wins2 = 0;
  for (const map of played) {
    // 只统计已决出胜负的地图；进行中的 10-5 不能算成一张图胜场。
    if (!isMapDecided(map)) continue;
    if (map.score1 > map.score2) wins1 += 1;
    else if (map.score2 > map.score1) wins2 += 1;
  }

  // 淘汰赛对阵有时只给 {{TeamOpponent|...|score=2}}，没有地图明细。
  let score1 = wins1;
  let score2 = wins2;
  if (played.length === 0 && (team1.score != null || team2.score != null)) {
    score1 = team1.score ?? 0;
    score2 = team2.score ?? 0;
  }

  // 系列赛打到决胜分才算有胜者：否则 BO3 打到 1-0 时会被误判出赢家，
  // 进而让进行中的淘汰赛提前推出「负者名次」与奖金。
  // 没有地图槽位时无法从比分判断，只有上游 finished 才算已决。
  const bestOfSlots = maps.length || null;
  const decided = named.finished === 'true'
    || (bestOfSlots != null && (score1 >= Math.floor(bestOfSlots / 2) + 1 || score2 >= Math.floor(bestOfSlots / 2) + 1));

  // 只有系列赛已决时才采信 winner（上游会给进行中的比赛写 winner）；
  // winner= 为空串时继续按比分推导，而不是直接判 null。
  let winner = null;
  if (decided) {
    if (named.winner === '1') winner = 0;
    else if (named.winner === '2') winner = 1;
    else if (score1 !== score2) winner = score1 > score2 ? 0 : 1;
  }

  return {
    team1: team1.code,
    team2: team2.code,
    finished: named.finished === 'true',
    date,
    maps: played,
    mapSlots: maps.length,
    bestOf: maps.length || null,
    score1,
    score2,
    winner,
    hltv: named.hltv ? String(named.hltv) : null,
    walkover: named.walkover === 'true' || named.forfeit === 'true',
    comment: cleanWikiValue(named.comment) || null,
  };
}

/** 从整页 wikitext 提取所有 Match，附带 Matchlist 的标题与 matchsection。 */
export function extractMatches(wikitext) {
  const out = [];
  for (const list of findTemplates(wikitext, 'Matchlist')) {
    const { named, positional } = list.params;
    const section = (named.title || named.matchsection || '').trim();
    for (const entry of positional) {
      const trimmed = entry.trim();
      if (!trimmed.startsWith('{{Match')) continue;
      const inner = trimmed.slice(2, -2);
      const { name } = parseParams(inner);
      if (name !== 'Match') continue;
      const match = parseMatch(inner);
      match.section = section;
      const round = section.match(/Round\s*(\d+)/i);
      match.round = round ? Number(round[1]) : null;
      out.push(match);
    }
  }
  return out;
}

/**
 * 用当前时间推断比赛状态。
 * 没有真实直播数据，不推断「进行中」：已过开赛时间但还没有结果的比赛记为未知。
 * 例外：系列赛已打到决胜比分（如 BO3 的 2-0）即视为结束——上游 finished 标记可能滞后数小时。
 */
export function inferStatus(match, nowMs) {
  if (match.finished) return 'finished';
  if (match.winner != null && Number.isFinite(match.bestOf) && match.bestOf > 0) {
    const need = Math.floor(match.bestOf / 2) + 1;
    if (match.score1 === need || match.score2 === need) return 'finished';
  }
  if (match.date.startUtc == null) return 'unknown';
  return nowMs >= match.date.startUtc ? 'unknown' : 'upcoming';
}

/** 校验生成的数据集，失败抛出错误（用于「门禁失败不写产物」）。 */
export function validateSchedule(data) {
  const errors = [];
  if (!data || typeof data !== 'object') errors.push('数据不是对象');
  if (!Array.isArray(data?.matches) || data.matches.length === 0) errors.push('matches 为空');
  if (!Array.isArray(data?.tournaments) || data.tournaments.length === 0) errors.push('tournaments 为空');
  const tournamentIds = new Set();
  for (const tournament of data?.tournaments ?? []) {
    if (!tournament || typeof tournament !== 'object') {
      errors.push('存在非对象的赛事摘要');
      continue;
    }
    if (!tournament.id) errors.push('存在无 id 的赛事摘要');
    else if (tournamentIds.has(tournament.id)) errors.push(`重复赛事 id：${tournament.id}`);
    else tournamentIds.add(tournament.id);
    if (!tournament.name) errors.push(`赛事 ${tournament.id ?? '?'} 缺少 name`);
  }

  const ids = new Set();
  for (const m of data?.matches ?? []) {
    if (!m.id) errors.push('存在无 id 的比赛');
    if (ids.has(m.id)) errors.push(`重复 id：${m.id}`);
    ids.add(m.id);
    // 生产数据里 team1/team2 是对象；空对象或空 code 才算缺队伍（tbd/tba 允许）。
    const code1 = m.team1 && typeof m.team1 === 'object' ? m.team1.code : null;
    const code2 = m.team2 && typeof m.team2 === 'object' ? m.team2.code : null;
    if (typeof code1 !== 'string' || code1 === '' || typeof code2 !== 'string' || code2 === '') {
      errors.push(`比赛 ${m.id} 缺少队伍`);
    }
    if (m.tournamentId && tournamentIds.size && !tournamentIds.has(m.tournamentId)) {
      errors.push(`比赛 ${m.id} 的 tournamentId 未登记`);
    }
    if (m.bestOf != null && (m.score1 > m.bestOf || m.score2 > m.bestOf)) {
      errors.push(`比赛 ${m.id} 比分超过 BO${m.bestOf}`);
    }
    if (m.winner != null && ![0, 1].includes(m.winner)) errors.push(`比赛 ${m.id} winner 非法`);
  }
  if (errors.length) throw new Error(`数据集校验失败：\n- ${errors.join('\n- ')}`);
  return true;
}

/* =====================================================================
 * v1.1 扩展解析：赛事元信息、参赛队、奖金、积分榜、淘汰赛、队伍信息
 * ===================================================================== */

const PLACEHOLDER_CODES = new Set(['', 'tbd', 'tba']);

/** 清理 wikitext 值：去引用、外链取文本、内链取标签、去残留模板。 */
export function cleanWikiValue(value) {
  if (value == null) return '';
  let text = String(value).trim();
  text = text.replace(/<ref[^>]*>[\s\S]*?<\/ref>/gi, '');
  text = text.replace(/<ref[^>]*\/>/gi, '');
  text = text.replace(/<!--[\s\S]*?-->/g, '');
  text = text.replace(/\[(?:https?:)?\/\/[^\s\]]+\s+([^\]]+)\]/gi, '$1');
  text = text.replace(/\[(?:https?:)?\/\/[^\s\]]+\]/gi, '');
  text = text.replace(/\[\[[^|\]]+\|([^\]]+)\]\]/g, '$1');
  text = text.replace(/\[\[([^\]]+)\]\]/g, '$1');
  text = text.replace(/\{\{!\}\}/g, '|');
  text = text.replace(/\{\{[^{}]*\}\}/g, '');
  text = text.replace(/'''?/g, '');
  return text.replace(/\s+/g, ' ').trim();
}

/** 解析多值人员字段（教练/分析师），按换行或 <br> 拆分并去掉旗标模板。 */
export function parsePersonNames(value) {
  const chunks = String(value ?? '')
    .split(/<br\s*\/?>|\n/i)
    .map((chunk) => chunk.trim())
    .filter(Boolean);
  const names = [];
  for (const chunk of chunks) {
    const link = chunk.match(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/);
    const raw = link ? (link[2] ?? link[1]) : chunk;
    const name = cleanWikiValue(raw).replace(/^[\s:·,;]+|[\s:·,;]+$/g, '');
    if (name) names.push(name);
  }
  return names;
}

/** 解析外链为 { url, label }；支持 wikitext 外链与裸链接。 */
export function parseExternalLink(value) {
  const text = String(value ?? '').trim();
  if (!text) return null;
  const wiki = text.match(/\[(https?:\/\/[^\s\]]+)\s*([^\]]*)\]/i);
  if (wiki) return { url: wiki[1], label: (wiki[2] || wiki[1]).trim() };
  const plain = text.match(/https?:\/\/[^\s\]]+/i);
  if (plain) return { url: plain[0], label: plain[0] };
  return null;
}

/** 递归查找模板（会进入其他模板内部），用于 Persons/Squad 内的 Person。 */
export function findTemplatesDeep(text, name, depth = 0) {
  const found = [];
  if (depth > 8) return found;
  const source = stripComments(text);
  let idx = 0;
  while (idx < source.length - 1) {
    const start = source.indexOf('{{', idx);
    if (start === -1) break;
    const extracted = extractTemplateAt(source, start);
    if (!extracted) break;
    const params = parseParams(extracted.inner);
    if (params.name === name) {
      found.push({ params, start, end: extracted.end });
    } else {
      found.push(...findTemplatesDeep(extracted.inner, name, depth + 1));
    }
    idx = extracted.end;
  }
  return found;
}

function toNumber(value) {
  if (value == null) return null;
  const cleaned = String(value).replace(/[^0-9.]/g, '');
  if (cleaned === '') return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

/** 解析赛事主页的 {{Infobox league}}。 */
export function parseInfoboxLeague(wikitext) {
  const tpl = findTemplates(wikitext, 'Infobox league')[0];
  if (!tpl) return null;
  const n = tpl.params.named;
  const mapPool = [];
  for (let i = 1; i <= 12; i += 1) {
    const map = cleanWikiValue(n[`map${i}`]);
    if (map) mapPool.push(map);
  }
  return {
    name: cleanWikiValue(n.name),
    organizer: cleanWikiValue(n.organizer),
    type: cleanWikiValue(n.type),
    prizePoolUsd: toNumber(n.prizepoolusd),
    tier: cleanWikiValue(n.liquipediatier),
    publisherTier: cleanWikiValue(n.publishertier),
    country: cleanWikiValue(n.country),
    city: cleanWikiValue(n.city),
    venue: cleanWikiValue(n.venue),
    venueDesc: cleanWikiValue(n.venuedesc),
    startDate: cleanWikiValue(n.sdate) || null,
    endDate: cleanWikiValue(n.edate) || null,
    teamNumber: toNumber(n.team_number),
    mapPool,
    web: cleanWikiValue(n.web) || null,
  };
}

function parsePersonTemplate(tpl) {
  const { positional, named } = tpl.params;
  const id = (named.id ?? positional[0] ?? '').trim();
  if (!id) return null;
  return {
    id,
    fullName: cleanWikiValue(named.name ?? '') || null,
    flag: (named.flag ?? '').trim() || null,
    role: (named.role ?? (named.igl === 'y' ? 'IGL' : '')).trim() || null,
    igl: named.igl === 'y',
    status: (named.status ?? '').trim() || null,
    played: named.played === undefined ? null : named.played !== 'false',
    team: (named.team ?? '').trim() || null,
  };
}

/** 解析赛事主页中全部 {{TeamParticipants}}，按队伍去重合并。 */
export function parseParticipants(wikitext) {
  const byName = new Map();
  for (const tpl of findTemplates(wikitext, 'TeamParticipants')) {
    for (const entry of tpl.params.positional) {
      const trimmed = entry.trim();
      if (!trimmed.startsWith('{{')) continue;
      const extracted = extractTemplateAt(trimmed, 0);
      if (!extracted) continue;
      const opponent = parseParams(extracted.inner);
      if (opponent.name !== 'Opponent') continue;
      const name = cleanWikiValue(opponent.positional[0] ?? opponent.named.team ?? '');
      if (!name) continue;
      const players = findTemplatesDeep(opponent.named.players ?? '', 'Person')
        .map(parsePersonTemplate)
        .filter(Boolean);
      const vrs = findTemplates(opponent.named.qualification ?? '', 'VRS')[0];
      const qualification = vrs ? (vrs.params.positional[0] ?? '').trim() || null : null;
      const qualificationDate = vrs ? (vrs.params.positional[1] ?? '').trim() || null : null;
      const existing = byName.get(name);
      if (!existing) {
        byName.set(name, {
          name,
          page: name.replace(/ /g, '_'),
          players,
          qualification,
          qualificationDate,
        });
      } else if (players.length > existing.players.length) {
        existing.players = players;
        existing.qualification = existing.qualification ?? qualification;
        existing.qualificationDate = existing.qualificationDate ?? qualificationDate;
      }
    }
  }
  return [...byName.values()];
}

/** 解析 {{TeamPrizePool}} 的奖金槽位；无 place 时按累计人数推导名次。 */
export function parsePrizePool(wikitext) {
  const tpl = findTemplates(wikitext, 'TeamPrizePool')[0] ?? findTemplates(wikitext, 'PrizePool')[0];
  if (!tpl) return null;
  const slots = [];
  let nextPlace = 1;
  for (const entry of tpl.params.positional) {
    const trimmed = entry.trim();
    if (!trimmed.startsWith('{{')) continue;
    const extracted = extractTemplateAt(trimmed, 0);
    if (!extracted) continue;
    const slot = parseParams(extracted.inner);
    if (slot.name !== 'Slot') continue;
    const count = Math.max(1, Number(slot.named.count ?? 1) || 1);
    // 只认 usdprize；prize 可能是 EUR 等本地货币，不能直接当美元。
    const usd = toNumber(slot.named.usdprize);
    const explicitPlace = cleanWikiValue(slot.named.place ?? '');
    let place = explicitPlace;
    if (!place) {
      place = count > 1 ? `${nextPlace}-${nextPlace + count - 1}` : String(nextPlace);
    }
    if (count > 0) nextPlace += count;
    slots.push({
      place,
      usd,
      count,
      team: cleanWikiValue(slot.named.team ?? '') || null,
    });
  }
  if (slots.length === 0) return null;
  const total = slots.reduce((sum, slot) => sum + (slot.usd ?? 0) * slot.count, 0);
  return { slots, total, currency: 'USD' };
}

/** 读取 {{SwissStandings|format=swiss3}} 的赛制信息。 */
export function parseSwissStandingsMeta(wikitext) {
  const tpl = findTemplates(wikitext, 'SwissStandings')[0];
  if (!tpl) return null;
  const format = (tpl.params.named.format ?? '').trim();
  const match = format.match(/swiss(\d+)/i);
  return {
    format: format || null,
    winsNeeded: match ? Number(match[1]) : null,
  };
}

/** 解析单个 {{Bracket}}；轮数取声明规模、R 键编号与已解析对局三者的最大值。 */
function parseBracketTemplate(tpl) {
  const entries = [];
  let maxKeyRound = 0;
  for (const [key, value] of Object.entries(tpl.params.named)) {
    const keyMatch = key.match(/^R(\d+|x)M(.+)$/i);
    if (!keyMatch) continue;
    const isBronze = keyMatch[1].toLowerCase() === 'x';
    if (!isBronze) maxKeyRound = Math.max(maxKeyRound, Number(keyMatch[1]));
    // 值里可能有注释前缀，先定位模板起点再配平。
    const start = value.indexOf('{{');
    if (start === -1) continue;
    const extracted = extractTemplateAt(value, start);
    if (!extracted) continue;
    const params = parseParams(extracted.inner);
    if (params.name !== 'Match') continue;
    entries.push({ round: isBronze ? 'x' : Number(keyMatch[1]), key, match: parseMatch(extracted.inner) });
  }
  if (entries.length === 0) return null;

  // 模板首参 Bracket/8 声明了总规模，空轮次也能据此还原轮数。
  const declared = String(tpl.params.positional[0] ?? '');
  const sizeMatch = declared.match(/Bracket\/(\d+)/i);
  const declaredRounds = sizeMatch ? Math.round(Math.log2(Number(sizeMatch[1]))) : 0;
  const parsedMax = Math.max(
    0,
    ...entries.filter((entry) => typeof entry.round === 'number').map((entry) => entry.round),
  );
  const totalRounds = Math.max(declaredRounds, maxKeyRound, parsedMax);

  const roundName = (round) => {
    if (round === 'x') return '季军赛';
    if (totalRounds === 0) return `第 ${round} 轮`;
    const fromFinal = totalRounds - round;
    if (fromFinal === 0) return '决赛';
    if (fromFinal === 1 || totalRounds <= 2) return '半决赛';
    if (fromFinal === 2) return '四分之一决赛';
    if (fromFinal === 3) return '八分之一决赛';
    return `第 ${round} 轮`;
  };

  const grouped = new Map();
  for (const entry of entries) {
    if (!grouped.has(entry.round)) {
      grouped.set(entry.round, { round: entry.round, name: roundName(entry.round), matches: [] });
    }
    grouped.get(entry.round).matches.push({ ...entry.match, slot: entry.key });
  }
  const rounds = [...grouped.values()].sort((a, b) => {
    const va = a.round === 'x' ? Number.MAX_SAFE_INTEGER : a.round;
    const vb = b.round === 'x' ? Number.MAX_SAFE_INTEGER : b.round;
    return va - vb;
  });
  return { totalRounds, rounds };
}

/** 解析 {{Bracket|Bracket/8}} 的 R{N}M{N} 对阵，轮次名称按总轮数推导。 */
export function parseBracket(wikitext) {
  // 同页可能有多个 Bracket（如分组赛 + 主淘汰），取轮数最多者作为主对阵。
  let best = null;
  for (const tpl of findTemplates(wikitext, 'Bracket')) {
    const bracket = parseBracketTemplate(tpl);
    if (!bracket) continue;
    if (!best || bracket.totalRounds > best.totalRounds) best = bracket;
  }
  return best;
}

/**
 * 按已结束比赛结果统计瑞士轮积分。
 * 只输出统计口径（胜/负、地图小分、Buchholz），不声称官方排名。
 */
export function computeStandings(matches, { winsNeeded = 3, alias = null } = {}) {
  const table = new Map();
  const ensure = (code) => {
    if (!table.has(code)) {
      table.set(code, {
        code,
        wins: 0,
        losses: 0,
        mapWins: 0,
        mapLosses: 0,
        played: 0,
        opponents: new Set(),
      });
    }
    return table.get(code);
  };

  for (const match of matches) {
    // 与 inferStatus 保持一致：上游 finished 滞后但比分已达决胜分的比赛也要计入。
    if (!isDecided(match) || match.winner == null) continue;
    // 同一队伍可能有多个短代码（bb team / betboom），统计前统一到 canonical code。
    const team1 = alias?.get(match.team1) ?? match.team1;
    const team2 = alias?.get(match.team2) ?? match.team2;
    if (PLACEHOLDER_CODES.has(team1) || PLACEHOLDER_CODES.has(team2)) continue;
    const side1 = ensure(team1);
    const side2 = ensure(team2);
    side1.played += 1;
    side2.played += 1;
    side1.opponents.add(team2);
    side2.opponents.add(team1);
    if (match.winner === 0) {
      side1.wins += 1;
      side2.losses += 1;
    } else {
      side2.wins += 1;
      side1.losses += 1;
    }
    for (const map of match.maps ?? []) {
      // 地图小分同样只统计已决地图，进行中的领先不计入净胜分。
      if (!isMapDecided(map)) continue;
      if (map.score1 > map.score2) {
        side1.mapWins += 1;
        side2.mapLosses += 1;
      } else if (map.score2 > map.score1) {
        side2.mapWins += 1;
        side1.mapLosses += 1;
      }
    }
  }

  const rows = [...table.values()].map((row) => {
    const buchholz = [...row.opponents]
      .reduce((sum, code) => sum + (table.get(code)?.wins ?? 0), 0);
    const status = row.wins >= winsNeeded
      ? '晋级'
      : row.losses >= winsNeeded
        ? '淘汰'
        : '待定';
    return { ...row, buchholz, mapDiff: row.mapWins - row.mapLosses, status };
  });

  rows.sort((a, b) => (
    b.wins - a.wins
    || a.losses - b.losses
    || b.buchholz - a.buchholz
    || b.mapDiff - a.mapDiff
    || a.code.localeCompare(b.code)
  ));

  return rows.map((row, index) => ({
    ...row,
    rank: index + 1,
    opponents: [...row.opponents],
  }));
}

/** 解析队伍页的 {{Squad|status=active}}（可能是选手阵容，需排除教练组）。 */
export function parseSquad(wikitext) {
  const squads = findTemplatesDeep(wikitext, 'Squad')
    .filter((tpl) => (tpl.params.named.type ?? '').toLowerCase() !== 'staff');
  const active = squads.find((tpl) => (tpl.params.named.status ?? '').toLowerCase() === 'active')
    ?? squads[0];
  if (!active) return [];
  const players = [];
  for (const entry of active.params.positional) {
    const person = findTemplates(entry.trim(), 'Person')[0];
    if (!person) continue;
    const parsed = parsePersonTemplate(person);
    // 教练/分析师等工作人员由 {{Infobox team|coaches=}} 单独展示。
    if (parsed && !/coach|analyst|manager|assistant|分析师/i.test(parsed.role ?? '')) {
      players.push(parsed);
    }
  }
  return players;
}

/** 解析队伍页：地区、成立时间、教练、社交链接与当前阵容。 */
export function parseTeamInfo(wikitext) {
  const tpl = findTemplates(wikitext, 'Infobox team')[0];
  const squad = parseSquad(wikitext);
  if (!tpl) return { squad };
  const n = tpl.params.named;
  const createdText = cleanWikiValue(n.created);
  const created = createdText.match(/\d{4}-\d{2}-\d{2}/)?.[0] ?? null;
  const twitterRaw = cleanWikiValue(n.twitter);
  const twitter = twitterRaw
    ? (/^https?:\/\//i.test(twitterRaw)
      ? twitterRaw
      : `https://x.com/${twitterRaw.replace(/^@/, '')}`)
    : null;
  return {
    name: cleanWikiValue(n.name),
    location: cleanWikiValue(n.location),
    location2: cleanWikiValue(n.location2),
    region: cleanWikiValue(n.region),
    image: cleanWikiValue(n.image) || cleanWikiValue(n.imagedark) || null,
    created,
    coaches: parsePersonNames(n.coaches ?? n.coach ?? ''),
    twitter,
    website: parseExternalLink(n.website ?? n.web ?? ''),
    squad,
  };
}

/** 把 "5-8" / "1" 解析成数值区间，无法解析返回 null。 */
export function parsePlaceRange(place) {
  const match = String(place ?? '').match(/^(\d+)(?:\s*-\s*(\d+))?$/);
  if (!match) return null;
  return { min: Number(match[1]), max: Number(match[2] ?? match[1]) };
}

/** 按名次数字匹配奖金槽位，返回该名次的单人奖金。 */
export function prizeForPlace(prizes, placeNumber) {
  if (placeNumber == null || !prizes?.slots?.length) return null;
  for (const slot of prizes.slots) {
    const range = parsePlaceRange(slot.place);
    if (range && placeNumber >= range.min && placeNumber <= range.max) return slot.usd;
  }
  return null;
}

/**
 * winner 是否可用于名次推导：上游会给进行中的比赛写入 winner，
 * 只有比赛已结束、或系列赛已达到决胜比分时，胜负才算确定。
 */
function isDecided(match) {
  if (match.finished) return true;
  if (match.winner == null) return false;
  const need = match.bestOf ? Math.floor(match.bestOf / 2) + 1 : null;
  // 没有地图槽位时无法从比分确认胜负，只能等上游 finished。
  if (!need) return false;
  return match.score1 >= need || match.score2 >= need;
}

/** 从淘汰赛对阵推导队伍名次；未打完或没有明确胜者的比赛不计。 */
function bracketPlacements(bracket) {
  const out = new Map();
  const assign = (code, place, label) => {
    if (!code || PLACEHOLDER_CODES.has(code)) return;
    out.set(code, { place, label });
  };
  const winnerOf = (match) => (match.winner === 0 ? match.team1 : match.team2);
  const loserOf = (match) => (match.winner === 0 ? match.team2 : match.team1);
  // finished 但 winner=null（弃权/判负等）不能按 team2 获胜处理。
  const hasWinner = (match) => match.winner === 0 || match.winner === 1;

  for (const round of bracket.rounds ?? []) {
    if (round.round === 'x') continue;
    const fromFinal = bracket.totalRounds - round.round;
    if (fromFinal <= 0) {
      for (const match of round.matches) {
        if (!isDecided(match) || !hasWinner(match)) continue;
        assign(winnerOf(match), 1, '1');
        assign(loserOf(match), 2, '2');
      }
      continue;
    }
    // 半决赛负者 3-4，四分之一决赛负者 5-8，以此类推。
    const low = 2 ** fromFinal + 1;
    const high = 2 ** (fromFinal + 1);
    const label = low === high ? String(low) : `${low}-${high}`;
    for (const match of round.matches) {
      if (!isDecided(match) || !hasWinner(match)) continue;
      assign(loserOf(match), low, label);
    }
  }

  // 季军赛能进一步确定第 3、4 名，放在最后覆盖 3-4 区间。
  for (const round of bracket.rounds ?? []) {
    if (round.round !== 'x') continue;
    for (const match of round.matches) {
      if (!isDecided(match) || !hasWinner(match)) continue;
      assign(winnerOf(match), 3, '3');
      assign(loserOf(match), 4, '4');
    }
  }
  return out;
}

/**
 * 推导「队伍 → 名次 → 奖金」。
 * 只根据已结束的淘汰赛对阵；瑞士轮阶段不推断最终名次，未知标记为「待定」。
 */
export function derivePlacements(event) {
  const placed = new Map();
  // 只取最后一个 bracket 阶段作为主淘汰赛：早期分组阶段冠军不能与总冠军并列第 1。
  const brackets = (event?.stages ?? []).filter((stage) => stage.bracket);
  const main = brackets[brackets.length - 1];
  if (main) {
    for (const [code, info] of bracketPlacements(main.bracket)) {
      placed.set(code, { ...info, stage: main.name ?? null });
    }
  }

  const rows = (event?.participants ?? []).map((participant) => {
    // code 缺失时（队名解析失败）用参赛队名兜底：Bracket 里可能正是同一个全名字符串。
    const found = (participant.code ? placed.get(participant.code) : null)
      ?? placed.get(participant.name)
      ?? null;
    return {
      code: participant.code ?? null,
      name: participant.name,
      page: participant.page ?? null,
      logoPath: participant.logoPath ?? null,
      place: found?.place ?? null,
      placeLabel: found?.label ?? '待定',
      prizeUsd: found ? prizeForPlace(event?.prizes, found.place) : null,
      stage: found?.stage ?? null,
    };
  });

  rows.sort((a, b) => {
    if (a.place == null && b.place == null) return a.name.localeCompare(b.name);
    if (a.place == null) return 1;
    if (b.place == null) return -1;
    if (a.place !== b.place) return a.place - b.place;
    return a.name.localeCompare(b.name);
  });
  return rows;
}

/** 校验 events.json；允许空赛事表（赛事页暂时抓不到时不阻塞赛程）。 */
export function validateEvents(data) {
  const errors = [];
  if (!data || typeof data !== 'object') errors.push('events 不是对象');
  const tournaments = data?.tournaments;
  if (!tournaments || typeof tournaments !== 'object' || Array.isArray(tournaments)) {
    errors.push('events.tournaments 不是对象');
  }
  for (const [id, event] of Object.entries(tournaments ?? {})) {
    if (!event?.meta) errors.push(`赛事 ${id} 缺少 meta`);
    if (event?.id !== undefined && event.id !== id) errors.push(`赛事 ${id} 的 id 字段与键不一致`);
    if (!Array.isArray(event?.participants)) errors.push(`赛事 ${id} 缺少 participants`);
    else {
      for (const participant of event.participants) {
        if (!participant || typeof participant.name !== 'string' || !participant.name) {
          errors.push(`赛事 ${id} 存在缺少 name 的参赛队`);
        }
      }
    }
    for (const stage of event?.stages ?? []) {
      if (!stage?.name) errors.push(`赛事 ${id} 存在无名阶段`);
      if (stage?.standings && !Array.isArray(stage.standings.rows)) {
        errors.push(`赛事 ${id} 阶段 ${stage.name} 的 standings.rows 非数组`);
      }
    }
  }
  if (errors.length) throw new Error(`赛事数据校验失败：\n- ${errors.join('\n- ')}`);
  return true;
}

/** 校验 teams.json。 */
export function validateTeams(data) {
  const errors = [];
  if (!data || typeof data !== 'object') {
    errors.push('队伍数据不是对象');
  } else if (!data.teams || typeof data.teams !== 'object' || Array.isArray(data.teams)) {
    errors.push('teams 字段不是对象');
  } else {
    for (const [key, team] of Object.entries(data.teams)) {
      if (!team || typeof team !== 'object') {
        errors.push(`队伍 ${key} 不是对象`);
        continue;
      }
      if (typeof team.name !== 'string' || !team.name) errors.push(`队伍 ${key} 缺少 name`);
      if (!Array.isArray(team.squad)) errors.push(`队伍 ${key} 的 squad 不是数组`);
    }
  }
  if (errors.length) throw new Error(`队伍数据校验失败：\n- ${errors.join('\n- ')}`);
  return true;
}
