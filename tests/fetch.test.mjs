import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canonicalTeamCodes,
  collectStageMatches,
  matchBaseId,
  mergeTeamNames,
  preferNonEmpty,
  stableGeneratedAt,
  teamDataKey,
} from '../scripts/fetch.mjs';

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

  // 有 Matchlist 时以 Matchlist 为准，避免同一场重复。
  const listed = `{{Matchlist|id=x|title=Playoffs
|{{Match|opponent1={{TeamOpponent|a}}|opponent2={{TeamOpponent|b}}|date=December 13, 2026 - 12:00 {{Abbr/SGT}}|finished=true|hltv=1
|map1={{Map|map=Mirage|finished=true|t1t=13|t1ct=0|t2t=5|t2ct=0}}}}}}`;
  assert.equal(collectStageMatches(listed).length, 1);
  assert.equal(collectStageMatches('').length, 0);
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