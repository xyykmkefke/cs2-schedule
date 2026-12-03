import test from 'node:test';
import assert from 'node:assert/strict';
import { matchBaseId, teamDataKey } from '../scripts/fetch.mjs';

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