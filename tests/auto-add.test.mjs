import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTournament,
  hasSchedule,
  pickStagePages,
  pruneAutoTournaments,
  selectCandidates,
  slugify,
  stageName,
  withRootStage,
} from '../scripts/auto-add.mjs';

test('stageName 去掉赛事前缀并还原空格', () => {
  assert.equal(stageName('PGL/2026/Singapore/Stage 1', 'PGL/2026/Singapore'), 'Stage 1');
  assert.equal(stageName('IEM/2026/Beijing/Playoffs', 'IEM/2026/Beijing'), 'Playoffs');
});

test('pickStagePages 只保留阶段页并排序', () => {
  const pages = [
    'X/Playoffs',
    'X/Stage 2',
    'X/Stage 1',
    'X/Participants',
    'X/Statistics',
    'X/Qualifier',
    'X/Showmatch',
  ];
  assert.deepEqual(pickStagePages('X', pages), [
    { page: 'X/Stage 1', name: 'Stage 1' },
    { page: 'X/Stage 2', name: 'Stage 2' },
    { page: 'X/Playoffs', name: 'Playoffs' },
  ]);
});

test('pickStagePages 归一化下划线/空格并排除嵌套子页', () => {
  const pages = [
    'CCT/2026/Europe/Series 15/Group Stage',
    'CCT/2026/Europe/Series 15/Group Stage/Scoreboard',
    'CCT/2026/Europe/Series 15/Playoffs',
    'CCT/2026/Europe/Series 15/Playoffs/Match History',
  ];
  assert.deepEqual(
    pickStagePages('CCT/2026/Europe/Series_15', pages).map((stage) => stage.page),
    ['CCT/2026/Europe/Series 15/Group Stage', 'CCT/2026/Europe/Series 15/Playoffs'],
  );
});

test('pickStagePages 识别单数 Final 与 Cup/Week 阶段并按轮次排序', () => {
  const pages = [
    'X/2026/Quarterfinals',
    'X/2026/Semifinal',
    'X/2026/Grand Final',
    'X/2026/Play-In',
    'X/2026/Cup 2',
    'X/2026/Cup 1',
  ];
  assert.deepEqual(pickStagePages('X/2026', pages).map((stage) => stage.name), [
    'Play-In', 'Cup 1', 'Cup 2', 'Quarterfinals', 'Semifinal', 'Grand Final',
  ]);
});

test('withRootStage 把根页赛程并入 Main Event', () => {
  const root = `{{Matchlist|id=x
|{{Match|opponent1={{TeamOpponent|a}}|opponent2={{TeamOpponent|b}}|date=November 28, 2026 - 17:25 {{Abbr/SGT}}|finished=true|map1={{Map|map=Mirage|finished=true|t1t=13|t1ct=0|t2t=5|t2ct=0}}}}
}}`;
  const stages = [{ page: 'X/2026/Playoffs', name: 'Playoffs' }];
  assert.deepEqual(withRootStage(stages, root, 'X/2026'), [
    { page: 'X/2026', name: 'Main Event' },
    { page: 'X/2026/Playoffs', name: 'Playoffs' },
  ]);
  assert.deepEqual(withRootStage(stages, '', 'X/2026'), stages);
});

test('hasSchedule 识别纯 Bracket 页', () => {
  const bracket = '{{Bracket|Bracket/2|R1M1={{Match|opponent1={{TeamOpponent|a}}|opponent2={{TeamOpponent|b}}|finished=true|winner=1}}}}';
  assert.equal(hasSchedule(bracket), true);
  assert.equal(hasSchedule('{{Infobox league|name=X}}'), false);
});

test('selectCandidates 过滤级别、时间、资格赛与已登记赛事', () => {
  const now = Date.parse('2026-11-29T00:00:00Z');
  const day = 86400000;
  const rows = [
    { name: '未来 S 级', page: 'S/2026', tier: 'S', range: { start: now + day, end: now + 5 * day } },
    { name: '未来 B 级', page: 'B/2026', tier: 'B', range: { start: now + 2 * day, end: now + 4 * day } },
    { name: 'C 级', page: 'C/2026', tier: 'C', range: { start: now + day, end: now + 2 * day } },
    { name: '已结束', page: 'Old/2026', tier: 'A', range: { start: now - 10 * day, end: now - 5 * day } },
    { name: '太远', page: 'Far/2026', tier: 'A', range: { start: now + 60 * day, end: now + 70 * day } },
    { name: '欧洲 Qualifier', page: 'Q/2026', tier: 'A', range: { start: now + day, end: now + 2 * day } },
    { name: '已登记', page: 'S/2026', tier: 'S', range: { start: now + day, end: now + 5 * day } },
  ];
  const selected = selectCandidates(rows, { now, days: 30, max: 4, registered: ['S/2026'] });
  assert.deepEqual(selected.map((row) => row.page), ['B/2026']);
});

test('selectCandidates 归一化已登记页面，并保留 Open 正赛', () => {
  const now = Date.parse('2026-11-29T00:00:00Z');
  const day = 86400000;
  const rows = [
    { name: 'BLAST Open 2027', page: 'BLAST/2027/Open', tier: 'S', range: { start: now + day, end: now + 5 * day } },
    { name: '已有联赛', page: 'ESL/2026/Pro_League_Season_21', tier: 'S', range: { start: now + day, end: now + 3 * day } },
  ];
  const selected = selectCandidates(rows, {
    now,
    days: 30,
    max: 4,
    registered: ['ESL/2026/Pro League Season 21'],
  });
  assert.deepEqual(selected.map((row) => row.page), ['BLAST/2027/Open']);
});

test('buildTournament 生成唯一 id 并保留阶段', () => {
  const candidate = { name: 'BLAST Rivals 2027', page: 'BLAST/2027/Rivals', tier: 'A' };
  const stages = [{ page: 'BLAST/2027/Rivals/Playoffs', name: 'Playoffs' }];
  const tournament = buildTournament(candidate, stages, new Set(['blast-rivals-2027']));
  assert.equal(tournament.id, 'blast-rivals-2027-2');
  assert.equal(tournament.tier, 'A');
  assert.equal(tournament.auto, true);
  assert.deepEqual(tournament.stages, stages);
  assert.equal(slugify('PGL Major Singapore 2026'), 'pgl-major-singapore-2026');
});

test('pruneAutoTournaments 移除结束超过 14 天的自动赛事，保留手动赛事', () => {
  const now = Date.parse('2026-12-01T00:00:00Z');
  const tournaments = [
    { id: 'manual', auto: false },
    { id: 'old-auto', auto: true },
    { id: 'fresh-auto', auto: true },
  ];
  const schedule = {
    tournaments: [
      // 手动赛事即使早就结束也不能被自动清理。
      { id: 'manual', endDate: '2026-01-01' },
      { id: 'old-auto', endDate: '2026-11-01' },
      { id: 'fresh-auto', endDate: '2026-11-25' },
    ],
  };
  assert.deepEqual(
    pruneAutoTournaments(tournaments, schedule, now).map((item) => item.id),
    ['manual', 'fresh-auto'],
  );

  // endDate 缺失时退回最后一场比赛日期；无任何日期信息则保留。
  const fallback = pruneAutoTournaments(
    [{ id: 'no-end-auto', auto: true }, { id: 'no-date-auto', auto: true }],
    {
      tournaments: [{ id: 'no-end-auto' }, { id: 'no-date-auto' }],
      matches: [{ tournamentId: 'no-end-auto', startUtc: '2026-11-01T00:00:00Z' }],
    },
    now,
  );
  assert.deepEqual(fallback.map((item) => item.id), ['no-date-auto']);
});
