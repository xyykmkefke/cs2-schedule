import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import nodePath from 'node:path';
import {
  assignMatchIds,
  cachedTournamentData,
  canonicalTeamCodes,
  codesForReuse,
  collectStage,
  collectStageMatches,
  collectTournamentRecord,
  decorateBracket,
  downloadFile,
  logoAction,
  markLogoFailure,
  matchBaseId,
  mergeTeamNames,
  neededTeamKeys,
  nextFallbackSince,
  preferNonEmpty,
  pruneLogos,
  refreshCachedStatus,
  stageFallbackSince,
  stableGeneratedAt,
  teamDataKey,
  teamAliases,
  teamPageNameSet,
  teamsCacheComplete,
  writeAll,
} from '../scripts/fetch.mjs';
import { derivePlacements, parseBracket } from '../scripts/parse.mjs';

test('assignMatchIds 跨阶段去重保留同序双轮、去掉反序重复', () => {
  const used = new Set();
  const base = { date: { startUtc: 1 }, team1: 'a', team2: 'b' };
  // hltv 相同的重复场只保留一场。
  const hltv = { hltv: '999', date: { startUtc: 1 }, team1: 'a', team2: 'b' };
  const seen = new Set();
  assert.equal(assignMatchIds([hltv], 't', used, seen).length, 1);
  assert.equal(assignMatchIds([hltv], 't', used, seen).length, 0);
  // 无 hltv/日期时同序双轮（轮次不同）都要保留。
  const rounds = [
    { ...base, date: { startUtc: null }, section: 'R1' },
    { ...base, date: { startUtc: null }, section: 'R2' },
  ];
  assert.equal(assignMatchIds(rounds, 'cct', new Set()).length, 2);
  // 反序重复（a-b / b-a，同轮）只保留一场。
  const reversed = [
    { ...base, date: { startUtc: null }, team1: 'a', team2: 'b', section: 'R1' },
    { ...base, date: { startUtc: null }, team1: 'b', team2: 'a', section: 'R1' },
  ];
  assert.equal(assignMatchIds(reversed, 'cct', new Set()).length, 1);
});

test('teamAliases 只从真实比赛 code 推导别名', () => {
  const resolved = new Map([
    ['saw', { name: 'SAW', page: 'SAW' }],
    ['Imperial Esports', { name: 'Imperial Esports', page: 'Imperial_Esports' }],
    ['IMP', { name: 'Imperial Esports', page: 'Imperial_Esports' }],
  ]);
  // 展示名不在 allCodes 里，IMP 不能被映射成展示名（否则写出的 code 不在 teams.json）。
  const alias = teamAliases(resolved, new Set(['saw', 'IMP']));
  assert.equal(alias.has('IMP'), false);
  // 两个真实 code 同名同页时仍然归一。
  const dup = teamAliases(new Map([
    ['bb team', { name: 'BetBoom Team', page: 'BetBoom_Team' }],
    ['betboom', { name: 'BetBoom Team', page: 'BetBoom_Team' }],
  ]), new Set(['bb team', 'betboom']));
  assert.equal(dup.get('betboom'), 'bb team');
});

test('matchBaseId 不依赖全局计数，前置比赛增删不改变 id', () => {
  const match = { hltv: null, date: { startUtc: 123 }, team1: 'a', team2: 'b' };
  assert.equal(matchBaseId('t', match), 't:123:a-b');
  assert.equal(matchBaseId('t', match), matchBaseId('t', match));
  assert.equal(matchBaseId('t', { ...match, hltv: '9' }), 't:9');
  assert.equal(matchBaseId('t', { ...match, date: { startUtc: null } }), 't:na:a-b');
});

test('teamDataKey 优先 code，缺失时用规范化 page 键', () => {
  assert.equal(teamDataKey({ code: 'navi', name: 'Natus Vincere' }), 'navi');
  assert.equal(teamDataKey({ code: null, name: 'Nuclear TigeRES' }), 'page:nucleartigeres');
});

test('collectStageMatches 把纯 Bracket 阶段也映射成比赛', () => {
  const bracket = `{{Bracket|Bracket/2|R1M1={{Match|opponent1={{TeamOpponent|a}}|opponent2={{TeamOpponent|b}}
|date=December 13, 2026 - 12:00 {{Abbr/SGT}}|finished=true|winner=1|hltv=2400796
|map1={{Map|map=Mirage|finished=true|t1t=13|t1ct=0|t2t=5|t2ct=0}}}}}}`;
  const matches = collectStageMatches(bracket);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].team1, 'a');
  assert.equal(matches[0].hltv, '2400796');
  assert.equal(matches[0].section, '决赛');
  assert.equal(matches[0].round, 1);

  // 有 Matchlist 时不再整份丢弃 Bracket：重复场按 hltv 去重，Bracket 独有场要补进来。
  const listed = `{{Matchlist|id=x|title=Playoffs
|{{Match|opponent1={{TeamOpponent|a}}|opponent2={{TeamOpponent|b}}|date=December 13, 2026 - 12:00 {{Abbr/SGT}}|finished=true|hltv=1
|map1={{Map|map=Mirage|finished=true|t1t=13|t1ct=0|t2t=5|t2ct=0}}}}}}
{{Bracket|Bracket/2|R1M1={{Match|opponent1={{TeamOpponent|a}}|opponent2={{TeamOpponent|b}}
|date=December 13, 2026 - 12:00 {{Abbr/SGT}}|finished=true|winner=1|hltv=1
|map1={{Map|map=Mirage|finished=true|t1t=13|t1ct=0|t2t=5|t2ct=0}}}}
|R1M2={{Match|opponent1={{TeamOpponent|c}}|opponent2={{TeamOpponent|d}}
|date=December 14, 2026 - 12:00 {{Abbr/SGT}}|finished=true|winner=1|hltv=2
|map1={{Map|map=Mirage|finished=true|t1t=13|t1ct=0|t2t=5|t2ct=0}}}}}}`;
  const merged = collectStageMatches(listed);
  assert.equal(merged.length, 2);
  assert.deepEqual(merged.map((match) => match.hltv), ['1', '2']);
  // 独有场保留 Bracket 的阶段/轮次信息。
  assert.equal(merged[1].section, '决赛');
  assert.equal(merged[1].team1, 'c');
  assert.equal(collectStageMatches('').length, 0);
});

test('collectStageMatches 无日期时同队多轮不误吞', () => {
  const text = `{{Matchlist|id=x|title=Group|{{Match|opponent1={{TeamOpponent|c}}|opponent2={{TeamOpponent|d}}|date=December 1, 2026 - 12:00 {{Abbr/UTC}}|hltv=9|map1={{Map|map=Mirage|finished=true|t1t=13|t1ct=0|t2t=5|t2ct=0}}}}}}{{Bracket|Bracket/4|R1M1={{Match|opponent1={{TeamOpponent|a}}|opponent2={{TeamOpponent|b}}|finished=true|winner=1|map1={{Map|map=Mirage|finished=true|t1t=13|t1ct=0|t2t=5|t2ct=0}}}}|R2M1={{Match|opponent1={{TeamOpponent|b}}|opponent2={{TeamOpponent|a}}|finished=true|winner=1|map1={{Map|map=Mirage|finished=true|t1t=13|t1ct=0|t2t=5|t2ct=0}}}}}}`;
  const matches = collectStageMatches(text);
  // 无 hltv/日期时同两队可能在多轮相遇（双败/重赛），不能只按双方去重。
  assert.equal(matches.length, 3);
  assert.deepEqual(matches.map((match) => `${match.team1}/${match.team2}`), ['c/d', 'a/b', 'b/a']);
});

test('decorateBracket 应用别名，名次能对上 participant.code', () => {
  const bracket = parseBracket(`{{Bracket|Bracket/2|R1M1={{Match|opponent1={{TeamOpponent|envy}}|opponent2={{TeamOpponent|saw}}|finished=true|winner=2
|map1={{Map|map=Mirage|finished=true|t1t=5|t1ct=0|t2t=13|t2ct=0}}}}}}`);
  const names = new Map([
    ['nv', { name: 'ENVY', page: 'ENVY' }],
    ['saw', { name: 'SAW', page: 'SAW' }],
  ]);
  const decorated = decorateBracket(bracket, names, new Map([['envy', 'nv']]));
  assert.equal(decorated.rounds[0].matches[0].team1, 'nv');
  assert.equal(decorated.rounds[0].matches[0].team2, 'saw');
  assert.equal(decorated.rounds[0].matches[0].team1Name, 'ENVY');
  const placements = derivePlacements({
    participants: [
      { code: 'nv', name: 'ENVY' },
      { code: 'saw', name: 'SAW' },
    ],
    stages: [{ name: 'Playoffs', bracket: decorated }],
  });
  // envy 输掉这场决赛，名次 2 必须落到 canonical code nv 上。
  assert.equal(placements.find((row) => row.code === 'nv').placeLabel, '2');
});

test('preferNonEmpty 在解析为空时回退旧值', () => {
  const previous = [{ name: 'Old' }];
  assert.deepEqual(preferNonEmpty([], previous), previous);
  assert.deepEqual(preferNonEmpty([{ name: 'New' }], previous), [{ name: 'New' }]);
  assert.equal(preferNonEmpty(null, 'old'), 'old');
});

test('mergeTeamNames 投影字段、裁剪无用键并让 fetched 优先', () => {
  const cached = {
    navi: { name: 'Natus Vincere', page: 'Natus_Vincere', logoPath: 'data/logos/navi.png' },
    stale: { name: 'Stale', page: null },
  };
  const fetched = new Map([['mouz', { name: 'MOUZ', page: 'MOUZ' }]]);
  const merged = mergeTeamNames(cached, fetched, ['navi', 'mouz']);
  assert.deepEqual(Object.keys(merged).sort(), ['mouz', 'navi']);
  assert.deepEqual(merged.navi, { name: 'Natus Vincere', page: 'Natus_Vincere' });
  assert.deepEqual(merged.mouz, { name: 'MOUZ', page: 'MOUZ' });
  assert.equal('logoPath' in merged.navi, false);
});

test('canonicalTeamCodes 把同队多个 code 归一到一个', () => {
  const resolved = new Map([
    ['bb team', { name: 'BetBoom Team', page: 'BetBoom_Team' }],
    ['betboom', { name: 'BetBoom Team', page: 'BetBoom_Team' }],
    ['navi', { name: 'Natus Vincere', page: 'Natus_Vincere' }],
  ]);
  const alias = canonicalTeamCodes(resolved);
  assert.equal(alias.get('betboom'), 'bb team');
  assert.equal(alias.has('bb team'), false);
  assert.equal(alias.has('navi'), false);
});

test('stableGeneratedAt 内容未变时沿用旧时间戳', () => {
  const old = { generatedAt: '2026-12-01T00:00:00.000Z', a: 1, b: { c: [1, 2] } };
  const reordered = { b: { c: [1, 2] }, a: 1, generatedAt: '2026-12-04T00:00:00.000Z' };
  assert.equal(
    stableGeneratedAt(reordered, old, '2026-12-04T01:00:00.000Z'),
    old.generatedAt,
  );
  const changed = { ...reordered, a: 2 };
  assert.equal(
    stableGeneratedAt(changed, old, '2026-12-04T01:00:00.000Z'),
    '2026-12-04T01:00:00.000Z',
  );
  assert.equal(stableGeneratedAt({ a: 1 }, null, 'now'), 'now');
});

test('writeAll 成功写入并清理备份', async () => {
  const dir = await fs.mkdtemp(nodePath.join(os.tmpdir(), 'cs2-writeall-'));
  try {
    const a = nodePath.join(dir, 'a.json');
    const b = nodePath.join(dir, 'b.json');
    await fs.writeFile(a, '{"old":1}');
    await writeAll([[a, { v: 2 }], [b, { v: 3 }]]);
    assert.deepEqual(JSON.parse(await fs.readFile(a, 'utf8')), { v: 2 });
    assert.deepEqual(JSON.parse(await fs.readFile(b, 'utf8')), { v: 3 });
    assert.deepEqual((await fs.readdir(dir)).sort(), ['a.json', 'b.json']);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('writeAll 任一文件替换失败时回滚已写文件', async () => {
  const dir = await fs.mkdtemp(nodePath.join(os.tmpdir(), 'cs2-writeall-'));
  try {
    const a = nodePath.join(dir, 'a.json');
    const b = nodePath.join(dir, 'b.json');
    await fs.writeFile(a, '{"old":1}');
    await fs.writeFile(b, '{"old":2}');
    // 第 4 次 rename 是第二个目标的 tmp→target，注入失败以验证回滚。
    let calls = 0;
    const rename = async (from, to) => {
      calls += 1;
      if (calls === 4) throw new Error('injected rename failure');
      return fs.rename(from, to);
    };
    await assert.rejects(writeAll([[a, { next: 1 }], [b, { next: 2 }]], rename));
    assert.equal(await fs.readFile(a, 'utf8'), '{"old":1}');
    assert.equal(await fs.readFile(b, 'utf8'), '{"old":2}');
    assert.deepEqual((await fs.readdir(dir)).sort(), ['a.json', 'b.json']);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('teamsCacheComplete 把 logoPending 视为不完整', () => {
  const keys = ['a'];
  assert.equal(teamsCacheComplete({ teams: { a: { logoPath: null, coaches: [], logoPending: true } } }, keys), false);
  assert.equal(teamsCacheComplete({ teams: { a: { logoPath: null, coaches: [] } } }, keys), true);
  assert.equal(teamsCacheComplete(null, keys), false);
});

test('markLogoFailure 连续 3 次失败后停止重试', () => {
  const team = {};
  markLogoFailure(team);
  assert.equal(team.logoPending, true);
  markLogoFailure(team);
  assert.equal(team.logoPending, true);
  markLogoFailure(team);
  // 第 3 次仍失败：不再把整份队伍缓存判为不完整，避免永久全量重抓。
  assert.equal(team.logoPending, false);
  assert.equal(team.logoAttempts, 3);
});

test('neededTeamKeys 过滤占位码并与 teams 的键空间一致', () => {
  const events = {
    t: {
      participants: [
        { code: 'navi', name: 'Natus Vincere' },
        { code: 'tbd', name: 'TBD' },
        { code: null, name: 'Nuclear TigeRES' },
      ],
    },
  };
  const names = new Map([
    ['navi', { name: 'Natus Vincere', page: 'Natus_Vincere' }],
    ['bb team', { name: 'BetBoom Team', page: 'BetBoom_Team' }],
  ]);
  const alias = new Map([['betboom', 'bb team']]);
  const keys = neededTeamKeys(
    events,
    ['navi', 'betboom', 'tbd', 'Nuclear TigeRES'],
    names,
    alias,
  );
  assert.equal(keys.includes('navi'), true);
  // 别名归一后应与 teams.json 的 canonical 键一致。
  assert.equal(keys.includes('bb team'), true);
  // 占位码不能要求一个永远不存在的 teams 键。
  assert.equal(keys.includes('tbd'), false);
  // 解析不到 code 的全名必须用 page: 键，而不是裸全名。
  assert.equal(keys.includes('page:nucleartigeres'), true);
  assert.equal(keys.includes('Nuclear TigeRES'), false);
  // 只在赛程出现、从未解析出 info 的 code 不要求 teams 键（构建不会产出）。
  assert.deepEqual(neededTeamKeys({}, ['butterfly'], new Map(), new Map()), []);
});

test('teamPageNameSet 合并赛程独有队伍', () => {
  const names = new Map([
    ['navi', { name: 'Natus Vincere', page: 'Natus_Vincere' }],
    ['butterfly', { name: 'Butterfly (Russian team)', page: 'Butterfly_(Russian_team)' }],
  ]);
  const set = teamPageNameSet(['Natus Vincere', 'Acend'], names);
  assert.deepEqual(
    [...set].sort(),
    ['Acend', 'Butterfly (Russian team)', 'Natus Vincere'].sort(),
  );
});

test('cachedTournamentData 只在 events 与比赛都存在时返回', () => {
  const events = { tournaments: { t: { id: 't', meta: { name: 'T' } } } };
  const schedule = {
    matches: [
      { id: 'm1', tournamentId: 't' },
      { id: 'm2', tournamentId: 'other' },
    ],
  };
  const data = cachedTournamentData(events, schedule, 't');
  assert.equal(data.event.id, 't');
  assert.deepEqual(data.matches.map((match) => match.id), ['m1']);
  assert.equal(cachedTournamentData(events, { matches: [] }, 't'), null);
  assert.equal(cachedTournamentData(events, schedule, 'missing'), null);
});

test('nextFallbackSince 延续首次回退时间并在超期后标记 expired', () => {
  const nowIso = '2026-12-10T00:00:00.000Z';
  assert.deepEqual(nextFallbackSince({}, nowIso), { since: nowIso, expired: false });
  const recent = nextFallbackSince({ fallbackSince: '2026-12-05T00:00:00.000Z' }, nowIso);
  assert.equal(recent.since, '2026-12-05T00:00:00.000Z');
  assert.equal(recent.expired, false);
  const old = nextFallbackSince({ fallbackSince: '2026-12-01T00:00:00.000Z' }, nowIso);
  assert.equal(old.expired, true);
});

test('队伍构建循环在对象字面量前声明 cached', async () => {
  const src = await fs.readFile(new URL('../scripts/fetch.mjs', import.meta.url), 'utf8');
  const loop = src.indexOf('for (const name of teamPageNames)');
  const decl = src.indexOf('const cached = cachedTeams?.teams?.[key];', loop);
  const use = src.indexOf('logoAttempts: cached?.logoAttempts', loop);
  const ifText = src.indexOf('if (!text) {', loop);
  // cached 若只在 if (!text) 块里声明，对象字面量会 ReferenceError（整轮队伍刷新被吞）。
  assert.ok(loop > 0 && decl > loop, '缺少循环内的 cached 声明');
  assert.ok(decl < ifText, 'cached 必须在 if (!text) 之前声明');
  assert.ok(use > decl, 'cached 必须在 logoAttempts 之前声明');
});

test('generatedAt 在 Logo 回写之后计算', async () => {
  const src = await fs.readFile(new URL('../scripts/fetch.mjs', import.meta.url), 'utf8');
  const stableAt = src.indexOf('schedule.generatedAt = stableGeneratedAt');
  const logoAt = src.lastIndexOf('markLogoFailure(item.team)');
  assert.ok(stableAt > 0 && logoAt > 0, '缺少 generatedAt 或 logo 失败回写点');
  // logo 下载失败会新增 logoPending、改 logoPath，时间戳必须在这些写回之后才算。
  assert.ok(stableAt > logoAt, 'generatedAt 不能早于 Logo 回写计算');
});

test('pruneLogos 在写盘成功之后才删除孤儿', async () => {
  const src = await fs.readFile(new URL('../scripts/fetch.mjs', import.meta.url), 'utf8');
  const writeAt = src.lastIndexOf('await writeAll([');
  const pruneAt = src.lastIndexOf('await pruneLogos(');
  assert.ok(writeAt > 0 && pruneAt > 0, '缺少 writeAll 或 pruneLogos 调用');
  // 先删图片再写盘时，writeAll 回滚会让旧 JSON 引用已删除的 logo。
  assert.ok(pruneAt > writeAt, 'pruneLogos 必须在 writeAll 之后');
});

test('队伍重抓后 TTL 续期，不再冻结 generatedAt', async () => {
  const src = await fs.readFile(new URL('../scripts/fetch.mjs', import.meta.url), 'utf8');
  // 内容稳定化只能用于未重抓的情形；重抓后必须写 nowIso，否则 7 天 TTL 永不续期。
  assert.match(src, /teamsData\.generatedAt = teamsRefetched\s*\?\s*nowIso/);
  assert.match(src, /teamsRefetched = true;/);
});

test('markLogoFailure 接到 pending 与下载失败两条路径', async () => {
  const src = await fs.readFile(new URL('../scripts/fetch.mjs', import.meta.url), 'utf8');
  // 必须断言调用在分支块内，只测“附近出现过”会被移出 if/catch 的变异骗过。
  const pendingStart = src.indexOf("if (action === 'pending') {");
  const pendingEnd = src.indexOf('const ext =', pendingStart);
  assert.ok(pendingStart > 0 && pendingEnd > pendingStart, '缺少 pending 分支');
  assert.ok(
    src.slice(pendingStart, pendingEnd).includes('markLogoFailure(team)'),
    'pending 分支内必须标记失败',
  );
  const warnAt = src.indexOf('Logo 下载失败', src.indexOf('downloadFile(item.url'));
  const catchStart = src.lastIndexOf('} catch (error) {', warnAt);
  assert.ok(warnAt > 0 && catchStart > 0, '缺少下载失败分支');
  // 从 catch 起始花括号配平出块体，调用移出 catch 就会落空。
  let depth = 0;
  let catchEnd = catchStart;
  for (let i = src.indexOf('{', catchStart); i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') {
      depth -= 1;
      if (depth === 0) { catchEnd = i; break; }
    }
  }
  assert.ok(
    src.slice(catchStart, catchEnd + 1).includes('markLogoFailure(item.team)'),
    'catch 块内必须标记失败',
  );
});

test('placements 重算在 Logo 下载之后', async () => {
  const src = await fs.readFile(new URL('../scripts/fetch.mjs', import.meta.url), 'utf8');
  const placementAt = src.lastIndexOf('event.placements = derivePlacements(event);');
  const logoAt = src.lastIndexOf('markLogoFailure(');
  assert.ok(placementAt > 0 && logoAt > 0, '缺少 placements 重算或 Logo 失败回写');
  assert.ok(placementAt > logoAt, 'placements 必须在 Logo 下载之后重算');
});

test('codesForReuse 只取缓存比赛，丢弃本轮已解析阶段的新 code', () => {
  const codes = codesForReuse([
    { team1: { code: 'a' }, team2: { code: 'b' } },
    { team1: { code: null }, team2: { code: 'c' } },
  ]);
  assert.deepEqual([...codes].sort(), ['a', 'b', 'c']);
  // 阶段页缺失时主流程用这个集合整体替换 recordCodes，不能把本轮新增队伍带进 teams。
  assert.equal(codes.has('leaked-new-code'), false);
});

test('writeAll 内容未变时不重写目标', async () => {
  const dir = await fs.mkdtemp(nodePath.join(os.tmpdir(), 'cs2-writeall-'));
  try {
    const target = nodePath.join(dir, 'a.json');
    await writeAll([[target, { v: 1 }]]);
    const before = await fs.stat(target);
    let calls = 0;
    const rename = async (from, to) => {
      calls += 1;
      return fs.rename(from, to);
    };
    await writeAll([[target, { v: 1 }]], rename);
    const after = await fs.stat(target);
    // 完全一致时不应 rename，mtime 必须保持不变（否则 304 跨小时失效）。
    assert.equal(calls, 0);
    assert.equal(after.mtimeMs, before.mtimeMs);
    // 内容变化时仍正常替换。
    await writeAll([[target, { v: 2 }]], rename);
    assert.equal(calls, 2);
    assert.deepEqual(JSON.parse(await fs.readFile(target, 'utf8')), { v: 2 });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('logoAction 区分跳过、待重试与下载', () => {
  const team = { image: 'A.png' };
  // 无图源信息：保持现状，不能因此永远标记不完整。
  assert.equal(logoAction({ team: { image: null }, cachedUsable: false, url: null }), 'skip');
  // 本地缓存与图源一致且文件仍在。
  assert.equal(logoAction({ team, cachedUsable: true, url: 'https://x/a.png' }), 'skip');
  // 有图源但本轮拿不到直链：标记 pending 迫使下轮重试。
  assert.equal(logoAction({ team, cachedUsable: false, url: null }), 'pending');
  assert.equal(logoAction({ team, cachedUsable: false, url: 'https://x/a.png' }), 'download');
});

test('stageFallbackSince 用独立计时并在 7 天后过期', () => {
  const nowIso = '2026-12-10T00:00:00.000Z';
  // 首次缺失：从本轮开始计时。
  const first = stageFallbackSince({ cachedEvent: {}, nowIso });
  assert.equal(first.since, nowIso);
  assert.equal(first.expired, false);
  // 主页的 fallbackSince 不参与阶段计时（旧字段只代表主页）。
  const mainOnly = stageFallbackSince({
    cachedEvent: { fallbackSince: '2026-12-01T00:00:00.000Z' }, nowIso,
  });
  assert.equal(mainOnly.since, nowIso);
  // 已持久化的 stageFallbackSince 继续沿用。
  const carried = stageFallbackSince({
    cachedEvent: { stageFallbackSince: '2026-12-05T00:00:00.000Z' }, nowIso,
  });
  assert.equal(carried.since, '2026-12-05T00:00:00.000Z');
  assert.equal(carried.expired, false);
  // 超过 7 天必须过期。
  const expired = stageFallbackSince({
    cachedEvent: { stageFallbackSince: '2026-12-01T00:00:00.000Z' }, nowIso,
  });
  assert.equal(expired.expired, true);
  // 损坏时间戳 fail-closed。
  const broken = stageFallbackSince({ cachedEvent: { stageFallbackSince: 'garbage' }, nowIso });
  assert.equal(broken.expired, true);
});

test('refreshCachedStatus 让复用比赛随开赛时间与比分更新', () => {
  const now = Date.parse('2026-12-05T12:00:00.000Z');
  const base = {
    status: 'upcoming',
    startUtc: '2026-12-05T10:00:00.000Z',
    bestOf: 3,
    score1: 0,
    score2: 0,
  };
  // 已开赛但未分胜负 → unknown，不能一直停在 upcoming。
  assert.equal(refreshCachedStatus(base, now), 'unknown');
  // 未来比赛仍是 upcoming。
  assert.equal(refreshCachedStatus({ ...base, startUtc: '2026-12-06T10:00:00.000Z' }, now), 'upcoming');
  // 比分达决胜分 → finished。
  assert.equal(refreshCachedStatus({ ...base, score1: 2 }, now), 'finished');
  // 已 finished 的不回退。
  assert.equal(refreshCachedStatus({ ...base, status: 'finished' }, now), 'finished');
  // 时间损坏 → unknown。
  assert.equal(refreshCachedStatus({ ...base, startUtc: 'garbage' }, now), 'unknown');
});

const bracketText = `{{Bracket|Bracket/2|R1M1={{Match|opponent1={{TeamOpponent|a}}|opponent2={{TeamOpponent|b}}|date=December 13, 2026 - 12:00 {{Abbr/SGT}}|finished=true|winner=1|hltv=1
|map1={{Map|map=Mirage|finished=true|t1t=13|t1ct=0|t2t=5|t2ct=0}}}}}}`;
const baseTournament = {
  id: 't',
  name: 'T',
  eventPage: 'T',
  stages: [{ page: 'T/Stage', name: 'Main' }],
};
const cachedEvents = {
  tournaments: {
    t: {
      id: 't',
      meta: { name: 'T' },
      participants: [],
      prizes: null,
      fallbackSince: '2026-12-04T00:00:00.000Z',
    },
  },
};
const cachedSchedule = {
  matches: [{ id: 'm1', tournamentId: 't', team1: { code: 'cached' }, team2: { code: 'other' } }],
};

test('collectTournamentRecord 正常解析赛事主页与阶段页', () => {
  const pageTexts = new Map([['T', '{{Infobox league|name=T}}'], ['T/Stage', bracketText]]);
  const result = collectTournamentRecord({
    tournament: baseTournament,
    pageTexts,
    cachedEvents: null,
    cachedSchedule: null,
    nowIso: '2026-12-05T00:00:00.000Z',
  });
  assert.ok(result.record);
  assert.equal(result.record.stages.length, 1);
  assert.deepEqual([...result.codes].sort(), ['a', 'b']);
  assert.equal(result.missing.length, 0);
});

test('collectTournamentRecord 主页缺失沿用缓存并延续 fallbackSince', () => {
  const pageTexts = new Map([['T/Stage', bracketText]]);
  const result = collectTournamentRecord({
    tournament: baseTournament,
    pageTexts,
    cachedEvents,
    cachedSchedule,
    nowIso: '2026-12-05T00:00:00.000Z',
  });
  assert.equal(result.record.meta.name, 'T');
  assert.equal(result.record.fallbackSince, '2026-12-04T00:00:00.000Z');
  assert.deepEqual(result.missing, ['T']);
});

test('collectTournamentRecord 主页缺失且无历史时跳过赛事', () => {
  const result = collectTournamentRecord({
    tournament: baseTournament,
    pageTexts: new Map(),
    cachedEvents: null,
    cachedSchedule: null,
    nowIso: '2026-12-05T00:00:00.000Z',
  });
  assert.equal(result.record, null);
  assert.deepEqual(result.missing, ['T']);
});

test('collectTournamentRecord 主页持续缺失超 7 天时抛错', () => {
  assert.throws(() => collectTournamentRecord({
    tournament: baseTournament,
    pageTexts: new Map([['T/Stage', bracketText]]),
    cachedEvents,
    cachedSchedule,
    nowIso: '2026-12-20T00:00:00.000Z',
  }), /主页持续缺失/);
});

test('collectTournamentRecord 主页恢复后清除 fallbackSince', () => {
  const pageTexts = new Map([['T', '{{Infobox league|name=T}}'], ['T/Stage', bracketText]]);
  const result = collectTournamentRecord({
    tournament: baseTournament,
    pageTexts,
    cachedEvents,
    cachedSchedule,
    nowIso: '2026-12-05T00:00:00.000Z',
  });
  assert.equal(result.record.fallbackSince, null);
});

test('collectTournamentRecord 阶段页缺失时只沿用缓存比赛与队伍', () => {
  const twoStages = {
    ...baseTournament,
    stages: [{ page: 'T/A', name: 'A' }, { page: 'T/B', name: 'B' }],
  };
  // A 阶段解析出 leaked 队，但 B 阶段缺失导致整份 record 被丢弃，leaked 不能进 teams。
  const pageTexts = new Map([
    ['T', '{{Infobox league|name=T}}'],
    ['T/A', bracketText],
  ]);
  const result = collectTournamentRecord({
    tournament: twoStages,
    pageTexts,
    cachedEvents,
    cachedSchedule,
    nowIso: '2026-12-05T00:00:00.000Z',
  });
  assert.ok(result.record.reuse);
  assert.deepEqual([...result.codes].sort(), ['cached', 'other']);
  assert.equal(result.codes.has('a'), false);
  assert.deepEqual(result.missing, ['T/B']);
  // 主页正常时不应写 fallbackSince；阶段缺失用独立计时。
  assert.equal(result.record.fallbackSince, null);
  assert.equal(result.record.stageFallbackSince, '2026-12-05T00:00:00.000Z');
});

test('collectTournamentRecord 阶段页连续缺失 7 天后抛错', () => {
  const cachedWithStage = {
    tournaments: {
      t: {
        ...cachedEvents.tournaments.t,
        fallbackSince: undefined,
        stageFallbackSince: '2026-12-01T00:00:00.000Z',
      },
    },
  };
  assert.throws(() => collectTournamentRecord({
    tournament: baseTournament,
    pageTexts: new Map([['T', '{{Infobox league|name=T}}']]),
    cachedEvents: cachedWithStage,
    cachedSchedule,
    nowIso: '2026-12-10T00:00:00.000Z',
  }), /阶段页持续缺失/);
});

test('collectTournamentRecord 阶段页缺失且无历史时抛错', () => {
  assert.throws(() => collectTournamentRecord({
    tournament: baseTournament,
    pageTexts: new Map([['T', '{{Infobox league|name=T}}']]),
    cachedEvents: null,
    cachedSchedule: null,
    nowIso: '2026-12-05T00:00:00.000Z',
  }), /阶段页缺失且无历史数据/);
});

test('collectTournamentRecord 对损坏的 fallbackSince 按已过期处理', () => {
  const broken = { tournaments: { t: { ...cachedEvents.tournaments.t, fallbackSince: 'garbage' } } };
  assert.throws(() => collectTournamentRecord({
    tournament: baseTournament,
    pageTexts: new Map([['T/Stage', bracketText]]),
    cachedEvents: broken,
    cachedSchedule,
    nowIso: '2026-12-05T00:00:00.000Z',
  }), /主页持续缺失/);
});

test('downloadFile 只接受位图、限制大小并原子写入', async () => {
  const dir = await fs.mkdtemp(nodePath.join(os.tmpdir(), 'cs2-logo-'));
  const payload = Buffer.alloc(200, 7);
  const server = http.createServer((req, res) => {
    if (req.url === '/ok.png') {
      res.writeHead(200, { 'content-type': 'image/png', 'content-length': payload.length });
      res.end(payload);
      return;
    }
    if (req.url === '/bad.svg') {
      res.writeHead(200, { 'content-type': 'image/svg+xml' });
      res.end('<svg onload="alert(1)"/>');
      return;
    }
    if (req.url === '/big.png') {
      res.writeHead(200, { 'content-type': 'image/png', 'content-length': 3 * 1024 * 1024 });
      res.end(Buffer.alloc(10));
      return;
    }
    if (req.url === '/big-chunked.png') {
      // 没有 content-length：必须靠读取后的 buffer 长度兜底。
      res.writeHead(200, { 'content-type': 'image/png' });
      res.end(Buffer.alloc(3 * 1024 * 1024));
      return;
    }
    if (req.url === '/redirect.png') {
      res.writeHead(302, { location: 'http://example.invalid/x.png' });
      res.end();
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  const target = nodePath.join(dir, 'team.png');
  try {
    await assert.rejects(downloadFile(`${base}/bad.svg`, target), /非位图/);
    await assert.rejects(downloadFile(`${base}/big.png`, target), /大小上限/);
    await assert.rejects(downloadFile(`${base}/big-chunked.png`, target), /大小上限/);
    // redirect:'error'：图源跳转一律拒绝，不能跟到未知主机。
    await assert.rejects(downloadFile(`${base}/redirect.png`, target), (error) => {
      const message = `${error?.message ?? ''} ${error?.cause?.message ?? ''}`;
      return /redirect/i.test(message);
    });
    await downloadFile(`${base}/ok.png`, target);
    assert.equal((await fs.stat(target)).size, payload.length);
    assert.deepEqual((await fs.readdir(dir)).sort(), ['team.png']);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('pruneLogos 只删除无引用的位图', async () => {
  const dir = await fs.mkdtemp(nodePath.join(os.tmpdir(), 'cs2-logos-'));
  try {
    for (const name of ['keep.png', 'orphan.png', 'note.tmp', 'readme.txt']) {
      await fs.writeFile(nodePath.join(dir, name), 'x');
    }
    const removed = await pruneLogos(dir, ['data/logos/keep.png']);
    assert.deepEqual(removed, ['orphan.png']);
    // 非位图与临时文件交给各自清理逻辑，不能被误删。
    assert.deepEqual((await fs.readdir(dir)).sort(), ['keep.png', 'note.tmp', 'readme.txt']);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('collectStage 一次返回比赛与 Bracket 供组装复用', () => {
  const stage = collectStage(bracketText);
  assert.equal(stage.matches.length, 1);
  assert.ok(stage.bracket);
  assert.equal(stage.bracket.totalRounds, 1);
  assert.equal(stage.swissMeta, null);
});