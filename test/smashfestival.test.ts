import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findSfIosProduct, SF_PRODUCTS } from '../src/smashfestival/catalog';
import { LEVELS, LOOP, playedAs, pointsOf } from '../src/smashfestival/levels';
import { adsOf } from '../src/smashfestival/ads';
import { compareVersions, parseAppStore, parsePlayTrack, versionOf } from '../src/smashfestival/version';
import { allowedPassed, CHASERS, ducksOf, MAX_STEP, orderKey, periodBefore, periodOf, prizeOf, raceOf, raceOfId, RACERS, raceRows, Racer, pacersFor, SECOND_BELOW, TOP_BELOW } from '../src/smashfestival/rules';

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
  assert.equal(new Set(LOOP).size, 930);
  assert.deepEqual([1000, 1001, 1002, 1003, 1004, 1005, 1930, 1931].map(playedAs), [1000, 137, 65, 701, 906, 800, 569, 137]);
  for (let i = 1001; i <= 3000; i++) assert.equal(pointsOf(i), pointsOf(playedAs(i)));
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
  assert.deepEqual([1, 2, 3].map((n) => prizeOf('week', n)!.coins), [100, 75, 50]);
  assert.deepEqual([1, 2, 3].map((n) => prizeOf('month', n)!.coins), [300, 200, 150]);
  assert.equal(prizeOf('month', 4), null); // only the first three
  assert.equal(prizeOf('week', 10), null);
  assert.equal(prizeOf('week', 11), null);
  assert.equal(prizeOf('week', 0), null);
  assert.equal(prizeOf('month', 3)!.cup, true);
});

test('the multiplier goes up with every win: x1, x10, x50, x100; a lost level starts it again', () => {
  const tries = [true, true, true, true, true, false, true];
  let step = 0;
  const got = tries.map((first) => {
    const d = ducksOf(1, first, step);
    step = d.step;
    return d.ducks;
  });
  assert.deepEqual(got, [1, 10, 50, 100, 100, 1, 10]);
  assert.equal(ducksOf(3, true, 3).ducks, 300);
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
  // A group can be won, but not with a handful of levels.
  const tops = Array.from({ length: 40 }, (_, g) => raceRows(race, g, [], race.endsAt)).map((r) => [r[0].points, r[9].points, r[49].points]);
  console.log('1st, 10th and last of some groups:', tops.slice(0, 6).map((t) => t.join('/')).join('  '));
  assert.ok(tops.every(([first, tenth, last]) => first > 1500 && first < 9000 && tenth > 100 && last < 300));
});

test('duck race: the first bots keep up with the leader, and a very good one stays first', () => {
  const race = raceOf(at('2026-12-16T12:00:00Z'));
  const H = 3_600_000;
  const player = (points: number, at: number) => ({ id: 'p_me', name: 'Me', avatar: 'crab', points, reachedAt: at, bot: false });
  for (let g = 0; g < 30; g++) {
    // Far ahead of every bot: never passed, and the followers stay close (within 25%).
    const star = player(40_000, race.startsAt + 30 * H);
    for (const t of [race.startsAt + 30 * H + 60_000, race.startsAt + 40 * H, race.endsAt]) {
      const rows = raceRows(race, g, [star], t);
      assert.equal(rows[0].id, 'p_me');
      assert.ok(rows[1].points >= 40_000 * 0.75 && rows[1].points < 40_000, `group ${g}: second ${rows[1].points}`);
      assert.equal(rows.length, RACERS);
    }
    // Followers creep closer the longer the leader waits, and are the same for everyone who looks.
    const just = raceRows(race, g, [star], race.startsAt + 30 * H + 60_000);
    const later = raceRows(race, g, [star], race.startsAt + 36 * H);
    assert.ok(later[1].points >= just[1].points);
    assert.deepEqual(raceRows(race, g, [star], race.startsAt + 36 * H), later);
  }
  // A leader behind the bots: the followers gather near them, at most one passes them, and only by a little.
  const weak = player(300, race.startsAt + 10 * H);
  const rows = raceRows(race, 5, [weak], race.startsAt + 20 * H);
  const near = rows.filter((r) => r.bot && r.points >= 300 * 0.7 && r.points <= 300 * 1.02);
  assert.ok(near.length >= CHASERS - 1);
  assert.ok(rows.filter((r) => r.bot && r.points > 300 && r.points <= 306).length <= 1);
  // No players: the bots are as before.
  assert.deepEqual(raceRows(race, 7, [], race.endsAt).map((r) => r.points), raceRows(race, 7, [], race.endsAt).map((r) => r.points));
});

test('duck race prizes are the same for everyone', () => {
  assert.deepEqual([1, 2, 3, 4, 10].map((n) => prizeOf('duck', n)!.coins), [2000, 1000, 500, 100, 100]);
  assert.equal(prizeOf('duck', 11), null);
});

test('duck race by the coins held: a leader who keeps winning finishes first, second with plenty of coins or third with a great deal, after leading most of the race; places change one at a time; no bot ever loses ducks', () => {
  const race = raceOf(at('2026-12-16T12:00:00Z'));
  const H = 3_600_000;
  // A player who wins about thirty levels in the race; the list looked at every ten minutes.
  const play = (group: number, coins: number) => {
    let points = 0, before = 0, reachedAt = race.startsAt, step = 0, n = group * 7 + 3;
    const roll = () => ((n = (n * 1103515245 + 12345) % 2147483648) / 2147483648);
    const seen = new Map<string, number>();
    let rows: ReturnType<typeof raceRows> = [];
    let last = 0;
    const early: number[] = [];
    for (let t = race.startsAt + 10 * 60_000; t <= race.endsAt; t += 10 * 60_000) {
      if (t > race.startsAt + 2 * H && roll() < 0.12) {
        const lost = roll() < 0.25;
        step = lost ? 0 : Math.min(step + 1, 3);
        before = points;
        points += [1, 10, 50, 100][step];
        reachedAt = t;
      }
      if (points === 0) continue;
      const me: Racer = { id: 'p_me', name: 'Me', avatar: 'crab', points, reachedAt, bot: false, coins, before };
      rows = raceRows(race, group, [me], t);
      for (const r of rows.filter((x) => x.bot)) {
        assert.ok(r.points >= (seen.get(r.id) ?? 0), `group ${group}: ${r.name} went back to ${r.points}`);
        seen.set(r.id, r.points);
      }
      const rank = rows.find((r) => !r.bot)!.rank;
      // Near the top, never more than one place lost from one look to the next.
      if (last && last <= 3) assert.ok(rank - last <= 1, `group ${group}, ${coins} coins: ${last} to ${rank} at ${(t - race.startsAt) / H} h`);
      last = rank;
      if (t < race.startsAt + 40 * H) early.push(rank);
    }
    return { rows, points, early };
  };
  for (let g = 0; g < 20; g++) {
    const poor = play(g, 500).early;
    for (const coins of [500, TOP_BELOW, SECOND_BELOW, 20_000]) {
      const { rows, points, early } = play(g, coins);
      // Plenty of coins or not, the race goes the same way for its first 40 hours: who leads still leads.
      assert.deepEqual(early, poor, `group ${g}, ${coins} coins: not the same race before its end`);
      const me = rows.find((r) => !r.bot)!;
      if (points < 1500) continue; // a slow start: not the case looked at here
      assert.equal(me.rank, 1 + pacersFor(coins), `group ${g}, ${coins} coins: ${me.rank}`);
      if (coins >= TOP_BELOW) assert.ok(rows[0].points <= points * 1.07, `group ${g}: the first ${rows[0].points} runs away from ${points}`);
      // Close behind: at least four within a quarter of the leader's ducks.
      assert.ok(rows.filter((r) => r.bot && r.points < points && r.points >= points * 0.75).length >= 4, `group ${g}: too few close`);
      assert.equal(rows.length, RACERS);
    }
  }
  // Hardly playing: no first place for a few ducks.
  const slow: Racer = { id: 'p_me', name: 'Me', avatar: 'crab', points: 120, reachedAt: race.startsAt + 10 * H, bot: false, coins: 200, before: 20 };
  assert.ok(raceRows(race, 4, [slow], race.endsAt).find((r) => !r.bot)!.rank > 5);
});

test('products: eighteen, each id once, only Remove Ads for good', () => {
  assert.equal(new Set(SF_PRODUCTS.map((p) => p.id)).size, 18);
  assert.deepEqual(SF_PRODUCTS.filter((p) => p.once || p.noAds).map((p) => p.id), ['remove_ads']);
  for (const p of SF_PRODUCTS) if (p.id.startsWith('coins_')) assert.equal(p.coins, Number(p.id.slice(6)));
});

test("Google's errors: only a purchase it does not know is turned down", async () => {
  process.env.JWT_SECRET ||= 'x'.repeat(32);
  process.env.DEVICE_SECRET_PEPPER ||= 'x'.repeat(16);
  const { playError } = await import('../src/smashfestival/play');
  assert.equal(playError(404, { error: { message: 'The purchase token was not found.' } }).kind, 'not_found');
  assert.equal(playError(404, { error: { message: 'No application was found for the given package name.' } }).kind, 'unavailable');
  for (const s of [401, 403, 500, undefined]) assert.equal(playError(s, null).kind, 'unavailable');
});

test('App Store ids carry the app before them', () => {
  assert.equal(findSfIosProduct('com.blocks.boom.pack_starter')?.rocket, 2);
  assert.equal(findSfIosProduct('com.blocks.boom.remove_ads')?.once, true);
  assert.equal(findSfIosProduct('pack_starter'), undefined);
  assert.equal(findSfIosProduct('com.blocks.boom.gold_1000'), undefined);
});

test("Apple's two answers: production first, unknown only when neither knows it", async () => {
  const { bothAnswers } = await import('../src/smashfestival/apple');
  const known = (environment: string) => ({ kind: 'ok' as const, transaction: { transactionId: '1', bundleId: 'b', productId: 'p', environment } });
  const gone = { kind: 'not_found' as const };
  const away = { kind: 'unavailable' as const, reason: 'no_permission' };
  assert.deepEqual(bothAnswers(known('Production'), known('Sandbox')), known('Production'));
  assert.deepEqual(bothAnswers(away, known('Sandbox')), known('Sandbox'));
  assert.equal(bothAnswers(gone, gone).kind, 'not_found');
  assert.equal(bothAnswers(gone, away).kind, 'unavailable');
  assert.equal(bothAnswers(away, gone).kind, 'unavailable');
});

test("ads: off without an app key; a document's fields win, a senseless one is left out", () => {
  const none = adsOf('ios', { appKey: '' });
  assert.deepEqual([none.enabled, none.interFrequency, none.interOnEveryTry, none.continueBalls, none.shopVideos], [false, 120, false, 3, false]);
  const set = adsOf('ios', { appKey: 'abc', rewarded: { normal: 'r1', fallback: 'r3' }, interFrequency: 'soon', continueBalls: 4 });
  assert.deepEqual([set.enabled, set.rewarded, set.interFrequency, set.continueBalls], [true, { normal: 'r1', high: '', fallback: 'r3' }, 120, 4]);
  assert.equal(adsOf('ios', { appKey: 'abc', enabled: false }).enabled, false);
  const own = [adsOf('ios', undefined), adsOf('android', undefined)];
  for (const a of own) assert.ok(a.enabled && a.appKey && a.interstitial.normal && a.rewarded.normal);
  assert.notEqual(own[0].appKey, own[1].appKey);
});

import { FACTOR_MAX, FACTOR_MIN, levelResultSchema, nextSkill, Skill, SKILL_FROM, SKILL_START, spareOf } from '../src/smashfestival/skillRules';

const result = (o: Record<string, unknown>) =>
  levelResultSchema.parse({ level: 20, won: true, ballsGiven: 30, ballsLeft: 3, shots: 27, blocksTotal: 120, blocksLeft: 0, ...o });

test('spare: balls left at a win, less those added and the powers used; a loss is below zero', () => {
  assert.equal(spareOf(result({ ballsLeft: 15 })), 0.5);
  assert.equal(spareOf(result({ ballsLeft: 15, extraBalls: 3, powers: { wand: 1 } })), 10 / 30);
  assert.ok(spareOf(result({ won: false, ballsLeft: 0, blocksLeft: 12 })) < -0.15);
  assert.equal(spareOf(result({ won: false, ballsLeft: 0, blocksLeft: 120 })), -1);
});

test('a player who wins with many balls left is dealt fewer, one who runs out more, within limits', () => {
  let good: Skill = SKILL_START;
  for (let i = 0; i < 30; i++) good = nextSkill(good, result({ ballsLeft: 12 }));
  assert.ok(good.factor >= FACTOR_MIN && good.factor <= 0.75); // 30 balls become 22
  assert.equal(good.wins, 30);

  let weak: Skill = SKILL_START;
  for (let i = 0; i < 30; i++) weak = nextSkill(weak, result({ won: false, ballsLeft: 0, blocksLeft: 20 }));
  assert.equal(weak.factor, FACTOR_MAX);

  let right: Skill = SKILL_START;
  for (let i = 0; i < 30; i++) right = nextSkill(right, result({ ballsLeft: 4 }));
  assert.ok(Math.abs(right.factor - 1) < 0.05);

  let fresh: Skill = SKILL_START;
  for (let i = 0; i < SKILL_FROM - 1; i++) fresh = nextSkill(fresh, result({ ballsLeft: 25 }));
  assert.equal(fresh.factor, 1); // too few to say
  fresh = nextSkill(fresh, result({ ballsLeft: 25 }));
  assert.ok(fresh.factor >= 0.9 && fresh.factor < 1); // a step at a time
  assert.ok(fresh.rate > 0);
});

test('version: off without a document or a version; a senseless field is left out', () => {
  assert.equal(versionOf(undefined).enabled, false);
  assert.equal(versionOf({ enabled: true }).enabled, false);
  assert.deepEqual(versionOf({ latest: '1.0.60', min: '1.0.55' }), { enabled: true, latest: '1.0.60', min: '1.0.55', url: '', latestCode: 0 });
  assert.deepEqual(versionOf({ latest: 'new!', min: '1.0.55', url: 'javascript:x' }), { enabled: true, latest: '', min: '1.0.55', url: '', latestCode: 0 });
  assert.equal(versionOf({ latest: '1.0.60', enabled: false }).enabled, false);
  assert.equal(versionOf({ latest: '1.0.60', url: 'itms-apps://apps.apple.com/app/id1' }).url, 'itms-apps://apps.apple.com/app/id1');
});

test('version: found in the stores, the document only adds', () => {
  const ios = parseAppStore({ resultCount: 1, results: [{ version: '1.0.55', trackId: 6700000001 }] });
  assert.deepEqual(ios, { latest: '1.0.55', latestCode: 0, url: 'itms-apps://apps.apple.com/app/id6700000001' });
  assert.equal(parseAppStore({ resultCount: 0, results: [] }), null);
  const play = parsePlayTrack({ track: 'production', releases: [
    { name: '56 (1.0.56)', versionCodes: ['56'], status: 'inProgress', userFraction: 0.2 },
    { name: '55 (1.0.55)', versionCodes: ['55'], status: 'completed' },
    { name: '1.0.53', versionCodes: ['53'], status: 'completed' },
  ] });
  assert.deepEqual(play, { latest: '1.0.55', latestCode: 55, url: '' });
  assert.equal(parsePlayTrack({ releases: [{ name: 'x', versionCodes: ['9'], status: 'draft' }] }), null);
  // Nothing typed: on with the store's version and link.
  assert.deepEqual(versionOf(undefined, ios), { enabled: true, latest: '1.0.55', min: '', url: 'itms-apps://apps.apple.com/app/id6700000001', latestCode: 0 });
  // min from the document; the higher latest counts; the document's url wins; enabled false still turns it off.
  assert.deepEqual(versionOf({ min: '1.0.50', latest: '1.0.54' }, play), { enabled: true, latest: '1.0.55', min: '1.0.50', url: '', latestCode: 55 });
  assert.equal(versionOf({ latest: '1.0.60' }, play).latest, '1.0.60');
  assert.equal(versionOf({ url: 'https://example.com/x' }, ios).url, 'https://example.com/x');
  assert.equal(versionOf({ enabled: false }, ios).enabled, false);
  assert.deepEqual(['1.0.9', '1.0.10', '1.0.10.0', '1.1'].map((v) => compareVersions(v, '1.0.10')), [-1, 0, 0, 1]);
});
