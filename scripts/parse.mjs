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

/** 解析模板内部文本为 { name, positional, named }。 */
export function parseParams(inner) {
  const parts = splitTopLevel(inner, '|');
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
  const found = [];
  let idx = 0;
  while (idx < text.length - 1) {
    const start = text.indexOf('{{', idx);
    if (start === -1) break;
    const extracted = extractTemplateAt(text, start);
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

/** 解析 {{TeamOpponent|fut}} → { code }。 */
export function parseTeamOpponent(value) {
  const text = (value ?? '').trim();
  const tpl = findTemplates(text, 'TeamOpponent')[0];
  if (!tpl) {
    const plain = text.replace(/[{}]/g, '').trim();
    return { code: plain || 'tbd' };
  }
  return { code: (tpl.params.positional[0] ?? tpl.params.named.team ?? 'tbd').trim() };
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
  const hasAny = mapName !== '' || score1 !== 0 || score2 !== 0;
  return {
    name: mapName,
    score1,
    score2,
    finished: n.finished === 'true',
    hasAny,
  };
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
    if (map.score1 > map.score2) wins1 += 1;
    else if (map.score2 > map.score1) wins2 += 1;
  }

  let winner = null;
  if (named.winner === '1') winner = 0;
  else if (named.winner === '2') winner = 1;
  else if (wins1 !== wins2) winner = wins1 > wins2 ? 0 : 1;

  return {
    team1: team1.code,
    team2: team2.code,
    finished: named.finished === 'true',
    date,
    maps: played,
    mapSlots: maps.length,
    bestOf: maps.length || null,
    score1: wins1,
    score2: wins2,
    winner,
    hltv: named.hltv ? String(named.hltv) : null,
    walkover: named.walkover === 'true' || named.forfeit === 'true',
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
      out.push(match);
    }
  }
  return out;
}

/** 用当前时间推断比赛状态。 */
export function inferStatus(match, nowMs) {
  if (match.finished) return 'finished';
  if (match.date.startUtc == null) return 'unknown';
  const start = match.date.startUtc;
  if (nowMs >= start && nowMs <= start + 5 * 3600 * 1000) return 'live';
  if (nowMs > start + 5 * 3600 * 1000) return 'unknown';
  return 'upcoming';
}

/** 校验生成的数据集，失败抛出错误（用于「门禁失败不写产物」）。 */
export function validateSchedule(data) {
  const errors = [];
  if (!data || typeof data !== 'object') errors.push('数据不是对象');
  if (!Array.isArray(data?.matches) || data.matches.length === 0) errors.push('matches 为空');
  if (!Array.isArray(data?.tournaments) || data.tournaments.length === 0) errors.push('tournaments 为空');
  const ids = new Set();
  for (const m of data?.matches ?? []) {
    if (!m.id) errors.push('存在无 id 的比赛');
    if (ids.has(m.id)) errors.push(`重复 id：${m.id}`);
    ids.add(m.id);
    if (!m.team1 || !m.team2) errors.push(`比赛 ${m.id} 缺少队伍`);
    if (m.bestOf != null && (m.score1 > m.bestOf || m.score2 > m.bestOf)) {
      errors.push(`比赛 ${m.id} 比分超过 BO${m.bestOf}`);
    }
    if (m.winner != null && ![0, 1].includes(m.winner)) errors.push(`比赛 ${m.id} winner 非法`);
  }
  if (errors.length) throw new Error(`数据集校验失败：\n- ${errors.join('\n- ')}`);
  return true;
}
