import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanWikiValue,
  computeStandings,
  derivePlacements,
  extractMatches,
  inferStatus,
  parseBracket,
  parseExternalLink,
  parseInfoboxLeague,
  parseMap,
  parseMatch,
  parseMatchDate,
  parseParams,
  parseParticipants,
  parsePersonNames,
  parsePrizePool,
  parseSquad,
  parseSwissStandingsMeta,
  parseTeamInfo,
  parseTeamOpponent,
  prizeForPlace,
  splitTopLevel,
  validateEvents,
  validateSchedule,
  validateTeams,
} from '../scripts/parse.mjs';
import { parseDateRange, parsePortal } from '../scripts/discover.mjs';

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

test('parseMatchDate 处理半小时时区与跨日换算', () => {
  // IST(+5:30)：12:00 → 06:30Z
  assert.equal(
    parseMatchDate('November 28, 2026 - 12:00 {{Abbr/IST}}').startUtc,
    Date.parse('2026-11-28T06:30:00Z'),
  );
  // SGT(+8)：00:30 → 前一天 16:30Z
  assert.equal(
    parseMatchDate('November 28, 2026 - 00:30 {{Abbr/SGT}}').startUtc,
    Date.parse('2026-11-27T16:30:00Z'),
  );
  // EST(-5)：23:30 → 次日 04:30Z
  assert.equal(
    parseMatchDate('November 28, 2026 - 23:30 {{Abbr/EST}}').startUtc,
    Date.parse('2026-11-29T04:30:00Z'),
  );
});

test('parseMatchDate 歧义时区按推定偏移换算并标记不确定', () => {
  const cet = parseMatchDate('November 28, 2026 - 12:00 {{Abbr/CET}}');
  assert.equal(cet.startUtc, Date.parse('2026-11-28T11:00:00Z'));
  assert.equal(cet.offsetHours, 1);
  assert.equal(cet.certain, false);
  const cst = parseMatchDate('November 28, 2026 - 12:00 {{Abbr/CST}}');
  assert.equal(cst.startUtc, Date.parse('2026-11-28T04:00:00Z'));
  assert.equal(cst.certain, false);
});

test('parseMatchDate 兼容小写月份与未补零的时间', () => {
  const d = parseMatchDate('december 1, 2026 - 9:05 {{Abbr/CEST}}');
  assert.equal(d.startUtc, Date.parse('2026-12-01T07:05:00Z'));
  assert.equal(d.certain, true);
});

test('parseTeamOpponent 取短代码', () => {
  assert.equal(parseTeamOpponent('{{TeamOpponent|fut}}').code, 'fut');
  assert.equal(parseTeamOpponent('{{TeamOpponent|tbd}}').code, 'tbd');
  // 空位置参数是上游的“待定”写法，不能留下空 code 让校验失败。
  assert.equal(parseTeamOpponent('{{TeamOpponent|}}').code, 'tbd');
});

test('解析器忽略 HTML 注释里的模板与参数', () => {
  const commented = '<!-- {{Matchlist|{{Match|opponent1={{TeamOpponent|ghost}}|opponent2={{TeamOpponent|ghost2}}|date=December 2, 2026 - 21:00 {{Abbr/SGT}}|finished=true}}}} -->';
  assert.equal(extractMatches(commented).length, 0);
  const bracket = '<!-- {{Bracket|Bracket/2|R1M1={{Match|opponent1={{TeamOpponent|a}}|opponent2={{TeamOpponent|b}}|finished=true|winner=1}}}} -->';
  assert.equal(parseBracket(bracket), null);
  assert.deepEqual(parseParticipants('<!-- {{TeamParticipants|{{Opponent|Ghost Team}}}} -->'), []);
  assert.equal(parsePrizePool('<!-- {{TeamPrizePool|{{Slot|usdprize=999}}}} -->'), null);

  // 参数值里的行内注释不能破坏 finished/winner 的等值判断。
  const match = parseMatch(`Match
|opponent1={{TeamOpponent|a}}|opponent2={{TeamOpponent|b}}
|finished=true <!-- done -->|winner=1
|map1={{Map|map=Mirage|finished=true|t1t=13|t1ct=0|t2t=5|t2ct=0}}`);
  assert.equal(match.finished, true);
  assert.equal(match.winner, 0);
});

test('parseMap 保留全部加时明细', () => {
  const map = parseMap('{{Map|map=Ancient|finished=true|t1t=13|t1ct=0|t2t=11|t2ct=0'
    + '|o1t1t=3|o1t1ct=0|o1t2t=2|o1t2ct=0|o2t1t=3|o2t1ct=0|o2t2t=2|o2t2ct=0'
    + '|o3t1t=3|o3t1ct=0|o3t2t=2|o3t2ct=0|o4t1t=3|o4t1ct=0|o4t2t=2|o4t2ct=0'
    + '|o5t1t=3|o5t1ct=0|o5t2t=2|o5t2ct=0}}');
  assert.equal(map.overtime.length, 5);
  assert.equal(map.score1, 13 + 15);
  assert.equal(map.score2, 11 + 10);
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
  // 只有图名的槽位（veto 完成、尚未开打）同样不算已打地图。
  const named = parseMap('{{Map|map=Inferno|finished=|t1t=|t1ct=|t2t=|t2ct=}}');
  assert.equal(named.name, 'Inferno');
  assert.equal(named.hasAny, false);
  // Liquipedia 对未开打槽位常写 0 值，不能当成已打地图。
  const zeros = parseMap('{{Map|map=Inferno|finished=|t1t=0|t1ct=0|t2t=0|t2ct=0}}');
  assert.equal(zeros.hasAny, false);
  // 但上游标了 finished 的 0:0 仍保留（弃权/判负等）。
  const finished = parseMap('{{Map|map=Inferno|finished=true|t1t=0|t1ct=0|t2t=0|t2ct=0}}');
  assert.equal(finished.hasAny, true);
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

test('parseMatch 未打到决胜分不推断胜者（进行中的系列赛）', () => {
  // 上游 Matchlist 常态：BO3 只打完第 1 张图，其余槽位只有图名、无比分。
  const live = parseMatch(`Match
|opponent1={{TeamOpponent|navi}}|opponent2={{TeamOpponent|faze}}
|date=December 2, 2026 - 21:00 {{Abbr/SGT}}|finished=
|map1={{Map|map=Ancient|finished=true|t1t=7|t1ct=6|t2t=6|t2ct=5}}
|map2={{Map|map=Inferno|finished=|t1t=|t1ct=|t2t=|t2ct=}}
|map3={{Map|map=Cache|finished=|t1t=|t1ct=|t2t=|t2ct=}}`);
  assert.equal(live.score1, 1);
  assert.equal(live.score2, 0);
  assert.equal(live.finished, false);
  // 1-0 不是决胜分，不能判出赢家，否则下游会提前推出负者名次与奖金。
  assert.equal(live.winner, null);

  // 1-1 同样未决。
  const tied = parseMatch(`Match
|opponent1={{TeamOpponent|navi}}|opponent2={{TeamOpponent|faze}}
|map1={{Map|map=Ancient|finished=true|t1t=13|t1ct=0|t2t=5|t2ct=0}}
|map2={{Map|map=Inferno|finished=true|t1t=5|t1ct=0|t2t=13|t2ct=0}}
|map3={{Map|map=Cache|finished=|t1t=|t1ct=|t2t=|t2ct=}}`);
  assert.equal(tied.score1, 1);
  assert.equal(tied.score2, 1);
  assert.equal(tied.winner, null);

  // 打到 2-0 才算决出，正常判胜者。
  const won = parseMatch(`Match
|opponent1={{TeamOpponent|navi}}|opponent2={{TeamOpponent|faze}}
|map1={{Map|map=Ancient|finished=true|t1t=13|t1ct=0|t2t=5|t2ct=0}}
|map2={{Map|map=Inferno|finished=true|t1t=13|t1ct=0|t2t=7|t2ct=0}}
|map3={{Map|map=Cache|finished=|t1t=|t1ct=|t2t=|t2ct=}}`);
  assert.equal(won.winner, 0);
});

test('parseMatch 未决时忽略上游显式 winner，winner= 空值继续按比分推导', () => {
  // 上游会给进行中的比赛写 winner，1-0 时不能采信。
  const live = parseMatch(`Match
|opponent1={{TeamOpponent|navi}}|opponent2={{TeamOpponent|faze}}
|winner=1|finished=
|map1={{Map|map=Ancient|finished=true|t1t=13|t1ct=0|t2t=5|t2ct=0}}
|map2={{Map|map=Inferno|finished=|t1t=|t1ct=|t2t=|t2ct=}}
|map3={{Map|map=Cache|finished=|t1t=|t1ct=|t2t=|t2ct=}}`);
  assert.equal(live.score1, 1);
  assert.equal(live.winner, null);

  // winner= 为空串时仍应按已达决胜分的比分推出胜者。
  const done = parseMatch(`Match
|opponent1={{TeamOpponent|navi}}|opponent2={{TeamOpponent|faze}}
|winner=|finished=
|map1={{Map|map=Ancient|finished=true|t1t=13|t1ct=0|t2t=5|t2ct=0}}
|map2={{Map|map=Inferno|finished=true|t1t=13|t1ct=0|t2t=7|t2ct=0}}`);
  assert.equal(done.score1, 2);
  assert.equal(done.winner, 0);
});

test('parseMatch 只输出已开打的地图，未开打槽位仅用于判断 BO', () => {
  const live = parseMatch(`Match
|opponent1={{TeamOpponent|navi}}|opponent2={{TeamOpponent|faze}}
|map1={{Map|map=Ancient|finished=true|t1t=13|t1ct=0|t2t=11|t2ct=0}}
|map2={{Map|map=Inferno|finished=|t1t=|t1ct=|t2t=|t2ct=}}
|map3={{Map|map=Cache|finished=|t1t=|t1ct=|t2t=|t2ct=}}`);
  // 未开打的 0-0 地图不能进入 maps，否则前端会把它们显示成已打地图。
  assert.deepEqual(live.maps.map((map) => map.name), ['Ancient']);
  // 但槽位数量仍决定 BO（3 个槽位 = BO3）。
  assert.equal(live.bestOf, 3);
  assert.equal(live.mapSlots, 3);
});

test('parseMatch 进行中的地图不计入系列赛胜场', () => {
  // BO1 只打到 10-5，不能判 1-0 / 已结束。
  const bo1 = parseMatch(`Match
|opponent1={{TeamOpponent|a}}|opponent2={{TeamOpponent|b}}
|map1={{Map|map=Ancient|finished=|t1t=10|t1ct=0|t2t=5|t2ct=0}}`);
  assert.deepEqual([bo1.score1, bo1.score2], [0, 0]);
  assert.equal(bo1.winner, null);
  assert.equal(inferStatus(bo1, Date.now()), 'unknown');

  // BO3 已完成一张、第二张进行中（11-4），系列赛仍是 1-0。
  const bo3 = parseMatch(`Match
|opponent1={{TeamOpponent|a}}|opponent2={{TeamOpponent|b}}
|map1={{Map|map=Ancient|finished=true|t1t=13|t1ct=0|t2t=5|t2ct=0}}
|map2={{Map|map=Inferno|finished=|t1t=11|t1ct=0|t2t=4|t2ct=0}}
|map3={{Map|map=Cache|finished=|t1t=|t1ct=|t2t=|t2ct=}}`);
  assert.deepEqual([bo3.score1, bo3.score2], [1, 0]);
  assert.equal(bo3.winner, null);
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

test('inferStatus 区分已结束、即将开始与未知', () => {
  const base = { finished: false, date: { startUtc: Date.parse('2026-11-29T08:00:00Z') } };
  assert.equal(inferStatus({ finished: true, date: { startUtc: 0 } }, Date.now()), 'finished');
  assert.equal(inferStatus(base, Date.parse('2026-11-29T09:00:00Z')), 'unknown');
  assert.equal(inferStatus(base, Date.parse('2026-11-29T07:00:00Z')), 'upcoming');
  assert.equal(inferStatus(base, Date.parse('2026-11-29T20:00:00Z')), 'unknown');
  assert.equal(inferStatus({ finished: false, date: { startUtc: null } }, Date.now()), 'unknown');
});

test('inferStatus 在系列赛打到决胜比分时判为已结束（上游 finished 滞后）', () => {
  const start = Date.parse('2026-12-01T06:00:00Z');
  const after = Date.parse('2026-12-01T08:20:00Z');
  const bo3 = { finished: false, bestOf: 3, winner: 0, date: { startUtc: start } };
  assert.equal(inferStatus({ ...bo3, score1: 2, score2: 0 }, after), 'finished');
  assert.equal(inferStatus({ ...bo3, score1: 2, score2: 1 }, after), 'finished');
  // 未到决胜分（BO3 1-0）仍按时间判断，不能提前判结束。
  assert.equal(inferStatus({ ...bo3, score1: 1, score2: 0 }, after), 'unknown');
  // 没有 bestOf / winner 时不推断。
  assert.equal(inferStatus({ finished: false, winner: null, date: { startUtc: start } }, after), 'unknown');
});

test('validateSchedule 拒绝空数据与重复 id', () => {
  assert.throws(() => validateSchedule({ matches: [], tournaments: [] }), /matches 为空/);
  const team = (code) => ({ code, name: code });
  assert.throws(
    () => validateSchedule({
      tournaments: [{ id: 't', name: 'T' }],
      matches: [
        { id: 'a', team1: team('x'), team2: team('y'), tournamentId: 't', bestOf: 3, score1: 1, score2: 1, winner: null },
        { id: 'a', team1: team('x'), team2: team('y'), tournamentId: 't', bestOf: 3, score1: 1, score2: 1, winner: null },
      ],
    }),
    /重复 id/,
  );
});

test('validateSchedule 校验赛事摘要、队伍形态与 tournamentId', () => {
  const team = (code) => ({ code, name: code });
  assert.throws(
    () => validateSchedule({
      tournaments: [{ id: 't', name: 'T' }, { id: 't', name: 'T2' }],
      matches: [{ id: 'a', team1: team('x'), team2: team('y'), tournamentId: 't' }],
    }),
    /重复赛事 id/,
  );
  assert.throws(
    () => validateSchedule({
      tournaments: [{ id: 't' }],
      matches: [{ id: 'a', team1: team('x'), team2: team('y'), tournamentId: 't' }],
    }),
    /缺少 name/,
  );
  // 生产数据里队伍是对象；空对象不能再靠 truthy 混过去。
  assert.throws(
    () => validateSchedule({
      tournaments: [{ id: 't', name: 'T' }],
      matches: [{ id: 'a', team1: {}, team2: team('y'), tournamentId: 't' }],
    }),
    /缺少队伍/,
  );
  assert.throws(
    () => validateSchedule({
      tournaments: [{ id: 't', name: 'T' }],
      matches: [{ id: 'a', team1: team('x'), team2: team('y'), tournamentId: 'other' }],
    }),
    /tournamentId 未登记/,
  );
  assert.equal(validateSchedule({
    tournaments: [{ id: 't', name: 'T' }],
    matches: [{ id: 'a', team1: team('tbd'), team2: team('tba'), tournamentId: 't' }],
  }), true);
});

test('cleanWikiValue 去外链与引用并压缩空白', () => {
  assert.equal(
    cleanWikiValue('[https://example.com/a Singapore Indoor Stadium]<ref name="x"/>'),
    'Singapore Indoor Stadium',
  );
  assert.equal(cleanWikiValue('[[MOUZ|MOUZ Esports]]'), 'MOUZ Esports');
  assert.equal(cleanWikiValue('{{Flag|de}} Germany'), 'Germany');
});

test('parseInfoboxLeague 提取奖金、日期与地图池', () => {
  const wikitext = `{{Infobox league
|name=PGL Major Singapore 2026
|organizer=PGL
|type=Offline
|prizepoolusd=1,250,000
|liquipediatier=S-Tier
|publishertier=Major
|country=Singapore
|city=Kallang
|venue=[https://example.com Singapore Indoor Stadium]
|sdate=2026-11-24
|edate=2026-12-13
|map1=Ancient|map2=Dust II|map3=Mirage
|team_number=32
}}`;
  const meta = parseInfoboxLeague(wikitext);
  assert.equal(meta.name, 'PGL Major Singapore 2026');
  assert.equal(meta.prizePoolUsd, 1250000);
  assert.equal(meta.tier, 'S-Tier');
  assert.equal(meta.publisherTier, 'Major');
  assert.equal(meta.venue, 'Singapore Indoor Stadium');
  assert.equal(meta.startDate, '2026-11-24');
  assert.equal(meta.endDate, '2026-12-13');
  assert.equal(meta.teamNumber, 32);
  assert.deepEqual(meta.mapPool, ['Ancient', 'Dust II', 'Mirage']);
});

test('parseParticipants 解析队伍、选手角色、替补与资格', () => {
  const wikitext = `{{TeamParticipants
|{{Opponent|MOUZ
|players={{Persons
|{{Person|torzsi}}
|{{Person|role=coach|sycrone}}
|{{Person|Nikodeon|status=sub|played=false}}
}}
|qualification={{VRS|eu|20261102}}
}}
|{{Opponent|Team Spirit
|players={{Persons
|{{Person|donk}}
|{{Person|S0tF1k|status=sub|played=false}}
}}
|qualification={{VRS|eu}}
}}
}}`;
  const teams = parseParticipants(wikitext);
  assert.equal(teams.length, 2);
  assert.equal(teams[0].name, 'MOUZ');
  assert.equal(teams[0].players.length, 3);
  assert.equal(teams[0].players[1].role, 'coach');
  assert.equal(teams[0].players[2].status, 'sub');
  assert.equal(teams[0].players[2].played, false);
  assert.equal(teams[0].qualification, 'eu');
  assert.equal(teams[0].qualificationDate, '20261102');
});

test('parsePrizePool 按累计人数推导名次并校验总额', () => {
  const wikitext = `{{TeamPrizePool|prizesummary=true
|{{Slot|usdprize=500,000}}
|{{Slot|usdprize=170,000}}
|{{Slot|usdprize=100,000}}
|{{Slot|usdprize=60,000}}
|{{Slot|usdprize=45,000|count=4}}
|{{Slot|usdprize=20,000|count=3}}
|{{Slot|usdprize=20,000|count=3}}
|{{Slot|usdprize=20,000|count=2}}
|{{Slot|usdprize=10,000|count=3}}
|{{Slot|usdprize=10,000|count=3}}
|{{Slot|usdprize=10,000|count=2}}
}}`;
  const prize = parsePrizePool(wikitext);
  assert.equal(prize.slots.length, 11);
  assert.equal(prize.slots[0].place, '1');
  assert.equal(prize.slots[4].place, '5-8');
  assert.equal(prize.slots[10].place, '23-24');
  assert.equal(prize.total, 1250000);
});

test('parseMap 保留半场与首发方信息', () => {
  const map = parseMap('{{Map|map=Mirage|finished=true|t1firstside=ct|t1t=5|t1ct=8|t2t=4|t2ct=7|o1t1t=1|o1t1ct=3|o1t2t=0|o1t2ct=2}}');
  assert.equal(map.firstSide, 'ct');
  assert.deepEqual(map.half, { t1t: 5, t1ct: 8, t2t: 4, t2ct: 7 });
  assert.equal(map.overtime.length, 1);
  assert.equal(map.overtime[0].t1t, 1);
});

test('parseSwissStandingsMeta 读取 swiss3 的晋级胜场', () => {
  const meta = parseSwissStandingsMeta('{{SwissStandings|format=swiss3|placements=1-2;3-5}}');
  assert.equal(meta.format, 'swiss3');
  assert.equal(meta.winsNeeded, 3);
});

test('parseBracket 解析轮次名称与季军赛', () => {
  const wikitext = `{{Bracket|Bracket/8|id=x
|R1M1={{Match|opponent1={{TeamOpponent|a}}|opponent2={{TeamOpponent|b}}|finished=true|winner=1
|map1={{Map|map=Mirage|finished=true|t1t=13|t1ct=0|t2t=5|t2ct=0}}|hltv=1}}
|R1M2={{Match|opponent1={{TeamOpponent|c}}|opponent2={{TeamOpponent|d}}|finished=}}
|R2M1={{Match|opponent1={{TeamOpponent|a}}|opponent2={{TeamOpponent|}}}} 
|R2M2={{Match|opponent1={{TeamOpponent|c}}|opponent2={{TeamOpponent|d}}}}
|R3M1={{Match|opponent1={{TeamOpponent|}}|opponent2={{TeamOpponent|}}}}
|RxMTP={{Match|opponent1={{TeamOpponent|}}|opponent2={{TeamOpponent|}}}}
}}`;
  const bracket = parseBracket(wikitext);
  assert.equal(bracket.totalRounds, 3);
  assert.deepEqual(bracket.rounds.map((round) => round.name), [
    '四分之一决赛', '半决赛', '决赛', '季军赛',
  ]);
  assert.equal(bracket.rounds[0].matches.length, 2);
  assert.equal(bracket.rounds[0].matches[0].winner, 0);
});

test('parseBracket 按声明的 Bracket 规模还原轮数', () => {
  const bracket = parseBracket(`{{Bracket|Bracket/8|id=x
|R1M1={{Match|opponent1={{TeamOpponent|a}}|opponent2={{TeamOpponent|b}}|finished=true|winner=1|map1={{Map|map=Mirage|finished=true|t1t=13|t1ct=0|t2t=5|t2ct=0}}}}
|R2M1={{Match|opponent1={{TeamOpponent|a}}|opponent2={{TeamOpponent|c}}|finished=true|winner=1|map1={{Map|map=Mirage|finished=true|t1t=13|t1ct=0|t2t=5|t2ct=0}}}}
|R3M1=
}}`);
  // R3 为空槽位，仍应从 Bracket/8 还原 3 轮，R2 才是半决赛。
  assert.equal(bracket.totalRounds, 3);
  assert.deepEqual(bracket.rounds.map((round) => round.name), ['四分之一决赛', '半决赛']);
});

test('parseBracket 不被超出声明规模的空 R 键抬高轮数', () => {
  const mk = (round, winner, a, b) => `|R${round}={{Match|opponent1={{TeamOpponent|${a}}}|opponent2={{TeamOpponent|${b}}}|finished=true|winner=${winner}|map1={{Map|map=Mirage|finished=true|t1t=13|t1ct=0|t2t=5|t2ct=0}}}}`;
  const bracket = parseBracket(`{{Bracket|Bracket/8|id=x${mk('1M1', 1, 'a', 'b')}${mk('1M2', 1, 'c', 'd')}${mk('2M1', 1, 'a', 'c')}${mk('3M1', 1, 'a', 'd')}|R4M1=
}}`);
  // Bracket/8 只有 3 轮；空 R4 不能把决赛挤成半决赛。
  assert.equal(bracket.totalRounds, 3);
  assert.equal(bracket.rounds.at(-1).name, '决赛');
  const placements = derivePlacements({
    prizes: { slots: [{ place: '1', usd: 10000 }, { place: '2', usd: 5000 }] },
    participants: [
      { code: 'a', name: 'A' }, { code: 'b', name: 'B' },
      { code: 'c', name: 'C' }, { code: 'd', name: 'D' },
    ],
    stages: [{ name: 'Playoffs', bracket }],
  });
  assert.equal(placements.find((row) => row.code === 'a').placeLabel, '1');
  assert.equal(placements.find((row) => row.code === 'd').placeLabel, '2');
});

test('computeStandings 统计胜负并按 Buchholz 排序', () => {
  const match = (team1, team2, winner) => ({
    team1,
    team2,
    winner,
    finished: true,
    maps: [{ hasAny: true, score1: winner === 0 ? 13 : 5, score2: winner === 0 ? 5 : 13 }],
  });
  const rows = computeStandings([
    match('a', 'b', 0),
    match('c', 'd', 0),
    match('a', 'c', 0),
    match('b', 'd', 1),
  ], { winsNeeded: 2 });
  assert.equal(rows[0].code, 'a');
  assert.equal(rows[0].wins, 2);
  assert.equal(rows[0].status, '晋级');
  assert.equal(rows.find((row) => row.code === 'd').wins, 1);
  assert.equal(rows.find((row) => row.code === 'b').status, '淘汰');
});

test('computeStandings 计入比分已达决胜分但上游未标 finished 的比赛', () => {
  const rows = computeStandings([{
    team1: 'a',
    team2: 'b',
    winner: 0,
    finished: false,
    bestOf: 3,
    score1: 2,
    score2: 0,
    maps: [
      { hasAny: true, finished: true, score1: 13, score2: 5 },
      { hasAny: true, finished: true, score1: 13, score2: 9 },
    ],
  }], { winsNeeded: 1 });
  assert.equal(rows.length, 2);
  assert.equal(rows.find((row) => row.code === 'a').wins, 1);
  assert.equal(rows.find((row) => row.code === 'a').status, '晋级');
  assert.equal(rows.find((row) => row.code === 'b').losses, 1);
});

test('computeStandings 地图净胜只统计已决地图', () => {
  const rows = computeStandings([{
    team1: 'a',
    team2: 'b',
    winner: 0,
    finished: true,
    bestOf: 3,
    score1: 2,
    score2: 0,
    maps: [
      { hasAny: true, finished: true, score1: 13, score2: 5 },
      { hasAny: true, finished: false, score1: 7, score2: 1 },
      { hasAny: true, finished: true, score1: 13, score2: 9 },
    ],
  }], { winsNeeded: 2 });
  const a = rows.find((row) => row.code === 'a');
  assert.equal(a.mapWins, 2);
  assert.equal(a.mapLosses, 0);
  assert.equal(a.mapDiff, 2);
});

test('computeStandings 按别名把同一队伍多个 code 合并', () => {
  const match = (team1, team2, winner) => ({
    team1,
    team2,
    winner,
    finished: true,
    maps: [{ hasAny: true, score1: winner === 0 ? 13 : 5, score2: winner === 0 ? 5 : 13 }],
  });
  const alias = new Map([['betboom', 'bb team']]);
  const rows = computeStandings([
    match('betboom', 'x', 0),
    match('bb team', 'y', 0),
  ], { winsNeeded: 2, alias });
  // 两个 code 同名同队，必须合成一行，而不是 3 行里出现两个 BetBoom。
  assert.deepEqual(rows.map((row) => row.code).sort(), ['bb team', 'x', 'y']);
  assert.equal(rows.find((row) => row.code === 'bb team').wins, 2);
});

test('parseTeamInfo 与 parseSquad 读取地区、教练与阵容', () => {
  const wikitext = `{{Infobox team
|name=MOUZ
|location=Germany
|location2=Europe
|region=Europe
|image=MOUZ full allmode.png
|created={{Org}}: 2002-03-24
|coaches={{Flag|dk}} [[sycrone]]<br>{{Flag|pl}} [[kuben]]
|twitter=mousesports
|website=[https://mouz.com MOUZ]
}}
{{Squad|status=active
|{{Person|flag=hu|id=torzsi|name=Ádám Torzsás|joindate=2022-01-03 <ref name="a"/>}}
|{{Person|flag=dk|id=sycrone|role=Coach|name=Dennis Nielsen}}
}}`;
  const info = parseTeamInfo(wikitext);
  assert.equal(info.location, 'Germany');
  assert.equal(info.region, 'Europe');
  assert.equal(info.image, 'MOUZ full allmode.png');
  assert.equal(info.created, '2002-03-24');
  assert.deepEqual(info.coaches, ['sycrone', 'kuben']);
  assert.equal(info.twitter, 'https://x.com/mousesports');
  assert.deepEqual(info.website, { url: 'https://mouz.com', label: 'MOUZ' });
  assert.equal(info.squad.length, 1);
  assert.equal(info.squad[0].fullName, 'Ádám Torzsás');
  // 教练已由 Infobox 单独提供，阵容只保留选手。
  assert.deepEqual(parseSquad(wikitext).map((player) => player.id), ['torzsi']);
});

test('parsePersonNames 与 parseExternalLink 处理多值与裸链接', () => {
  assert.deepEqual(parsePersonNames('{{Flag|dk}} [[sycrone]]<br>{{Flag|pl}} [[kuben]]'), ['sycrone', 'kuben']);
  assert.deepEqual(parseExternalLink('https://example.com/about'), {
    url: 'https://example.com/about',
    label: 'https://example.com/about',
  });
  assert.equal(parseExternalLink('MOUZ'), null);
});

test('validateEvents 允许空赛事表但拒绝错误结构', () => {
  assert.equal(validateEvents({ tournaments: {} }), true);
  assert.throws(() => validateEvents({ tournaments: [] }), /不是对象/);
});

test('validateEvents 逐赛事校验 meta/id/participants/阶段', () => {
  assert.throws(() => validateEvents({ tournaments: { x: { participants: [] } } }), /缺少 meta/);
  assert.throws(
    () => validateEvents({ tournaments: { x: { meta: {}, participants: 'no' } } }),
    /缺少 participants/,
  );
  assert.throws(
    () => validateEvents({ tournaments: { x: { id: 'y', meta: {}, participants: [] } } }),
    /id 字段与键不一致/,
  );
  assert.throws(
    () => validateEvents({ tournaments: { x: { meta: {}, participants: [{}] } } }),
    /缺少 name 的参赛队/,
  );
  assert.throws(
    () => validateEvents({ tournaments: { x: { meta: {}, participants: [], stages: [{ name: '' }] } } }),
    /无名阶段/,
  );
});

test('validateTeams 校验每支队伍的字段', () => {
  assert.throws(() => validateTeams(null), /不是对象/);
  assert.throws(() => validateTeams({ teams: { a: {} } }), /缺少 name/);
  assert.throws(() => validateTeams({ teams: { a: { name: 'A' } } }), /squad 不是数组/);
  assert.equal(validateTeams({ teams: { a: { name: 'A', squad: [] } } }), true);
});

test('parseMap 保留 HLTV 单图 stats 编号，parseMatch 保留备注', () => {
  const inner = `Match
|opponent1={{TeamOpponent|g2}}|opponent2={{TeamOpponent|nip}}
|date=November 28, 2026 - 17:25 {{Abbr/SGT}}|finished=true
|comment='''[[JiJieHao]]''' forfeit the match.
|map1={{Map|map=Mirage|finished=true|t1t=13|t1ct=0|t2t=5|t2ct=0|stats=244965}}`;
  const match = parseMatch(inner);
  assert.equal(match.maps[0].stats, '244965');
  assert.equal(match.comment, 'JiJieHao forfeit the match.');
});

test('prizeForPlace 按名次区间匹配奖金', () => {
  const prizes = parsePrizePool(`{{TeamPrizePool
|{{Slot|usdprize=500,000}}
|{{Slot|usdprize=170,000}}
|{{Slot|usdprize=100,000}}
|{{Slot|usdprize=60,000}}
|{{Slot|usdprize=45,000|count=4}}
}}`);
  assert.equal(prizeForPlace(prizes, 1), 500000);
  assert.equal(prizeForPlace(prizes, 6), 45000);
  assert.equal(prizeForPlace(prizes, 99), null);
});

test('parsePrizePool 不把非美元 prize 当美元', () => {
  const prizes = parsePrizePool('{{TeamPrizePool|{{Slot|prize=€100,000|count=1}}}}');
  assert.equal(prizes.slots[0].usd, null);
  assert.equal(prizes.total, 0);
  assert.equal(prizes.currency, 'USD');
});

test('derivePlacements 由淘汰赛推导名次与奖金，未知显示待定', () => {
  const bracket = parseBracket(`{{Bracket|Bracket/4|id=x
|R1M1={{Match|opponent1={{TeamOpponent|a}}|opponent2={{TeamOpponent|b}}|finished=true|winner=1|map1={{Map|map=Mirage|finished=true|t1t=13|t1ct=0|t2t=5|t2ct=0}}}}
|R1M2={{Match|opponent1={{TeamOpponent|c}}|opponent2={{TeamOpponent|d}}|finished=true|winner=2|map1={{Map|map=Mirage|finished=true|t1t=5|t1ct=0|t2t=13|t2ct=0}}}}
|R2M1={{Match|opponent1={{TeamOpponent|a}}|opponent2={{TeamOpponent|d}}|finished=true|winner=1|map1={{Map|map=Mirage|finished=true|t1t=13|t1ct=0|t2t=9|t2ct=0}}}}
|RxMTP={{Match|opponent1={{TeamOpponent|b}}|opponent2={{TeamOpponent|c}}|finished=true|winner=1|map1={{Map|map=Mirage|finished=true|t1t=13|t1ct=0|t2t=9|t2ct=0}}}}
}}`);
  const placements = derivePlacements({
    prizes: { slots: [{ place: '1', usd: 500000 }, { place: '2', usd: 170000 }, { place: '3', usd: 100000 }, { place: '4', usd: 60000 }] },
    participants: [
      { code: 'a', name: 'A' }, { code: 'b', name: 'B' },
      { code: 'c', name: 'C' }, { code: 'd', name: 'D' }, { code: 'e', name: 'E' },
    ],
    stages: [{ name: 'Playoffs', bracket }],
  });
  assert.deepEqual(placements.map((row) => [row.code, row.placeLabel, row.prizeUsd]), [
    ['a', '1', 500000],
    ['d', '2', 170000],
    ['b', '3', 100000],
    ['c', '4', 60000],
    ['e', '待定', null],
  ]);
});

test('derivePlacements 不采用进行中比赛的显式 winner', () => {
  // 上游会给进行中的淘汰赛写入 winner：BO3 只打完 1 张图、比分 1-0，
  // 仍不能据此推出负者名次与奖金。
  const bracket = parseBracket(`{{Bracket|Bracket/4|id=x
|R1M1={{Match|opponent1={{TeamOpponent|a}}|opponent2={{TeamOpponent|b}}|finished=true|winner=1|map1={{Map|map=Mirage|finished=true|t1t=13|t1ct=0|t2t=5|t2ct=0}}}}
|R1M2={{Match|opponent1={{TeamOpponent|c}}|opponent2={{TeamOpponent|d}}|finished=|winner=2
|map1={{Map|map=Mirage|finished=true|t1t=5|t1ct=0|t2t=13|t2ct=0}}
|map2={{Map|map=Inferno|finished=|t1t=|t1ct=|t2t=|t2ct=}}
|map3={{Map|map=Cache|finished=|t1t=|t1ct=|t2t=|t2ct=}}}}
|R2M1={{Match|opponent1={{TeamOpponent|a}}|opponent2={{TeamOpponent|}}}} 
}}`);
  const placements = derivePlacements({
    prizes: { slots: [{ place: '1', usd: 500000 }, { place: '2', usd: 170000 }, { place: '3-4', usd: 100000 }] },
    participants: [
      { code: 'a', name: 'A' }, { code: 'b', name: 'B' },
      { code: 'c', name: 'C' }, { code: 'd', name: 'D' },
    ],
    stages: [{ name: 'Playoffs', bracket }],
  });
  const byCode = Object.fromEntries(placements.map((row) => [row.code, row]));
  // b 所在的半决赛已结束，可以确认 3-4。
  assert.equal(byCode.b.placeLabel, '3-4');
  // c 是进行中半决赛的负者（1-0），即便上游给了 winner 也不能确认名次。
  assert.equal(byCode.c.placeLabel, '待定');
  assert.equal(byCode.c.prizeUsd, null);
  assert.equal(byCode.d.placeLabel, '待定');
  assert.equal(byCode.d.prizeUsd, null);
  // 决赛未打完，a 也不能提前定为冠军。
  assert.equal(byCode.a.placeLabel, '待定');
});

test('derivePlacements 不把 finished 但无 winner 的比赛判给 team2', () => {
  // 弃权/判负等场次上游会写 finished=true 但没有 winner，不能默认 team2 赢。
  const bracket = parseBracket(`{{Bracket|Bracket/2|id=x
|R1M1={{Match|opponent1={{TeamOpponent|a}}|opponent2={{TeamOpponent|b}}|finished=true|winner=|map1={{Map|map=Mirage|finished=|t1t=|t1ct=|t2t=|t2ct=}}}}
}}`);
  const placements = derivePlacements({
    prizes: { slots: [{ place: '1', usd: 500000 }, { place: '2', usd: 170000 }] },
    participants: [{ code: 'a', name: 'A' }, { code: 'b', name: 'B' }],
    stages: [{ name: 'Playoffs', bracket }],
  });
  assert.deepEqual(placements.map((row) => [row.code, row.placeLabel, row.prizeUsd]), [
    ['a', '待定', null],
    ['b', '待定', null],
  ]);
});

test('derivePlacements 不为无地图且未 finished 的进行中比赛分配名次', () => {
  const bracket = parseBracket(`{{Bracket|Bracket/2|id=x
|R1M1={{Match|opponent1={{TeamOpponent|a|score=1}}|opponent2={{TeamOpponent|b|score=0}}|finished=}}
}}`);
  // 没有地图槽位时，1-0 不能推出 winner。
  assert.equal(bracket.rounds[0].matches[0].winner, null);
  const placements = derivePlacements({
    prizes: { slots: [{ place: '1', usd: 10000 }, { place: '2', usd: 5000 }] },
    participants: [{ code: 'a', name: 'A' }, { code: 'b', name: 'B' }],
    stages: [{ name: 'Playoffs', bracket }],
  });
  assert.deepEqual(placements.map((row) => [row.code, row.placeLabel, row.prizeUsd]), [
    ['a', '待定', null],
    ['b', '待定', null],
  ]);
});

test('derivePlacements 只采用主淘汰阶段，早期阶段冠军不并列第 1', () => {
  const stage1 = parseBracket(`{{Bracket|Bracket/2|id=s1
|R1M1={{Match|opponent1={{TeamOpponent|a}}|opponent2={{TeamOpponent|b}}|finished=true|winner=1|map1={{Map|map=Mirage|finished=true|t1t=13|t1ct=0|t2t=5|t2ct=0}}}}
}}`);
  const playoffs = parseBracket(`{{Bracket|Bracket/2|id=s2
|R1M1={{Match|opponent1={{TeamOpponent|a}}|opponent2={{TeamOpponent|c}}|finished=true|winner=2|map1={{Map|map=Mirage|finished=true|t1t=5|t1ct=0|t2t=13|t2ct=0}}}}
}}`);
  const placements = derivePlacements({
    prizes: { slots: [{ place: '1', usd: 10000 }, { place: '2', usd: 5000 }] },
    participants: [{ code: 'a', name: 'A' }, { code: 'b', name: 'B' }, { code: 'c', name: 'C' }],
    stages: [{ name: 'Stage 1', bracket: stage1 }, { name: 'Playoffs', bracket: playoffs }],
  });
  const byCode = Object.fromEntries(placements.map((row) => [row.code, row]));
  assert.equal(byCode.c.placeLabel, '1');
  assert.equal(byCode.a.placeLabel, '2');
  assert.equal(byCode.b.placeLabel, '待定');
});

test('parseDateRange 解析跨月与跨年日期', () => {
  const range = parseDateRange('Nov 24 – Dec 13, 2026');
  assert.equal(range.start, Date.parse('2026-11-24T00:00:00Z'));
  assert.equal(range.end, Date.parse('2026-12-13T00:00:00Z'));
  const short = parseDateRange('Dec 01–13, 2026');
  assert.equal(short.start, Date.parse('2026-12-01T00:00:00Z'));
  assert.equal(short.end, Date.parse('2026-12-13T00:00:00Z'));
  // 首尾都写年份时不能把结束日退化成开始日。
  const crossYear = parseDateRange('Dec 28, 2025 – Jan 5, 2026');
  assert.equal(crossYear.start, Date.parse('2025-12-28T00:00:00Z'));
  assert.equal(crossYear.end, Date.parse('2026-01-05T00:00:00Z'));
  assert.equal(parseDateRange('TBD'), null);
});

test('parsePortal 从渲染表格提取赛事行', () => {
  const html = `<tr class="table2&#95;&#95;row--body">
<td><a href="/counterstrike/S-Tier_Tournaments">S-Tier</a></td>
<td></td><td></td>
<td class="column&#95;&#95;tournament"><a href="/counterstrike/PGL/2026/Singapore" title="PGL/2026/Singapore">PGL Major Singapore 2026</a></td>
<td>Nov 24 – Dec 13, 2026</td>
<td>$1,250,000</td><td>Singapore</td><td>32</td>
</tr>`;
  const rows = parsePortal(html);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].name, 'PGL Major Singapore 2026');
  assert.equal(rows[0].page, 'PGL/2026/Singapore');
  assert.equal(rows[0].tier, 'S');
  assert.equal(rows[0].prizeUsd, 1250000);
  assert.equal(rows[0].teams, 32);
  assert.equal(rows[0].range.start, Date.parse('2026-11-24T00:00:00Z'));
});

test('parsePortal 保留奖金小数', () => {
  const html = `<tr class="table2&#95;&#95;row--body">
<td><a href="/counterstrike/S-Tier_Tournaments">S-Tier</a></td>
<td></td><td></td>
<td class="column&#95;&#95;tournament"><a href="/counterstrike/Svenska_Cupen/2026">Svenska Cupen 2026</a></td>
<td>Nov 24 – Dec 13, 2026</td>
<td>$28,303.48</td><td>Sweden</td><td>16</td>
</tr>`;
  const rows = parsePortal(html);
  assert.equal(rows[0].prizeUsd, 28303.48);
});

test('parsePortal 容忍赛事名格里的国旗/包装与角标', () => {
  const html = `<tr class="r">
<td><a href="/counterstrike/S-Tier_Tournaments">S-Tier</a></td><td></td><td></td>
<td class="column&#95;&#95;tournament"><span class="flag"><img src="x.svg"/></span><a href="/counterstrike/Elisa_Open/2026">Elisa Open<sup>[1]</sup></a></td>
<td>Nov 24 – Dec 13, 2026</td><td>$28,303.48</td><td>Finland</td><td>16</td>
</tr>`;
  const rows = parsePortal(html);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].name, 'Elisa Open');
  assert.equal(rows[0].page, 'Elisa_Open/2026');
  assert.equal(rows[0].prizeUsd, 28303.48);
  assert.equal(rows[0].location, 'Finland');
});

test('derivePlacements 在 code 缺失时按参赛队名匹配名次', () => {
  const bracket = parseBracket(`{{Bracket|Bracket/2|R1M1={{Match|opponent1={{TeamOpponent|Acend}}|opponent2={{TeamOpponent|saw}}|finished=true|winner=2
|map1={{Map|map=Mirage|finished=true|t1t=5|t1ct=0|t2t=13|t2ct=0}}}}}}`);
  const placements = derivePlacements({
    participants: [
      { code: null, name: 'Acend' },
      { code: 'saw', name: 'SAW' },
    ],
    stages: [{ name: 'Main Event', bracket }],
  });
  // 队名解析失败（code=null）时 Bracket 的 code 就是同一个全名，名次不能丢。
  const acend = placements.find((row) => row.name === 'Acend');
  assert.equal(acend.place, 2);
  assert.equal(acend.placeLabel, '2');
  assert.equal(acend.stage, 'Main Event');
});
