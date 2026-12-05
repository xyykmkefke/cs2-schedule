import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateEvents, validateSchedule, validateTeams } from '../scripts/parse.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (name) => JSON.parse(fs.readFileSync(path.join(root, 'data', name), 'utf8'));

test('仓库内 data/schedule.json 通过校验', () => {
  assert.equal(validateSchedule(read('schedule.json')), true);
});

test('仓库内 data/events.json 通过校验', () => {
  assert.equal(validateEvents(read('events.json')), true);
});

test('仓库内 data/teams.json 通过校验', () => {
  assert.equal(validateTeams(read('teams.json')), true);
});

test('teams.json 的 logoPath 都指向存在的文件', () => {
  const teams = read('teams.json').teams;
  for (const [key, team] of Object.entries(teams)) {
    if (!team.logoPath) continue;
    assert.ok(
      fs.existsSync(path.join(root, team.logoPath)),
      `队伍 ${key} 的 logoPath 不存在：${team.logoPath}`,
    );
  }
});

test('teams.json 非空且覆盖 schedule 中的队伍', () => {
  const teams = read('teams.json').teams;
  // 空 teams 会让 validateTeams 与 logo 循环都不报错，站点却丢失全部队伍资料。
  assert.ok(Object.keys(teams).length > 0, 'teams.json 没有任何队伍');
  const schedule = read('schedule.json');
  for (const key of Object.keys(schedule.teams ?? {})) {
    assert.ok(key in teams, `schedule.teams 的 ${key} 不在 teams.json`);
  }
});

test('比赛与参赛队 code 都能在 teams.json 找到', () => {
  const schedule = read('schedule.json');
  const events = read('events.json');
  const teams = read('teams.json').teams;
  const norm = (value) => String(value ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const placeholder = (code) => !code || code === 'tbd' || code === 'tba';
  const missing = [];
  for (const match of schedule.matches) {
    for (const side of [match.team1, match.team2]) {
      const code = side?.code;
      if (placeholder(code)) continue;
      if (!(code in teams)) missing.push(code);
    }
  }
  for (const event of Object.values(events.tournaments ?? {})) {
    for (const participant of event.participants ?? []) {
      const key = placeholder(participant.code)
        ? `page:${norm(participant.name)}`
        : participant.code;
      if (!(key in teams)) missing.push(key);
    }
  }
  // 队伍集会丢时单侧检查会零迭代，这里同时覆盖比赛行与参赛队两个来源。
  assert.deepEqual(missing, [], `teams.json 缺少：${missing.slice(0, 5).join(', ')}`);
});

test('schedule 的每个赛事都有 events 记录', () => {
  const schedule = read('schedule.json');
  const events = read('events.json');
  const ids = new Set(Object.keys(events.tournaments ?? {}));
  for (const tournament of schedule.tournaments) {
    // 缺 events 时 event.html 会显示「未找到该赛事」，首页却仍列出它。
    assert.ok(ids.has(tournament.id), `赛事 ${tournament.id} 缺少 events 记录`);
  }
});

test('events placements 覆盖全部参赛队', () => {
  const events = read('events.json');
  for (const event of Object.values(events.tournaments ?? {})) {
    const participants = event.participants ?? [];
    if (!participants.length) continue;
    const placements = event.placements ?? [];
    // 缺行时下面的 logo 一致性循环会零迭代，必须单独卡数量与 code 集合。
    assert.equal(placements.length, participants.length, `placements 行数不符：${event.id}`);
    assert.deepEqual(
      placements.map((row) => row.code).sort(),
      participants.map((p) => p.code).sort(),
      `placements 队伍不符：${event.id}`,
    );
  }
});

test('events 的奖金归属 logoPath 与参赛队一致', () => {
  const events = read('events.json');
  for (const event of Object.values(events.tournaments ?? {})) {
    const byCode = new Map((event.participants ?? []).map((p) => [p.code, p.logoPath ?? null]));
    for (const row of event.placements ?? []) {
      if (!row.code || !byCode.has(row.code)) continue;
      // placements 若在 Logo 下载前生成，这里会暴露旧 null/旧路径。
      assert.equal(row.logoPath ?? null, byCode.get(row.code), `${event.id}/${row.code}`);
    }
  }
});

test('.gitignore 覆盖数据临时文件与备份', () => {
  const ignore = fs.readFileSync(path.join(root, '.gitignore'), 'utf8');
  assert.match(ignore, /^data\/\*\.bak$/m);
  assert.match(ignore, /^data\/logos\/\*\.tmp$/m);
});