import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hardest, levelReport, mostLeft, ReportResult, STOPPED_MS } from '../src/smashfestival/levelReportRules';

const NOW = 1_800_000_000_000;
const player = (id: string, passed: number, away = 0) => ({ id, passed, createdAt: NOW - 3 * 86_400_000, seenAt: NOW - away });
const result = (playerId: string, level: number, won: boolean, o: Partial<ReportResult> = {}): ReportResult =>
  ({ playerId, level, won, quit: false, tryNo: 1, ballsLeft: won ? 2 : 0, extraBalls: 0, continues: 0, seconds: 40, at: NOW, ...o });

test('level report: who came to a level, who passed it, who stopped there', () => {
  const r = levelReport([player('a', 0, STOPPED_MS + 1), player('b', 0), player('c', 2, STOPPED_MS + 1), player('d', 5)], [], 3, NOW);
  assert.equal(r.newPlayers, 4);
  assert.equal(r.activeToday, 3);
  assert.deepEqual(r.rows.slice(0, 4).map((x) => [x.level, x.reached, x.passed, x.stopped]), [[1, 4, 2, 1], [2, 2, 2, 0], [3, 2, 1, 1], [4, 1, 1, 0]]);
  assert.equal(r.rows.length, 6); // up to the level d stands at
  assert.deepEqual(mostLeft(r).map((x) => x.level), [1, 3]);
});

test('level report: tries, first tries, quits and balls to spare', () => {
  const r = levelReport([], [
    result('a', 7, false), result('a', 7, true, { tryNo: 2, ballsLeft: 3, extraBalls: 1, continues: 1 }),
    result('b', 7, true, { ballsLeft: 4 }), result('c', 7, false, { quit: true }),
  ], 0, NOW);
  assert.equal(r.rows.length, 1);
  const x = r.rows[0];
  assert.deepEqual([x.level, x.tries, x.wins, x.losses, x.quits, x.players, x.firstTries, x.firstWins, x.continues], [7, 4, 2, 1, 1, 3, 3, 1, 1]);
  assert.equal(x.winTry, 1.5);
  assert.equal(x.spareBalls, 3);
});

test('level report: the hardest need enough players; nothing at all is no error', () => {
  const many = ['a', 'b', 'c', 'd', 'e'].flatMap((p) => [result(p, 3, false), result(p, 4, p === 'a')]);
  assert.deepEqual(hardest(levelReport([], [...many, result('z', 9, false)], 0, NOW)).map((x) => x.level), [3, 4]);
  assert.deepEqual(levelReport([], [], 0, NOW), { newPlayers: 0, activeToday: 0, median: 0, results: 0, rows: [] });
});
