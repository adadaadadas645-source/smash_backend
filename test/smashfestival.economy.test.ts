import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ECONOMY_DEFAULT, economyInput, economyOf, inputOf, prizeTableOf } from '../src/smashfestival/economyRules';
import { PRIZES, prizeOf } from '../src/smashfestival/rules';

test('economy: nothing set is the game as it is', () => {
  const e = economyOf({});
  assert.deepEqual(e, ECONOMY_DEFAULT);
  assert.deepEqual(e.lives, { max: 5, minutes: 30 });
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
