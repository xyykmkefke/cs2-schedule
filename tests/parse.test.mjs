import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractMatches,
  inferStatus,
  parseMap,
  parseMatch,
  parseMatchDate,
  parseParams,
  parseTeamOpponent,
  splitTopLevel,
  validateSchedule,
} from '../scripts/parse.mjs';

test('splitTopLevel 忽略嵌套模板与链接内的分隔符', () => {
  const parts = splitTopLevel('a|{{B|x|y}}|[[c|d]]|e');
  assert.deepEqual(parts, ['a', '{{B|x|y}}', '[[c|d]]', 'e']);
});

test('parseParams 区分命名参数与位置参数', () => {
  const { name, positional, named } = parseParams('Match|{{TeamOpponent|fut}}|date=November 28, 2026 - 12:00 {{Abbr/SGT}}|finished=true');
  assert.equal(name, 'Match');
  assert.deepEqual(positional, ['{{TeamOpponent|fut}}']);
  assert.equal(named.finished, 'true');
  assert.match(named.date, /Abbr\/SGT/);
});

test('parseMatchDate 按 SGT(UTC+8) 换算为 UTC', () => {
  const d = parseMatchDate('November 28, 2026 - 12:00 {{Abbr/SGT}}');
  assert.equal(d.startUtc, Date.parse('2026-11-28T04:00:00Z'));
  assert.equal(d.tzAbbr, 'SGT');
  assert.equal(d.certain, true);
});

test('parseMatchDate 未知时区标记为不确定', () => {
  const d = parseMatchDate('November 28, 2026 - 12:00 {{Abbr/XYZ}}');
  assert.ok(d.startUtc);
  assert.equal(d.certain, false);
  assert.equal(d.offsetHours, 0);
});

test('parseMatchDate 支持无时区与 ISO 格式', () => {
  assert.equal(parseMatchDate('2026-11-28 - 12:00').startUtc, Date.parse('2026-11-28T12:00:00Z'));
  assert.equal(parseMatchDate('').startUtc, null);
});

test('parseTeamOpponent 取短代码', () => {
  assert.equal(parseTeamOpponent('{{TeamOpponent|fut}}').code, 'fut');
  assert.equal(parseTeamOpponent('{{TeamOpponent|tbd}}').code, 'tbd');
});

test('parseMap 累加常规回合与加时回合', () => {
  const map = parseMap('{{Map|map=Anubis|finished=true|t1t=5|t1ct=7|t2t=5|t2ct=7|o1t1t=1|o1t1ct=3|o1t2t=0|o1t2ct=2}}');
  assert.equal(map.name, 'Anubis');
  assert.equal(map.score1, 16);
  assert.equal(map.score2, 14);
  assert.equal(map.finished, true);
  assert.equal(map.hasAny, true);
});

test('parseMap 空比分占位图不参与比分', () => {
  const map = parseMap('{{Map|map=|finished=|t1t=|t1ct=|t2t=|t2ct=}}');
  assert.equal(map.hasAny, false);
});

test('parseMatch 计算系列赛比分与胜者', () => {
  const inner = `Match
|opponent1={{TeamOpponent|g2}}|opponent2={{TeamOpponent|nip}}
|date=November 28, 2026 - 17:25 {{Abbr/SGT}}|finished=true
|map1={{Map|map=Ancient|finished=true|t1t=5|t1ct=8|t2t=4|t2ct=6}}
|map2={{Map|map=Mirage|finished=true|t1t=4|t1ct=9|t2t=3|t2ct=7}}
|hltv=2400590`;
  const match = parseMatch(inner);
  assert.equal(match.team1, 'g2');
  assert.equal(match.team2, 'nip');
  assert.equal(match.score1, 2);
  assert.equal(match.score2, 0);
  assert.equal(match.winner, 0);
  assert.equal(match.bestOf, 2);
  assert.equal(match.finished, true);
});

test('extractMatches 从 Matchlist 中提取全部比赛并带上分区', () => {
  const wikitext = String.raw`{{Matchlist|id=x|title=Round 2 High Matches|matchsection=Round 2
|{{Match
|opponent1={{TeamOpponent|g2}}|opponent2={{TeamOpponent|nip}}
|date=November 28, 2026 - 17:25 {{Abbr/SGT}}|finished=true
|map1={{Map|map=Ancient|finished=true|t1t=13|t1ct=0|t2t=2|t2ct=0}}
|hltv=1}}
|{{Match
|opponent1={{TeamOpponent|fut}}|opponent2={{TeamOpponent|100t}}
|date=November 29, 2026 - 19:40 {{Abbr/SGT}}|finished=
|map1={{Map|map=|finished=|t1t=|t1ct=|t2t=|t2ct=}}
|hltv=2}}
}}`;
  const matches = extractMatches(wikitext);
  assert.equal(matches.length, 2);
  assert.equal(matches[0].section, 'Round 2 High Matches');
  assert.equal(matches[0].finished, true);
  assert.equal(matches[1].finished, false);
  assert.equal(matches[1].score1, 0);
});

test('inferStatus 区分已结束、进行中、即将开始与未知', () => {
  const base = { finished: false, date: { startUtc: Date.parse('2026-11-29T08:00:00Z') } };
  assert.equal(inferStatus({ finished: true, date: { startUtc: 0 } }, Date.now()), 'finished');
  assert.equal(inferStatus(base, Date.parse('2026-11-29T09:00:00Z')), 'live');
  assert.equal(inferStatus(base, Date.parse('2026-11-29T07:00:00Z')), 'upcoming');
  assert.equal(inferStatus(base, Date.parse('2026-11-29T20:00:00Z')), 'unknown');
  assert.equal(inferStatus({ finished: false, date: { startUtc: null } }, Date.now()), 'unknown');
});

test('validateSchedule 拒绝空数据与重复 id', () => {
  assert.throws(() => validateSchedule({ matches: [], tournaments: [] }), /matches 为空/);
  assert.throws(
    () => validateSchedule({
      tournaments: [{ id: 't' }],
      matches: [
        { id: 'a', team1: 'x', team2: 'y', bestOf: 3, score1: 1, score2: 1, winner: null },
        { id: 'a', team1: 'x', team2: 'y', bestOf: 3, score1: 1, score2: 1, winner: null },
      ],
    }),
    /重复 id/,
  );
});
