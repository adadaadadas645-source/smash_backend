import assert from 'node:assert/strict';
import { test } from 'node:test';
import { adsOf } from '../src/smashfestival/ads';
import { cleanForm, SCENARIO_NAMES, SCENARIOS, scheduleInput, scheduleOf } from '../src/smashfestival/adsSchedule';

test('ads: the first ad between levels after level 20 unless the document says otherwise', () => {
  assert.equal(adsOf('ios', undefined).interFromLevel, 20);
  assert.equal(adsOf('ios', { interFromLevel: 12 }).interFromLevel, 12);
  const a = adsOf('android', undefined);
  assert.deepEqual([a.interOnWin, a.interOnLose, a.interOnQuit, a.interEvery, a.interGraceSeconds, a.interScenario], [true, true, true, 1, 0, 'standart']);
});

test('ads schedule: a scenario fills every field, fields sent by themselves win', () => {
  const f = scheduleOf(scheduleInput.parse({ scenario: 'her_3_bolum', interFromLevel: '20' }));
  assert.deepEqual(f, { interOnWin: true, interOnLose: false, interOnQuit: false, interEvery: 3, interFrequency: 0, interGraceSeconds: 0, interScenario: 'her_3_bolum', interOnEveryTry: false, interFromLevel: 20 });
  const g = scheduleOf(scheduleInput.parse(cleanForm({ platform: 'ios', scenario: 'standart', interFrequency: '90', interEvery: '' })));
  assert.equal(g.interFrequency, 90);
  assert.equal(g.interEvery, 1);
});

test('ads schedule: only the first level, or a field alone (a custom choice)', () => {
  assert.deepEqual(scheduleOf(scheduleInput.parse({ interFromLevel: 20 })), { interFromLevel: 20 });
  assert.deepEqual(scheduleOf(scheduleInput.parse({ interOnLose: 'false' })), { interOnLose: false, interScenario: 'ozel' });
  assert.deepEqual(scheduleOf(scheduleInput.parse({})), {});
});

test('ads schedule: nonsense is refused, and every scenario is a valid document', () => {
  for (const bad of [{ scenario: 'nope' }, { interEvery: 0 }, { interFromLevel: 'x' }, { platform: 'web' }]) assert.equal(scheduleInput.safeParse(bad).success, false);
  assert.ok(SCENARIO_NAMES.length >= 8);
  for (const n of SCENARIO_NAMES) {
    const a = adsOf('ios', scheduleOf(scheduleInput.parse({ scenario: n })));
    assert.equal(a.interScenario, n);
    assert.equal(a.interEvery, SCENARIOS[n].interEvery);
  }
});
