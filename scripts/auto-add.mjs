/**
 * 自动发现并登记新赛事。
 *
 * 流程：Portal:Tournaments → 过滤近期 S/A/B 级赛事 → 列出赛事子页作为阶段
 * → 追加到 config/tournaments.json。默认只预览，加 --apply 才写入。
 *
 * 用法：node scripts/auto-add.mjs [--apply] [--days=30] [--max=4] [--tiers=S,A,B]
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { LiquipediaClient } from './liquipedia.mjs';
import { parsePortal } from './discover.mjs';
import { extractMatches, parseBracket } from './parse.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG_PATH = path.join(ROOT, 'config', 'tournaments.json');
const DAY = 86400000;

const STAGE_INCLUDE = /(stage|group|swiss|playoff|play-off|bracket|knockout|main event|final|play-?in|regular season|contenders|cup\s*\d+|week\s*\d+)/i;
const STAGE_EXCLUDE = /(qualifier|open|closed|showmatch|women|female|academy|participants|statistics|results|overview|talent|broadcast|format|prize|vrs|ranking|team|roster)/i;
// 只排除资格赛/表演赛等，不能用裸 open/closed：会误杀 BLAST Open、Copenhagen 等正赛。
const EVENT_EXCLUDE = /(qualifier|showmatch|women|female|academy)/i;

/** MediaWiki 标题在 URL 里用下划线、API 返回空格，比较前统一。 */
const normPage = (page) => String(page ?? '').replace(/_/g, ' ').replace(/\s+/g, ' ').trim();


function argValue(name, fallback) {
  const prefix = `--${name}=`;
  const found = process.argv.find((arg) => arg.startsWith(prefix));
  return found ? found.slice(prefix.length) : fallback;
}

export function slugify(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

/** "PGL/2026/Singapore/Stage 1" → "Stage 1" */
export function stageName(page, eventPage) {
  const normalized = normPage(page);
  return normalized.slice(normPage(eventPage).length + 1).trim();
}

function stageRank(name) {
  if (/play-?in/i.test(name)) return 0;
  if (/group|swiss|regular season/i.test(name)) return 10;
  const cup = name.match(/(?:cup|week)\s*(\d+)/i);
  if (cup) return 20 + Number(cup[1]);
  const numeric = name.match(/stage\s*(\d+)/i);
  if (numeric) return 100 + Number(numeric[1]);
  if (/grand\s*final/i.test(name)) return 1300;
  if (/semi-?final/i.test(name)) return 1100;
  if (/quarter-?final/i.test(name)) return 1000;
  if (/playoff|play-off|bracket|knockout/i.test(name)) return 900;
  if (/final/i.test(name)) return 1200;
  return 500;
}

/** 从子页列表里挑出直接子页形式的阶段页，并给出排序后的配置项。 */
export function pickStagePages(eventPage, subpages) {
  const target = `${normPage(eventPage)}/`;
  return subpages
    .filter((page) => normPage(page).startsWith(target))
    .map((page) => ({ page, name: stageName(page, eventPage) }))
    // 只收直接子页：Stage 1/Scoreboard 这类嵌套页不是独立阶段。
    .filter((stage) => stage.name && !stage.name.includes('/'))
    .filter((stage) => STAGE_INCLUDE.test(stage.name) && !STAGE_EXCLUDE.test(stage.name))
    .sort((a, b) => stageRank(a.name) - stageRank(b.name) || a.page.localeCompare(b.page));
}

/** 赛事根页本身是否带赛程（Matchlist 或 Bracket）。 */
export function hasSchedule(text) {
  return extractMatches(text).length > 0 || Boolean(parseBracket(text));
}

/** 根页有赛程时并入 Main Event 阶段；纯 Bracket 单页赛事也靠它兜底。 */
export function withRootStage(stages, rootText, page) {
  if (!hasSchedule(rootText)) return stages;
  if (stages.some((stage) => stage.page === page)) return stages;
  return [{ page, name: 'Main Event' }, ...stages];
}

/** 过滤 Portal 行，保留近期可登记的新赛事。 */
export function selectCandidates(rows, {
  now = Date.now(),
  days = 30,
  max = 4,
  tiers = ['S', 'A', 'B'],
  registered = [],
} = {}) {
  const tierSet = new Set(tiers);
  // Portal 链接带下划线、config 里可能用空格：归一后再比较，避免重复登记。
  const registeredPages = registered.filter(Boolean).map(normPage);
  const minutes = now - DAY;
  const deadline = now + days * DAY;
  return rows
    .filter((row) => tierSet.has(row.tier))
    .filter((row) => row.range && row.range.end >= minutes && row.range.start <= deadline)
    .filter((row) => !EVENT_EXCLUDE.test(row.name))
    .filter((row) => {
      const rowPage = normPage(row.page);
      return !registeredPages.some((page) => (
        rowPage === page || rowPage.startsWith(`${page}/`) || page.startsWith(`${rowPage}/`)
      ));
    })
    .sort((a, b) => (a.range?.start ?? Infinity) - (b.range?.start ?? Infinity))
    .slice(0, max);
}

/** 生成配置对象；id 冲突时追加序号。 */
export function buildTournament(candidate, stages, existingIds = new Set()) {
  const base = slugify(candidate.name) || slugify(candidate.page) || 'tournament';
  let id = base;
  let index = 2;
  while (existingIds.has(id)) {
    id = `${base}-${index}`;
    index += 1;
  }
  return {
    id,
    name: candidate.name,
    eventPage: candidate.page,
    tier: candidate.tier,
    auto: true,
    stages,
  };
}

/** 自动登记的赛事在结束后保留 14 天，之后从配置移除，避免无限增长。 */
export function pruneAutoTournaments(tournaments, schedule, now) {
  const cutoff = new Date(now - 14 * DAY).toISOString().slice(0, 10);
  return tournaments.filter((item) => {
    if (!item.auto) return true;
    const summary = schedule?.tournaments?.find((entry) => entry.id === item.id);
    // endDate 缺失（赛事页没 edate）时退回该赛事最后一场比赛日期。
    let lastDate = summary?.endDate ?? null;
    if (!lastDate) {
      const lastMatch = (schedule?.matches ?? [])
        .filter((match) => match.tournamentId === item.id && match.startUtc)
        .reduce((max, match) => Math.max(max, Date.parse(match.startUtc)), 0);
      if (lastMatch) lastDate = new Date(lastMatch).toISOString().slice(0, 10);
    }
    // 完全没有日期信息时保留，避免误删进行中的自动赛事。
    return !(lastDate && lastDate < cutoff);
  });
}

async function main() {
  const apply = process.argv.includes('--apply');
  const days = Number(argValue('days', 30));
  const max = Number(argValue('max', 4));
  const limit = Number.isFinite(max) && max > 0 ? max : 4;
  const tiers = argValue('tiers', 'S,A,B').split(',').map((tier) => tier.trim().toUpperCase()).filter(Boolean);

  const config = JSON.parse(await fs.readFile(CONFIG_PATH, 'utf8'));
  const schedule = await fs.readFile(path.join(ROOT, 'data', 'schedule.json'), 'utf8')
    .then((text) => JSON.parse(text))
    .catch((error) => {
      // 读不到 schedule 时无法判断自动赛事是否过期，安静跳过修剪会让人误以为已清理。
      console.warn(`schedule.json 读取失败，本轮跳过自动清理：${error.message}`);
      return null;
    });
  const before = config.tournaments ?? [];
  const existing = pruneAutoTournaments(before, schedule, Date.now());
  const pruned = existing.length !== before.length;
  if (pruned) {
    console.log(`移除 ${before.length - existing.length} 个已结束超过 14 天的自动赛事。`);
  }
  const registered = existing.map((item) => item.eventPage);
  const ids = new Set(existing.map((item) => item.id));

  const client = new LiquipediaClient();
  const rows = parsePortal(await client.parsePage('Portal:Tournaments'));
  const candidates = selectCandidates(rows, { days, max: Number.POSITIVE_INFINITY, tiers, registered });

  if (candidates.length === 0) {
    console.log(`没有需要新增的赛事（${tiers.join('/')} 级，未来 ${days} 天）。`);
    if (apply && pruned) await writeConfig(config, existing);
    return;
  }

  const added = [];
  for (const candidate of candidates) {
    // 先探测再计数：探测失败的候选不能每轮都占满 max 名额饿死后面的赛事。
    if (added.length >= limit) break;
    const subpages = await client.listSubpages(candidate.page);
    let stages = pickStagePages(candidate.page, subpages);
    // 单页赛事或根页另带赛程时，把根页作为 Main Event 阶段；纯 Bracket 页也算有赛程。
    const texts = await client.getWikitexts([candidate.page]);
    const rootText = texts.get(candidate.page) ?? texts.get(candidate.page.replace(/ /g, '_')) ?? '';
    stages = withRootStage(stages, rootText, candidate.page);
    if (stages.length === 0) {
      console.log(`跳过 ${candidate.name}：未找到阶段子页。`);
      continue;
    }
    const tournament = buildTournament(candidate, stages, ids);
    ids.add(tournament.id);
    added.push(tournament);
    console.log(`新增 ${tournament.name}（${tournament.tier} 级）：${stages.map((stage) => stage.name).join('、')}`);
  }

  if (added.length === 0) {
    console.log('没有可登记的新赛事。');
    if (apply && pruned) await writeConfig(config, existing);
    return;
  }
  if (!apply) {
    console.log('预览模式，未写入配置；加 --apply 执行写入。');
    console.log(JSON.stringify(added, null, 2));
    return;
  }

  await writeConfig(config, [...existing, ...added]);
  console.log(`已写入 config/tournaments.json，共新增 ${added.length} 个赛事。`);
}

async function writeConfig(config, tournaments) {
  config.tournaments = tournaments;
  const tmp = `${CONFIG_PATH}.tmp`;
  await fs.writeFile(tmp, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
  await fs.rename(tmp, CONFIG_PATH);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`自动登记失败：${error.message}`);
    // 与 fetch.mjs 口径一致：Liquipedia 限流（HTTP 429）属外部暂时性限流，
    // 用退出码 2 表示「软失败/可重试」，由 sync.yml 软跳过（下一轮重试），不判红、也不吞真实错误。
    process.exitCode = /HTTP 429/.test(String(error.message)) ? 2 : 1;
  });
}
