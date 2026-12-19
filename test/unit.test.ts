process.env.JWT_SECRET ??= 'test-secret-test-secret-test-secret-0123';
process.env.DEVICE_SECRET_PEPPER ??= 'test-pepper-0123456789';
process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'fatal';
process.env.LOG_REQUESTS_TO_DB = 'false';

import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { test } from 'node:test';
import { jwsPayload } from '../src/services/appStore';
import { findProduct, resolveProduct } from '../src/services/catalog';
import { transactionIdOf } from '../src/services/iosPurchaseService';
import { allowedLevel, claimSuspect, COUNTRY_CHANGE_COOLDOWN_MS, HIDE_AFTER, MAX_STEP, shouldUpdateCountry } from '../src/services/leaderboardService';
import { canAnswerRequest, canEditTeam, canKick, dailyQuotaExceeded, MAX_HELPS_PER_DAY, MAX_TEAM_CREATES_PER_DAY } from '../src/services/teamService';
import { isMissingIndexError, resetIndexFallbacks, runIndexedQuery } from '../src/utils/indexedQuery';
import { coinsImpossible } from '../src/services/saveService';
import { cleanMessage, isRude } from '../src/services/chatFilter';
import { pickDeletions } from '../src/services/messageCleanupService';
import { compareVersions } from '../src/services/versionConfigService';
import { cleanName } from '../src/services/profile';
import { countryOf, prizesOf, visibleTo, WEEKLY_PRIZES, weekOf } from '../src/services/socialService';
import { parseUnityReceipt, signatureValid } from '../src/services/receipt';
import { deviceSecretMatches, hashDeviceSecret, issueAccessToken, verifyAccessToken } from '../src/services/tokenService';
import { safeForLog } from '../src/utils/safeLog';
import { TtlCache } from '../src/utils/ttlCache';

test('allowedLevel: the first claim is taken (capped at the maximum)', () => {
  assert.deepEqual(allowedLevel(null, null, 240, 0, 5000), { level: 240, clamped: false, first: true });
  assert.deepEqual(allowedLevel(null, null, 99999, 0, 5000), { level: 5000, clamped: true, first: true });
});

test('allowedLevel: never goes down', () => {
  assert.equal(allowedLevel(50, 0, 10, 1000, 5000).level, 50);
});

test('allowedLevel: rises as fast as levels can be played, no faster', () => {
  const t0 = 1_000_000;
  // 3 free levels plus one per 15 s: after 60 s, 50 -> at most 57.
  assert.deepEqual(allowedLevel(50, t0, 51, t0 + 60_000, 5000), { level: 51, clamped: false, first: false });
  assert.deepEqual(allowedLevel(50, t0, 57, t0 + 60_000, 5000), { level: 57, clamped: false, first: false });
  assert.deepEqual(allowedLevel(50, t0, 900, t0 + 60_000, 5000), { level: 57, clamped: true, first: false });
});

test('allowedLevel: time away does not bank levels (at most MAX_STEP a claim)', () => {
  const t0 = 1_000_000;
  // Two hours away: before, 50 -> 533 at once; now 50 + MAX_STEP.
  assert.deepEqual(allowedLevel(50, t0, 1519, t0 + 2 * 3600_000, 5000), { level: 50 + MAX_STEP, clamped: true, first: false });
  // A real run played offline (40 levels in two hours) is cut to the step, not refused.
  assert.equal(allowedLevel(50, t0, 90, t0 + 2 * 3600_000, 5000).level, 50 + MAX_STEP);
});

test('claimSuspect: far over the ceiling or a high first claim strikes; a little over does not', () => {
  assert.equal(claimSuspect(1519, { level: 80, first: false }), true);
  assert.equal(claimSuspect(90, { level: 80, first: false }), false);
  assert.equal(claimSuspect(80, { level: 80, first: false }), false);
  assert.equal(claimSuspect(400, { level: 400, first: true }), true);
  assert.equal(claimSuspect(40, { level: 40, first: true }), false);
  assert.ok(HIDE_AFTER >= 2);
});

test('coinsImpossible: an edited save, not a rich one', () => {
  // "Open Ai": 99,991,630 coins at level 1517, nothing bought.
  assert.equal(coinsImpossible(99_991_630, 1517, 0), true);
  // Over the generous line (logged) but not beyond all reason (kept).
  assert.equal(coinsLookWrong(60_000, 20, 0), true);
  assert.equal(coinsImpossible(60_000, 20, 0), false);
  // Coins bought count.
  assert.equal(coinsImpossible(900_000, 5, 900_000), false);
});

test('visibleTo: hidden rows left out but the viewer own row, places counted again', () => {
  const rows = [
    { rank: 1, playerId: 'a', level: 900 },
    { rank: 2, playerId: 'cheat', level: 639, hidden: true },
    { rank: 3, playerId: 'b', level: 500 },
  ];
  assert.deepEqual(visibleTo(rows, 'b').map((r) => [r.playerId, r.rank]), [['a', 1], ['b', 2]]);
  const own = visibleTo(rows, 'cheat');
  assert.deepEqual(own.map((r) => [r.playerId, r.rank]), [['a', 1], ['cheat', 2], ['b', 3]]);
  assert.equal('hidden' in own[1], false);
});

test('cleanName: strips control and bidi marks, keeps 16 characters', () => {
  assert.equal(cleanName('  Ali‮  Veli\u0000 '), 'Ali Veli');
  assert.equal([...cleanName('ÇokUzunBirİsimBuradaVar')].length, 16);
  assert.match(cleanName('   '), /^Player\d{4}$/);
  assert.equal(cleanName('<b>x</b>'), 'bx/b');
});

test('catalog: the two offers of the "Continue?" popup, as the game gives them', () => {
  assert.deepEqual(findProduct('offer_royal_deal'), { id: 'offer_royal_deal', once: false, coins: 0, heartsMin: 60, noAdsMin: 0, giant: 2, bombs: 2, wand: 0, unlimited: 0 });
  assert.deepEqual(findProduct('offer_special'), { id: 'offer_special', once: false, coins: 1000, heartsMin: 0, noAdsMin: 0, giant: 1, bombs: 0, wand: 0, unlimited: 0 });
  assert.deepEqual(findProduct('offer_welcome'), { id: 'offer_welcome', once: false, coins: 1000, heartsMin: 0, noAdsMin: 0, giant: 0, bombs: 2, wand: 0, unlimited: 0 });
  assert.deepEqual(findProduct('pack_siege'), { id: 'pack_siege', once: false, coins: 10000, heartsMin: 180, noAdsMin: 0, giant: 2, bombs: 2, wand: 2, unlimited: 2 });
  assert.equal(findProduct('offer_unknown'), null);
});

test('catalog: the "Continue?" offers are bought as their base product and grant their own contents', () => {
  assert.deepEqual(resolveProduct('offer_royal_deal', 'offer_magic'), { id: 'offer_royal_deal', once: false, coins: 2500, heartsMin: 0, noAdsMin: 0, giant: 0, bombs: 0, wand: 3, unlimited: 0, offer: 'offer_magic' });
  assert.deepEqual(resolveProduct('offer_welcome', 'offer_coins_1000'), { id: 'offer_welcome', once: false, coins: 1000, heartsMin: 0, noAdsMin: 0, giant: 0, bombs: 0, wand: 0, unlimited: 0, offer: 'offer_coins_1000' });
  assert.equal(resolveProduct('gold_5000', 'offer_coins_5000')?.coins, 5000);
  // An offer through another product, an unknown one or none: the product's own contents.
  assert.deepEqual(resolveProduct('gold_1000', 'offer_coins_5000'), findProduct('gold_1000'));
  assert.deepEqual(resolveProduct('offer_royal_deal', 'toString'), findProduct('offer_royal_deal'));
  assert.deepEqual(resolveProduct('offer_royal_deal'), findProduct('offer_royal_deal'));
  assert.equal(resolveProduct('offer_rocket', 'offer_rocket'), null);
});

test('tokens: issue and verify; a wrong secret fails', () => {
  const { token } = issueAccessToken('p_abcdefghijklmnop');
  assert.deepEqual(verifyAccessToken(token), { ok: true, playerId: 'p_abcdefghijklmnop', gen: 0 });
  // An account moved to another device raises the generation its tokens carry.
  assert.deepEqual(verifyAccessToken(issueAccessToken('p_abcdefghijklmnop', 3).token), { ok: true, playerId: 'p_abcdefghijklmnop', gen: 3 });
  assert.equal(verifyAccessToken(token + 'x').ok, false);
  const h = hashDeviceSecret('a'.repeat(64));
  assert.equal(deviceSecretMatches('a'.repeat(64), h), true);
  assert.equal(deviceSecretMatches('b'.repeat(64), h), false);
});

function makeReceipt(purchase: object, privateKey?: import('node:crypto').KeyObject) {
  const json = JSON.stringify(purchase);
  const signature = privateKey ? sign('sha1', Buffer.from(json), privateKey).toString('base64') : '';
  return JSON.stringify({ Store: 'GooglePlay', TransactionID: (purchase as { purchaseToken: string }).purchaseToken, Payload: JSON.stringify({ json, signature }) });
}

test('receipt: parsed from the Unity IAP shape, signature checked with the licensing key', () => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const licenseKey = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  const purchase = { orderId: 'GPA.1234-5678', packageName: 'com.puzzle.blockescape', productId: 'gold_1000', purchaseTime: 1760000000000, purchaseState: 0, purchaseToken: 'tok_' + 'x'.repeat(60), quantity: 1, acknowledged: false };
  const parsed = parseUnityReceipt(makeReceipt(purchase, privateKey));
  assert.equal(parsed.purchase.productId, 'gold_1000');
  assert.equal(parsed.purchase.orderId, 'GPA.1234-5678');
  assert.equal(signatureValid(parsed.signedData, parsed.signature!, licenseKey), true);
  // The same signature over different contents fails.
  assert.equal(signatureValid(parsed.signedData.replace('gold_1000', 'gold_100000'), parsed.signature!, licenseKey), false);
});

test('receipt: other stores and broken receipts are refused', () => {
  assert.throws(() => parseUnityReceipt(JSON.stringify({ Store: 'fake', Payload: '{}' })), /not verified/);
  assert.throws(() => parseUnityReceipt('not json'), /not JSON/);
});

test('ios receipt: the transaction id comes out of Unity IAP\'s App Store receipt', () => {
  const receipt = JSON.stringify({ Store: 'AppleAppStore', TransactionID: '2000000812345678', Payload: 'MIIT...' });
  assert.equal(transactionIdOf({ receipt }), '2000000812345678');
  assert.equal(transactionIdOf({ transactionId: '42' }), '42');
  assert.throws(() => transactionIdOf({ receipt: JSON.stringify({ Store: 'GooglePlay', TransactionID: '1' }) }));
  assert.throws(() => transactionIdOf({ receipt: JSON.stringify({ Store: 'AppleAppStore', TransactionID: 'abc' }) }));
  assert.throws(() => transactionIdOf({}));
});

test('ios: the signed transaction Apple returns is read back', () => {
  const tx = { transactionId: '1', originalTransactionId: '1', bundleId: 'com.puzzle.royalsmash', productId: 'gold_1000', environment: 'Sandbox' };
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const jws = `${b64({ alg: 'ES256' })}.${b64(tx)}.sig`;
  assert.deepEqual(jwsPayload(jws), tx);
});

test('safeForLog: masks secrets, shortens tokens', () => {
  const out = safeForLog({ deviceSecret: 'abc', receipt: 'x'.repeat(100), nested: { token: 't', ok: 1 } }) as Record<string, any>;
  assert.equal(out.deviceSecret, '[REDACTED]');
  assert.match(out.receipt, /…/);
  assert.equal(out.nested.token, '[REDACTED]');
  assert.equal(out.nested.ok, 1);
});

test('TtlCache: one load for many callers at once', async () => {
  const cache = new TtlCache<number>(1000);
  let loads = 0;
  const load = async () => {
    loads++;
    await new Promise((r) => setTimeout(r, 20));
    return 7;
  };
  const values = await Promise.all(Array.from({ length: 50 }, () => cache.getOrLoad('k', load)));
  assert.equal(loads, 1);
  assert.ok(values.every((v) => v === 7));
});

// ── The account and the cloud save ─────────────────────────────────────────────

import { hashPassword, passwordMatches, usernameKey, usernameSchema } from '../src/services/accountService';
import { coinsLookWrong, summarize } from '../src/services/saveService';

test('usernameSchema: 3-16 letters, digits, "_" or "."; any alphabet; no spaces', () => {
  assert.equal(usernameSchema.parse('  Ali_2024 '), 'Ali_2024');
  assert.equal(usernameSchema.parse('Şükrü.Çelik'), 'Şükrü.Çelik');
  assert.equal(usernameSchema.safeParse('ab').success, false);
  assert.equal(usernameSchema.safeParse('ali veli').success, false);
  assert.equal(usernameSchema.safeParse('a'.repeat(17)).success, false);
  assert.equal(usernameSchema.safeParse('<script>').success, false);
});

test('usernameKey: one name whatever its case', () => {
  assert.equal(usernameKey('KingAli'), usernameKey('kingali'));
});

test('passwords: hashed with a salt, checked, wrong ones refused', async () => {
  const a = await hashPassword('1234');
  const b = await hashPassword('1234');
  assert.notEqual(a, b);
  assert.equal(await passwordMatches('1234', a), true);
  assert.equal(await passwordMatches('12345', a), false);
  assert.equal(await passwordMatches('1234', 'nonsense'), false);
  assert.equal(await passwordMatches('1234', null), false);
});

test('summarize: level, coins and boosters out of the progress key', () => {
  const keys = { royal_smash_progress_v1: JSON.stringify({ level: 42, coins: 1234, boosters: { giant: { count: 3, intro: true }, bomb: { count: 2 } } }) };
  assert.deepEqual(summarize(keys), { level: 42, coins: 1234, boosters: { giant: 3, bomb: 2 } });
  assert.deepEqual(summarize({ royal_smash_progress_v1: 'not json' }), { level: 0, coins: 0, boosters: {} });
});

test('coinsLookWrong: purchases and levels allow for the coins', () => {
  assert.equal(coinsLookWrong(5000, 10, 0), false);
  assert.equal(coinsLookWrong(120_000, 10, 100_000), false);
  assert.equal(coinsLookWrong(999_999, 10, 0), true);
});

// ── Invite Friends ─────────────────────────────────────────────────────────────

import { claimableRewards, normalizeCode, tierAt, tierCoins } from '../src/services/referralService';

test('claimableRewards: tiers at 2, 4, 8, 16 friends who reached the level, each taken once', () => {
  assert.equal(claimableRewards(0, 0), 0);
  assert.equal(claimableRewards(1, 0), 0);
  assert.equal(claimableRewards(2, 0), 1);
  assert.equal(claimableRewards(3, 1), 0);
  assert.equal(claimableRewards(4, 1), 1);
  assert.equal(claimableRewards(8, 0), 3);
  assert.equal(claimableRewards(7, 2), 0);
  assert.equal(claimableRewards(2, 5), 0);
  assert.deepEqual([0, 1, 2, 3, 4, 5].map(tierAt), [2, 4, 8, 16, 32, 64]);
  assert.deepEqual([0, 1, 2, 3, 4, 9].map(tierCoins), [1000, 2500, 5000, 10000, 20000, 20000]);
});

test('normalizeCode: upper case, letters and digits only', () => {
  assert.equal(normalizeCode(' ab3-x9k7q '), 'AB3X9K7Q');
  assert.equal(normalizeCode('inv%3D'), 'INV3D');
});

test('chat: rude words and links are masked, ordinary words kept', () => {
  assert.equal(cleanMessage('selam orospu cocugu'), 'selam o***** cocugu');
  assert.equal(cleanMessage('f u c k you FUCKING'), 'f u c k you F******');
  assert.equal(cleanMessage('bak www.site.com'), 'bak w***********');
  assert.equal(isRude('malzeme'), false);
  assert.equal(isRude('şikayet'), false);
  assert.equal(isRude('mal'), true);
  assert.equal(cleanMessage('  merhaba   takım <b>  '), 'merhaba takım b');
  assert.equal([...cleanMessage('a'.repeat(400))].length, 200);
});

test('weekly race: weeks start on Monday, UTC', () => {
  assert.deepEqual(weekOf(Date.UTC(2026, 10, 17, 12)), { id: '2026-11-16', endsAt: Date.UTC(2026, 10, 23) });
  assert.equal(weekOf(Date.UTC(2026, 10, 22, 23, 59)).id, '2026-11-16');
  assert.equal(weekOf(Date.UTC(2026, 10, 23)).id, '2026-11-23');
});

test('country: from the locale', () => {
  assert.equal(countryOf('tr-TR'), 'TR');
  assert.equal(countryOf('en_US'), 'US');
  assert.equal(countryOf('tr'), 'TR');
  assert.equal(countryOf('zz'), null);
  assert.equal(countryOf(null), null);
});

test('weekly prizes: three places a week, a set in turn, the same all week', () => {
  for (const set of WEEKLY_PRIZES) {
    assert.equal(set.length, 3);
    for (const place of set) assert.ok(place.length >= 1 && place.every((p) => p.n > 0));
  }
  const w = weekOf(Date.UTC(2026, 10, 18, 12));
  assert.equal(w.id, '2026-11-16');
  // Any moment of the week gives the same set; the next week the next one.
  assert.deepEqual(prizesOf(weekOf(Date.UTC(2026, 10, 16, 0, 1)).endsAt), prizesOf(w.endsAt));
  assert.deepEqual(prizesOf(weekOf(Date.UTC(2026, 10, 22, 23, 59)).endsAt), prizesOf(w.endsAt));
  const next = prizesOf(w.endsAt + 7 * 86400_000);
  assert.notDeepEqual(next, prizesOf(w.endsAt));
  // Last week: a week back from any moment of this one.
  assert.equal(weekOf(Date.UTC(2026, 10, 18, 12) - 7 * 86400_000).id, '2026-11-09');
});

test('visibleTo with no viewer: the hidden left out of the places (last week\'s first three)', () => {
  const rows = [
    { rank: 1, playerId: 'cheat', points: 900, hidden: true },
    { rank: 2, playerId: 'a', points: 50 },
    { rank: 3, playerId: 'b', points: 40 },
    { rank: 4, playerId: 'c', points: 30 },
  ];
  assert.deepEqual(visibleTo(rows, '').map((r) => [r.playerId, r.rank]), [['a', 1], ['b', 2], ['c', 3]]);
});

// ── Anti-exploit, country cooldown, team roles & indexed-query fallback ───────

test('shouldUpdateCountry: sets first country, skips unchanged, enforces 30-day cooldown', () => {
  const t0 = 1_700_000_000_000;
  // First assignment allowed
  assert.equal(shouldUpdateCountry(null, null, 'TR', t0), true);
  // Same country skipped (saves a Firestore write)
  assert.equal(shouldUpdateCountry('TR', t0, 'TR', t0 + 1000), false);
  // Invalid country code rejected
  assert.equal(shouldUpdateCountry(null, null, '', t0), false);
  assert.equal(shouldUpdateCountry(null, null, 'tr', t0), false);
  assert.equal(shouldUpdateCountry(null, null, 'TUR', t0), false);
  // Switching country within 30-day cooldown blocked (anti locale-spoofing)
  assert.equal(shouldUpdateCountry('TR', t0, 'US', t0 + 86_400_000), false);
  assert.equal(shouldUpdateCountry('TR', t0, 'US', t0 + COUNTRY_CHANGE_COOLDOWN_MS - 1), false);
  // Legacy row with country but no timestamp stays locked (prevents immediate spoofing)
  assert.equal(shouldUpdateCountry('TR', null, 'US', t0), false);
  // Switching after cooldown allowed
  assert.equal(shouldUpdateCountry('TR', t0, 'US', t0 + COUNTRY_CHANGE_COOLDOWN_MS), true);
});

test('team permissions: leader vs coleader vs knight matrix', () => {
  assert.equal(canEditTeam('leader'), true);
  assert.equal(canEditTeam('coleader'), true);
  assert.equal(canEditTeam('knight'), false);

  assert.equal(canAnswerRequest('leader'), true);
  assert.equal(canAnswerRequest('coleader'), true);
  assert.equal(canAnswerRequest('knight'), false);

  assert.equal(canKick('leader', 'coleader'), true);
  assert.equal(canKick('leader', 'knight'), true);
  assert.equal(canKick('leader', 'leader'), false);
  assert.equal(canKick('coleader', 'knight'), true);
  assert.equal(canKick('coleader', 'coleader'), false);
  assert.equal(canKick('coleader', 'leader'), false);
  assert.equal(canKick('knight', 'knight'), false);
});

test('dailyQuotaExceeded: enforces daily help & team creation caps and resets next UTC day', () => {
  assert.ok(MAX_HELPS_PER_DAY >= 10);
  assert.ok(MAX_TEAM_CREATES_PER_DAY >= 1);
  assert.equal(dailyQuotaExceeded('2026-11-27', 0, '2026-11-27', MAX_HELPS_PER_DAY), false);
  assert.equal(dailyQuotaExceeded('2026-11-27', MAX_HELPS_PER_DAY - 1, '2026-11-27', MAX_HELPS_PER_DAY), false);
  assert.equal(dailyQuotaExceeded('2026-11-27', MAX_HELPS_PER_DAY, '2026-11-27', MAX_HELPS_PER_DAY), true);
  // New day resets quota
  assert.equal(dailyQuotaExceeded('2026-11-26', MAX_HELPS_PER_DAY, '2026-11-27', MAX_HELPS_PER_DAY), false);
  assert.equal(dailyQuotaExceeded(undefined, undefined, '2026-11-27', MAX_TEAM_CREATES_PER_DAY), false);
});

test('runIndexedQuery: uses indexed query, falls back cleanly on missing index with cooldown, rethrows real errors', async () => {
  resetIndexFallbacks();
  assert.equal(isMissingIndexError({ code: 9, message: 'FAILED_PRECONDITION: The query requires an index.' }), true);
  assert.equal(isMissingIndexError({ code: 'failed-precondition', message: 'requires an index' }), true);
  assert.equal(isMissingIndexError(new Error('network timeout')), false);

  // Happy path: indexed succeeds, fallback never called
  let fallbackCalls = 0;
  const r1 = await runIndexedQuery(
    'test_ok',
    async () => 'indexed',
    async () => {
      fallbackCalls++;
      return 'fallback';
    },
  );
  assert.deepEqual(r1, { result: 'indexed', usedFallback: false });
  assert.equal(fallbackCalls, 0);

  // Missing index: falls back AND skips indexed during 5-minute cooldown
  let indexedCalls = 0;
  const t0 = 1_700_000_000_000;
  const r2 = await runIndexedQuery(
    'test_missing',
    async () => {
      indexedCalls++;
      throw Object.assign(new Error('9 FAILED_PRECONDITION: The query requires an index'), { code: 9 });
    },
    async () => 'fallback-1',
    t0,
  );
  assert.deepEqual(r2, { result: 'fallback-1', usedFallback: true });
  assert.equal(indexedCalls, 1);

  const r3 = await runIndexedQuery(
    'test_missing',
    async () => {
      indexedCalls++;
      return 'indexed-too-early';
    },
    async () => 'fallback-2',
    t0 + 60_000,
  );
  assert.deepEqual(r3, { result: 'fallback-2', usedFallback: true });
  assert.equal(indexedCalls, 1);

  // After cooldown expires, retries indexed query and succeeds
  const r4 = await runIndexedQuery(
    'test_missing',
    async () => {
      indexedCalls++;
      return 'indexed-ready';
    },
    async () => 'fallback-3',
    t0 + 6 * 60_000,
  );
  assert.deepEqual(r4, { result: 'indexed-ready', usedFallback: false });
  assert.equal(indexedCalls, 2);

  // Non-index error is rethrown, never swallowed
  await assert.rejects(
    runIndexedQuery(
      'test_err',
      async () => {
        throw new Error('permission_denied');
      },
      async () => 'should-not-run',
    ),
    /permission_denied/,
  );
  resetIndexFallbacks();
});

test('pickDeletions: old messages go; the newest kept and waiting join requests stay', () => {
  const day = 86_400_000, now = 100 * day, cutoff = now - 30 * day;
  const old = [
    { id: 'a', atMs: now - 60 * day },
    { id: 'b', atMs: now - 40 * day, pending: true },
    { id: 'c', atMs: now - 35 * day },
    { id: 'd', atMs: now - 10 * day },
  ];
  assert.deepEqual(pickDeletions(old, new Set(['c', 'd']), cutoff), ['a']);
  assert.deepEqual(pickDeletions(old, new Set(), cutoff), ['a', 'c']);
  assert.deepEqual(pickDeletions([], new Set(), cutoff), []);
});

test('compareVersions: part by part, a missing part is 0', () => {
  assert.equal(compareVersions('1.0.9', '1.0.33'), -1);
  assert.equal(compareVersions('1.9', '1.12'), -1);
  assert.equal(compareVersions('1.12', '1.12.0'), 0);
  assert.equal(compareVersions('1.0.34', '1.0.33'), 1);
});
