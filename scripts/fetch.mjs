/**
 * 抓取 Liquipedia 赛程并生成 data/schedule.json。
 * 用法：node scripts/fetch.mjs [--dry-run]
 * 退出码：成功 0；抓取或校验失败 1（不写产物，保留上一次数据）。
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  extractMatches,
  inferStatus,
  validateSchedule,
} from './parse.mjs';
import { LiquipediaClient, PAGE_BASE } from './liquipedia.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUTPUT = path.join(ROOT, 'data', 'schedule.json');
const DRY_RUN = process.argv.includes('--dry-run');
/** CI 用：抓取失败时保留旧数据并正常退出，避免定时任务每天报红。 */
const TOLERANT = process.argv.includes('--tolerant');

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
    PLACEHOLDER_CODES.has(match.team1) &&
    PLACEHOLDER_CODES.has(match.team2) &&
    match.date.startUtc == null &&
    !match.hltv
  );
}

/** Liquipedia 页面路径：保留斜杠，只转义各段。 */
function pageUrl(page) {
  const path = page
    .split('/')
    .map((segment) => encodeURIComponent(segment.replace(/ /g, '_')))
    .join('/');
  return PAGE_BASE + path;
}

function teamObject(code, names) {
  const resolved = names.get(code);
  if (!resolved) {
    const label = code === '' || code === 'tbd' ? '待定' : code === 'tba' ? '待宣布' : code.toUpperCase();
    return { code: code || 'tbd', name: label, page: null };
  }
  return { code, name: resolved.name, page: resolved.page };
}

async function main() {
  const config = JSON.parse(await fs.readFile(path.join(ROOT, 'config', 'tournaments.json'), 'utf8'));
  const tournaments = config.tournaments ?? [];
  if (tournaments.length === 0) throw new Error('config/tournaments.json 未配置任何赛事');

  const client = new LiquipediaClient();
  const pages = await client.getWikitexts(tournaments.map((t) => t.page));

  const collected = [];
  const missingPages = [];
  let skipped = 0;
  for (const tournament of tournaments) {
    const wikitext = pages.get(tournament.page) ?? pages.get(tournament.page.replace(/ /g, '_'));
    if (!wikitext) {
      missingPages.push(tournament.page);
      continue;
    }
    const parsed = extractMatches(wikitext);
    for (const match of parsed) {
      if (isPlaceholder(match)) {
        skipped += 1;
        continue;
      }
      collected.push({ tournament, match });
    }
  }
  if (skipped) console.log(`已跳过 ${skipped} 条空占位赛程`);

  const allCodes = new Set();
  for (const { match } of collected) {
    allCodes.add(match.team1);
    allCodes.add(match.team2);
  }
  const names = await client.resolveTeamNames([...allCodes]);

  const now = Date.now();
  const usedIds = new Set();
  const matches = collected.map(({ tournament, match }, index) => {
    const baseId = match.hltv
      ? `${slugify(tournament.page)}:${match.hltv}`
      : `${slugify(tournament.page)}:${match.date.startUtc ?? 'na'}:${match.team1}-${match.team2}:${index}`;
    let id = baseId;
    let suffix = 1;
    while (usedIds.has(id)) {
      id = `${baseId}-${suffix}`;
      suffix += 1;
    }
    usedIds.add(id);

    const team1 = teamObject(match.team1, names);
    const team2 = teamObject(match.team2, names);
    const status = inferStatus(match, now);

    return {
      id,
      tournamentId: slugify(tournament.name),
      tournamentName: tournament.name,
      tournamentPage: tournament.page,
      stage: tournament.stage ?? match.section ?? '',
      tier: tournament.tier ?? '',
      status,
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
      team1: { ...team1, score: match.score1 },
      team2: { ...team2, score: match.score2 },
      maps: match.maps.map((map) => ({
        name: map.name,
        score1: map.score1,
        score2: map.score2,
        finished: map.finished,
      })),
      hltv: match.hltv,
      pageUrl: pageUrl(tournament.page),
    };
  });

  const tournamentMap = new Map();
  for (const tournament of tournaments) {
    if (missingPages.includes(tournament.page)) continue;
    const key = slugify(tournament.name);
    if (!tournamentMap.has(key)) {
      tournamentMap.set(key, {
        id: key,
        name: tournament.name,
        tier: tournament.tier ?? '',
        pages: [],
      });
    }
    tournamentMap.get(key).pages.push(tournament.page);
  }

  const counts = { upcoming: 0, live: 0, finished: 0, unknown: 0 };
  for (const match of matches) counts[match.status] = (counts[match.status] ?? 0) + 1;

  const data = {
    generatedAt: new Date(now).toISOString(),
    source: {
      name: 'Liquipedia',
      url: 'https://liquipedia.net/counterstrike',
      license: 'CC BY-SA 3.0',
      licenseUrl: 'https://creativecommons.org/licenses/by-sa/3.0/',
    },
    timezoneDefault: config.timezoneDefault ?? 'Asia/Shanghai',
    counts,
    tournaments: [...tournamentMap.values()],
    missingPages,
    teams: Object.fromEntries(
      [...names.entries()].map(([code, value]) => [code, value]),
    ),
    matches,
  };

  validateSchedule(data);

  if (DRY_RUN) {
    console.log(`[dry-run] 解析到 ${matches.length} 场比赛，未写入文件`);
    console.log(JSON.stringify(counts));
    return;
  }

  await fs.mkdir(path.dirname(OUTPUT), { recursive: true });
  const tmp = `${OUTPUT}.tmp`;
  await fs.writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  await fs.rename(tmp, OUTPUT);

  console.log(`已写入 ${path.relative(ROOT, OUTPUT)}`);
  console.log(`比赛 ${matches.length} 场：进行中 ${counts.live}，即将开始 ${counts.upcoming}，已结束 ${counts.finished}，状态未知 ${counts.unknown}`);
  if (missingPages.length) console.warn(`未找到页面：${missingPages.join('、')}`);
  const unresolved = [...allCodes].filter((code) => !PLACEHOLDER_CODES.has(code) && !names.has(code));
  if (unresolved.length) console.warn(`部分队伍名未解析：${unresolved.join('、')}`);
}

main().catch((error) => {
  if (TOLERANT) {
    console.warn(`抓取失败，保留上一次数据：${error.message}`);
    return;
  }
  console.error(`抓取失败：${error.message}`);
  process.exitCode = 1;
});
