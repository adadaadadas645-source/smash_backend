import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LEVEL_BALLS_SEED } from '../src/smashfestival/levelBallsSeed';
import { ballsOf, LEVEL_BALLS_COUNT, switchesOf, tableOf } from '../src/smashfestival/levelBallsRules';
import { levelResultSchema } from '../src/smashfestival/skillRules';

test('level balls: both switches stay on unless set to false', () => {
  assert.deepEqual(switchesOf(undefined), { mechanism: true, retryBonus: true });
  assert.deepEqual(switchesOf({ mechanism: 'false', retryBonus: 0 }), { mechanism: true, retryBonus: true });
  assert.deepEqual(switchesOf({ mechanism: false }), { mechanism: false, retryBonus: true });
  assert.deepEqual(switchesOf({ mechanism: false, retryBonus: false }), { mechanism: false, retryBonus: false });
});

test('level balls: a written number in range, else not written', () => {
  assert.equal(ballsOf(20), 20);
  assert.equal(ballsOf(19.6), 20);
  assert.equal(ballsOf('25'), 25);
  for (const bad of [0, -3, 201, 'x', '', null, undefined, NaN]) assert.equal(ballsOf(bad), 0);
});

test('level balls: the collection as a list of 1000, by document id', () => {
  const t = tableOf([
    { id: '1', data: { balls: 9 } },
    { id: '15', data: { balls: 20 } },
    { id: '1000', data: { balls: 30 } },
    { id: '1001', data: { balls: 5 } },
    { id: 'abc', data: { balls: 5 } },
    { id: '7', data: { balls: 'lots' } },
  ]);
  assert.equal(t.length, LEVEL_BALLS_COUNT);
  assert.deepEqual([t[0], t[14], t[999], t[6], t[1]], [9, 20, 30, 0, 0]);
});

test('level balls: the first values are what a player gets today before the measure', () => {
  assert.equal(LEVEL_BALLS_SEED.length, LEVEL_BALLS_COUNT);
  assert.deepEqual(LEVEL_BALLS_SEED.slice(0, 10).map((r) => r[2]), [11, 11, 11, 13, 14, 16, 8, 12, 12, 15]);
  assert.ok(LEVEL_BALLS_SEED.slice(10, 14).every((r) => r[2] === Math.min(r[0], 16)));
  assert.equal(LEVEL_BALLS_SEED[14][2], 20);
  assert.ok(LEVEL_BALLS_SEED.slice(15).every((r) => r[2] === r[0] && ballsOf(r[2]) === r[2]));
});

test('level result: dealt from the written table is marked, older games send nothing', () => {
  const base = { level: 20, won: true, ballsGiven: 20, ballsLeft: 3, shots: 17, blocksTotal: 90, blocksLeft: 0 };
  assert.equal(levelResultSchema.parse(base).fixed, false);
  assert.equal(levelResultSchema.parse({ ...base, fixed: true }).fixed, true);
});

test('level result: the shots that met the table are kept when sent', () => {
  const base = { level: 20, won: false, ballsGiven: 20, ballsLeft: 0, shots: 20, blocksTotal: 90, blocksLeft: 30 };
  assert.equal(levelResultSchema.parse(base).hits, undefined);
  assert.equal(levelResultSchema.parse({ ...base, hits: 6 }).hits, 6);
});

test('level balls: always-this-many levels, the rest by the measure', async () => {
  const { answerOf, fixedOf } = await import('../src/smashfestival/levelBallsRules');
  const fixed = fixedOf({ fixed: { 499: 32, '7': '20', bad: 3, 1200: 5, 8: 0 } });
  assert.deepEqual(fixed, { 499: 32, 7: 20 });
  // Nothing fixed: the game is told exactly what it always was.
  assert.deepEqual(answerOf({ mechanism: true, retryBonus: true }, [], {}), { mechanism: true, retryBonus: true, balls: [] });
  // Fixed with the mechanism on: only those levels written, every other 0 (dealt by the measure).
  const a = answerOf({ mechanism: true, retryBonus: true }, [], fixed);
  assert.equal(a.mechanism, false);
  assert.equal(a.retryBonus, true);
  assert.equal(a.balls.length, 1000);
  assert.equal(a.balls[498], 32);
  assert.equal(a.balls[6], 20);
  assert.equal(a.balls.filter((b) => b > 0).length, 2);
  // Mechanism off: the table, the fixed levels over it.
  const table = new Array(1000).fill(25);
  const c = answerOf({ mechanism: false, retryBonus: false }, table, { 499: 32 });
  assert.equal(c.balls[498], 32);
  assert.equal(c.balls[0], 25);
  assert.equal(table[498], 25, 'the table itself is not changed');
});
