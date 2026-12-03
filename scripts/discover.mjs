/**
 * 赛事自动发现（只生成候选清单，不修改 config/tournaments.json）。
 *
 * 读取 Liquipedia 的 Portal:Tournaments 渲染表（1 次 action=parse），
 * 提取未来约半年的 S/A 级赛事，输出到 ../参考/赛事候选.json 与 .md，
 * 由人工确认后再追加到 config/tournaments.json。
 *
 * 用法：node scripts/discover.mjs [--all]
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { LiquipediaClient, PAGE_BASE } from './liquipedia.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.resolve(ROOT, '..', '参考');
const WINDOW_DAYS = 180;
const MONTHS = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

/** MediaWiki 标题在 URL 里用下划线、API 返回空格，比较前统一。 */
const normPage = (page) => String(page ?? '').replace(/_/g, ' ').replace(/\s+/g, ' ').trim();

function decode(text) {
  return String(text ?? '')
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

function textOf(html) {
  return decode(html).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

/** `Nov 24 – Dec 13, 2026` / `Dec 01–13, 2026` / `Dec 28, 2025 – Jan 5, 2026` → { start, end }（UTC 日期）。 */
export function parseDateRange(raw) {
  const match = String(raw ?? '').match(
    /^([A-Za-z]{3})[a-z]*\s+(\d{1,2})(?:,\s*(\d{4}))?\s*(?:[–-]\s*(?:([A-Za-z]{3})[a-z]*\s*)?(\d{1,2})(?:,\s*(\d{4}))?)?/,
  );
  if (!match) return null;
  const startMonth = MONTHS[match[1].toLowerCase()];
  const startDay = Number(match[2]);
  const explicitStartYear = match[3] ? Number(match[3]) : null;
  const endMonth = match[4] ? MONTHS[match[4].toLowerCase()] : startMonth;
  const endDay = match[5] ? Number(match[5]) : startDay;
  const explicitEndYear = match[6] ? Number(match[6]) : null;
  if (!startMonth || !endMonth) return null;
  let startYear = explicitStartYear ?? explicitEndYear;
  let endYear = explicitEndYear ?? explicitStartYear;
  if (startYear == null || endYear == null) return null;
  // 只写一个年份时，跨年区间按月份回推/顺延。
  if (explicitStartYear == null) startYear = startMonth > endMonth ? endYear - 1 : endYear;
  if (explicitEndYear == null) endYear = endMonth < startMonth ? startYear + 1 : startYear;
  const start = Date.UTC(startYear, startMonth - 1, startDay);
  const end = Date.UTC(endYear, endMonth - 1, endDay);
  return Number.isFinite(start) && Number.isFinite(end) ? { start, end } : null;
}

/** 从 Portal:Tournaments 的 HTML 解析赛事行。 */
export function parsePortal(html) {
  const rows = [];
  for (const chunk of String(html ?? '').split(/<tr[^>]*>/i).slice(1)) {
    const row = chunk.split(/<\/tr>/i)[0] ?? '';
    // 赛事名格可能先放国旗/包装 span，再放链接：先取整格，再找第一个赛事锚点。
    const cellMatch = row.match(/<td[^>]*class="[^"]*tournament[^"]*"[^>]*>([\s\S]*?)<\/td>/i);
    if (!cellMatch) continue;
    const cellHtml = cellMatch[1];
    const link = cellHtml.match(/<a[^>]+href="\/counterstrike\/([^"#?]+)"[^>]*>([\s\S]*?)<\/a>/i);
    if (!link) {
      console.warn('Portal 行缺少赛事链接，已跳过');
      continue;
    }
    const href = link[1];
    // 名字里可能带引用角标 [1]，去掉后再作为展示名。
    const name = textOf(link[2]).replace(/\s*\[\d+\]\s*$/, '').trim();

    const tierMatch = row.match(/href="\/counterstrike\/([SABC])-Tier_Tournaments"/i);
    // 按单元格原始 HTML 是否包含该赛事链接定位列，名字格带角标/图标也不会错位。
    const cellsHtml = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((cell) => cell[1]);
    const index = cellsHtml.findIndex((cell) => cell.includes(href));
    const after = index >= 0 ? cellsHtml.slice(index + 1).map((cell) => textOf(cell)) : [];
    const dateText = after[0] ?? '';
    const prizeText = after[1] ?? '';
    const location = after[2] ?? '';
    const teamsText = after[3] ?? '';

    rows.push({
      name,
      page: decodeURIComponent(href),
      url: PAGE_BASE + href,
      tier: tierMatch ? `${tierMatch[1].toUpperCase()}` : '',
      dateText,
      range: parseDateRange(dateText),
      prizeUsd: Number(prizeText.replace(/[^0-9.]/g, '')) || null,
      location,
      teams: Number(teamsText.replace(/[^0-9]/g, '')) || null,
    });
  }
  return rows;
}

function formatDay(ms) {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

async function main() {
  const allTiers = process.argv.includes('--all');
  const config = JSON.parse(await fs.readFile(path.join(ROOT, 'config', 'tournaments.json'), 'utf8'));
  // Portal 链接用下划线、config 里可能用空格：归一后再比较。
  const registered = new Set((config.tournaments ?? []).map((item) => normPage(item.eventPage)));

  const client = new LiquipediaClient();
  const html = await client.parsePage('Portal:Tournaments');
  const rows = parsePortal(html);
  // 结构变化时宁可报错，也不要用空候选覆盖上一次有效输出。
  if (rows.length === 0) throw new Error('Portal 解析到 0 行，拒绝覆盖候选文件');

  const now = Date.now();
  const from = now - 86400000;
  const to = now + WINDOW_DAYS * 86400000;
  const candidates = rows
    .filter((row) => (allTiers ? true : ['S', 'A'].includes(row.tier)))
    .filter((row) => !registered.has(normPage(row.page)))
    .filter((row) => (row.range ? row.range.end >= from && row.range.start <= to : false))
    .sort((a, b) => (a.range?.start ?? Infinity) - (b.range?.start ?? Infinity));

  const payload = {
    generatedAt: new Date(now).toISOString(),
    source: 'https://liquipedia.net/counterstrike/Portal:Tournaments',
    note: '自动发现结果仅供参考，需人工确认后再写入 config/tournaments.json。',
    scope: { tiers: allTiers ? 'S/A/B/C' : 'S/A', windowDays: WINDOW_DAYS, excluded: [...registered] },
    candidates,
  };

  const markdown = [
    '# 赛事候选（自动发现）',
    '',
    `- 生成时间：${payload.generatedAt}`,
    `- 范围：${allTiers ? 'S/A/B/C' : 'S/A'} 级，未来 ${WINDOW_DAYS} 天；已排除配置中赛事`,
    '- 说明：仅候选清单，需人工确认后追加到 `config/tournaments.json`。',
    '',
    '| 级别 | 赛事 | 日期 | 奖金 | 地点 | 队数 | 页面 |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...candidates.map((row) => `| ${row.tier || '?'} | ${row.name} | ${row.dateText} | ${row.prizeUsd ? `$${row.prizeUsd.toLocaleString('en-US')}` : '—'} | ${row.location || '—'} | ${row.teams ?? '—'} | \`${row.page}\` |`),
    '',
  ].join('\n');

  await fs.mkdir(OUT_DIR, { recursive: true });
  await fs.writeFile(path.join(OUT_DIR, '赛事候选.json'), `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  await fs.writeFile(path.join(OUT_DIR, '赛事候选.md'), markdown, 'utf8');

  console.log(`Portal 共 ${rows.length} 行，候选 ${candidates.length} 个（${allTiers ? 'S/A/B/C' : 'S/A'} 级，未来 ${WINDOW_DAYS} 天）。`);
  console.log(`已写入 参考/赛事候选.json 与 参考/赛事候选.md`);
  for (const row of candidates.slice(0, 10)) {
    console.log(`  ${row.tier || '?'} ${formatDay(row.range.start)} ~ ${formatDay(row.range.end)}  ${row.name}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`赛事发现失败：${error.message}`);
    process.exitCode = 1;
  });
}
