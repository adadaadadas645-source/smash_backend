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

test('personal: off by default, then the favourite\'s swaps and first offer', async () => {
  const { personalEconomy, swapToFavorite, favoriteOf } = await import('../src/smashfestival/economyRules');
  assert.equal(favoriteOf({ rocket: 2, giant: 5 }), 'giant');
  assert.equal(favoriteOf({}), null);
  const c = { coins: 5000, lifeMinutes: 60, balls: 0, rocket: 3, wand: 0, giant: 0, unlimited: 0 };
  assert.deepEqual(swapToFavorite(c, 'giant'), { ...c, rocket: 0, giant: 3 });
  assert.deepEqual(swapToFavorite({ ...c, giant: 1 }, 'giant'), { ...c, giant: 1 });
  // Off: the same as everyone's.
  assert.deepEqual(personalEconomy({}, {}, 'giant').packs, economyOf({}).packs);
  const on = personalEconomy({ personal: { swapToFavorite: true, continueByFavorite: true } }, {}, 'giant');
  assert.equal(on.packs.find((p) => p.id === 'pack_starter')?.giant, 2);
  assert.equal(on.packs.find((p) => p.id === 'pack_starter')?.rocket, 0);
  assert.equal(on.continueFirst, 'offer_giant');
  assert.equal(on.favorite, 'giant');
  // The owner's own values for a player are kept as written.
  const own = personalEconomy({ personal: { swapToFavorite: true } }, { packs: { pack_starter: { rocket: 5 } }, continueFirst: 'offer_coins' }, 'giant');
  assert.equal(own.packs.find((p) => p.id === 'pack_starter')?.rocket, 5);
  assert.equal(own.continueFirst, 'offer_coins');
});

test('home events: who sees one, and when', async () => {
  const { dueFor, homeEventInput } = await import('../src/smashfestival/homeEventsRules');
  const now = 1_000_000;
  const e = { ...homeEventInput.parse({ kind: 'deal', deal: 'welcome', start: now - 10, end: now + 10, to: 'players', players: ['p_a'], fromLevel: 10, buyers: 'no' }), id: 'x', createdAt: 0 };
  assert.equal(dueFor(e, { id: 'p_a', level: 12, buyer: false }, now), true);
  assert.equal(dueFor(e, { id: 'p_b', level: 12, buyer: false }, now), false);
  assert.equal(dueFor(e, { id: 'p_a', level: 5, buyer: false }, now), false);
  assert.equal(dueFor(e, { id: 'p_a', level: 12, buyer: true }, now), false);
  assert.equal(dueFor(e, { id: 'p_a', level: 12, buyer: false }, now + 20), false);
  assert.equal(homeEventInput.safeParse({ kind: 'page', start: 1, end: 2 }).success, false);
});

test('sale mail: who, what, price, test marked', async () => {
  process.env.JWT_SECRET ??= 'x'.repeat(40);
  process.env.DEVICE_SECRET_PEPPER ??= 'y'.repeat(20);
  const { saleText } = await import('../src/services/saleMail');
  const m = saleText({ game: 'Smash Festival', platform: 'iOS', playerId: 'p_1', playersCollection: 'x', productId: 'pack_small', contents: { id: 'pack_small', coins: 5000, wand: 2, giant: 0 }, price: 4.99, currency: 'USD', environment: 'Production' }, { username: 'Cey', country: 'DE', passed: 300 });
  assert.match(m.subject, /Cey pack_small aldı/);
  assert.match(m.subject, /4,99 USD/);
  assert.match(m.text, /Altın: 5000, Sihirli değnek: 2/);
  assert.equal(m.test, false);
  assert.equal(saleText({ game: 'Kingdom Smash', platform: 'Android', playerId: 'p_2', playersCollection: 'x', productId: 'remove_ads', environment: 'sandbox', listPrice: 'TRY 599.99' }, undefined).test, true);
});
