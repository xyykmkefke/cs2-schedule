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