import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LEVELS, pointsOf } from '../src/smashfestival/levels';
import { allowedPassed, MAX_STEP, orderKey, periodBefore, periodOf, prizeOf, raceOf, raceOfId, RACERS, raceRows } from '../src/smashfestival/rules';

const at = (s: string) => Date.parse(s);

test('weeks begin on Monday and months on the 1st, 00:00 UTC', () => {
  assert.equal(periodOf('week', at('2026-12-20T23:59:59Z')).id, '2026-12-14');
  assert.equal(periodOf('week', at('2026-12-21T00:00:00Z')).id, '2026-12-21');
  assert.equal(periodOf('month', at('2026-12-31T23:59:59Z')).id, '2026-12');
  assert.equal(periodOf('month', at('2027-01-01T00:00:00Z')).id, '2027-01');
  assert.equal(periodBefore('month', at('2027-01-10T00:00:00Z')).id, '2026-12');
  assert.equal(periodBefore('week', at('2027-01-01T00:00:00Z')).id, '2026-12-21');
});

test('levels are worth 1, 2 and 3', () => {
  assert.equal(LEVELS, 1000);
  const n = [0, 0, 0, 0];
  for (let i = 1; i <= 1000; i++) n[pointsOf(i)]++;
  assert.deepEqual(n, [0, 705, 197, 98]);
  assert.equal(pointsOf(1001), pointsOf(1));
});

test('more points first; on the same points, the earlier', () => {
  const t = at('2026-12-16T12:00:00Z');
  assert.ok(orderKey(6, t) > orderKey(5, t - 1e9));
  assert.ok(orderKey(5, t) > orderKey(5, t + 1));
  assert.ok(orderKey(900, t) > orderKey(900, t + 1));
  assert.ok(orderKey(0, t) > 0);
});

test('only what could have been played is taken', () => {
  const now = at('2026-12-16T12:00:00Z');
  assert.equal(allowedPassed(10, now - 1000, 11, now), 11);
  assert.equal(allowedPassed(10, now - 60_000, 500, now), 17);
  assert.equal(allowedPassed(10, 0, 5000, now), 10 + MAX_STEP);
  assert.equal(allowedPassed(10, now, 4, now), 10);
});

test('the first ten have a prize', () => {
  assert.equal(prizeOf('duck', 1)!.coins, 2000);
  assert.deepEqual(prizeOf('month', 4), prizeOf('month', 10));
  assert.equal(prizeOf('week', 11), null);
  assert.equal(prizeOf('week', 0), null);
  assert.equal(prizeOf('month', 3)!.cup, true);
  assert.equal(prizeOf('month', 4)!.cup, undefined);
});

test('a race lasts 48 hours and a group is always full', () => {
  const race = raceOf(at('2026-12-16T12:00:00Z'));
  assert.equal(race.endsAt - race.startsAt, 48 * 3_600_000);
  assert.equal(raceOf(race.endsAt).startsAt, race.endsAt);
  assert.deepEqual(raceOfId(Number(race.id)), race);
  const me = { id: 'p_me', name: 'Me', avatar: 'crab', points: 12, reachedAt: race.startsAt + 5, bot: false };
  const mid = raceRows(race, 3, [me], race.startsAt + 24 * 3_600_000);
  const end = raceRows(race, 3, [me], race.endsAt);
  assert.equal(end.length, RACERS);
  assert.equal(end.filter((r) => !r.bot).length, 1);
  end.forEach((r, i) => assert.ok(r.rank === i + 1 && (i === 0 || end[i - 1].points >= r.points)));
  assert.ok(end.every((r) => r.bot === false || r.points >= (mid.find((m) => m.id === r.id)?.points ?? 0)));
  assert.equal(new Set(end.map((r) => r.id)).size, RACERS);
});
