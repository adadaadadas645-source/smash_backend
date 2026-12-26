import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ECONOMY_DEFAULT, economyInput, economyOf, inputOf, prizeTableOf } from '../src/smashfestival/economyRules';
import { PRIZES, prizeOf } from '../src/smashfestival/rules';

test('economy: nothing set is the game as it is', () => {
  const e = economyOf({});
  assert.deepEqual(e, ECONOMY_DEFAULT);
  assert.deepEqual(e.lives, { max: 5, minutes: 30 });
  assert.equal(e.music, 'music_game');
  assert.equal(economyInput.safeParse({ music: 'x' }).success, false);
  assert.deepEqual(e.continue, { coinBalls: 5, coinCost: 900, coinCostAgain: 1900, video: false, videoBalls: 3 });
  assert.equal(e.packs.find((p) => p.id === 'pack_medium')?.coins, 10000);
  assert.equal(e.packs.some((p) => p.id === 'remove_ads'), false);
  assert.equal(e.balloon.length, 35);
  const t = prizeTableOf(e);
  for (const kind of ['week', 'month', 'duck'] as const) for (const place of [1, 2, 3, 4, 7, 10, 11]) assert.deepEqual(prizeOf(kind, place, t), prizeOf(kind, place, PRIZES), `${kind} ${place}`);
});

test('economy: the owner\'s values win, the rest stays', () => {
  const e = economyOf(economyInput.parse({ lives: { max: 7 }, continue: { video: true }, packs: { coins_1000: { coins: 1500 } }, packBonus: 50, duck: [3000, 1500, 700, 150] }));
  assert.deepEqual(e.lives, { max: 7, minutes: 30 });
  assert.equal(e.continue.video, true);
  assert.equal(e.continue.coinCost, 900);
  assert.equal(e.packs.find((p) => p.id === 'coins_1000')?.coins, 2250);
  assert.equal(e.packs.find((p) => p.id === 'coins_5000')?.coins, 7500);
  assert.equal(e.deals.find((p) => p.key === 'welcome')?.coins, 2250);
  assert.equal(prizeOf('duck', 5, prizeTableOf(e))?.coins, 150);
});

test('economy: bad values are refused, bad stored ones dropped', () => {
  assert.equal(economyInput.safeParse({ packs: { nope: { coins: 1 } } }).success, false);
  assert.equal(economyInput.safeParse({ lives: { max: 0 } }).success, false);
  assert.equal(economyInput.safeParse({ balloon: [1, 2] }).success, false);
  assert.deepEqual(inputOf({ lives: { max: 'x' }, cut: { buyer: 0.25 }, junk: 1 }), { cut: { buyer: 0.25 } });
});

test('economy: the pieces, as the game has them unless set', () => {
  const d = economyOf({}).pieces;
  assert.equal(d.sturdiness, 1.12);
  assert.deepEqual(d.types.find((k) => k.type === 61), { type: 61, name: 'buz', notches: 5, notchesBig: 7, mass: 1 });
  const e = economyOf(economyInput.parse({ pieces: { types: { 21: { mass: 0.8, notches: 1 } } } })).pieces;
  assert.deepEqual(e.types.find((k) => k.type === 21), { type: 21, name: 'taş', notches: 1, notchesBig: 2, mass: 0.8 });
  assert.equal(e.jarBreak, 20);
  assert.equal(economyInput.safeParse({ pieces: { types: { 99: { mass: 1 } } } }).success, false);
});

test('economy: the balls\' measure, as the game has it unless set', () => {
  const d = economyOf({}).balls;
  assert.equal(d.giftBalls, 5);
  assert.deepEqual(d.extra, [{ level: 15, balls: 4 }]);
  const e = economyOf(economyInput.parse({ balls: { giftBalls: 3, extra: [{ level: 15, balls: 2 }, { level: 40, balls: 1 }] } })).balls;
  assert.equal(e.giftBalls, 3);
  assert.equal(e.maxFactor, 1.15);
  assert.equal(e.extra.length, 2);
  assert.equal(economyInput.safeParse({ balls: { minFactor: 0.9, maxFactor: 0.8 } }).success, false);
});

test('coins: summed by day and source, refunds and spends apart', async () => {
  const { sumByDay, sourceKey, coinBatch } = await import('../src/smashfestival/coinsRules');
  const now = Date.UTC(2026, 11, 26, 12);
  const t = Math.floor(now / 1000);
  const days = sumByDay(coinBatch.parse({ events: [
    { i: 1, t, d: 25, b: 125, s: 'level_win' }, { i: 2, t, d: 25, b: 150, s: 'level_win' },
    { i: 3, t, d: -900, b: 0, s: 'continue' }, { i: 4, t: t - 86_400, d: 300, b: 300, s: 'deal_welcome' },
  ] }).events, now);
  assert.deepEqual(days.get('2026-12-26'), { in: { level_win: 50 }, out: { continue: 900 }, n: { level_win: 2, continue: 1 } });
  assert.deepEqual(days.get('2026-12-25')?.in, { deal_welcome: 300 });
  assert.equal(sourceKey('purchase:pack.small!'), 'purchase_pack_small');
  assert.equal(coinBatch.safeParse({ events: [{ i: 1, t, d: 0, b: 0 }] }).success, false);
});
