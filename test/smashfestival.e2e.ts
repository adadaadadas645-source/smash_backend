/**
 * Smash Festival against the Firestore emulator (firebase emulators:start --only firestore --project demo-kingdom):
 * players, boards, prizes of ended periods, the Duck Race, and that nothing of it reaches the other game's data.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createSign, generateKeyPairSync, randomBytes, verify } from 'node:crypto';
import { createServer } from 'node:http';
import path from 'node:path';

const PORT = 4978;
const API = `http://127.0.0.1:${PORT}/api/v1/smash-festival`;
const PRE = `e2e${Date.now()}_smash_festival_`;
const KPRE = `e2e${Date.now()}_kingdom_`;
const APPLE = 4977;
const appleKey = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const play = generateKeyPairSync('rsa', { modulusLength: 2048 });
const env = {
  ...process.env, NODE_ENV: 'test', PORT: String(PORT), LOG_LEVEL: 'error',
  FIRESTORE_EMULATOR_HOST: process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8085', FIREBASE_PROJECT_ID: 'demo-kingdom', FIREBASE_SERVICE_ACCOUNT_KEY: '',
  JWT_SECRET: randomBytes(32).toString('hex'), DEVICE_SECRET_PEPPER: randomBytes(16).toString('hex'), SMASH_FESTIVAL_PREFIX: PRE, COLLECTION_PREFIX: KPRE,
  SMASH_FESTIVAL_APPLE_IAP_KEY_ID: 'TESTKEY', SMASH_FESTIVAL_APPLE_IAP_ISSUER_ID: 'test-issuer', SMASH_FESTIVAL_IOS_BUNDLE_ID: 'com.test.smash',
  SMASH_FESTIVAL_APPLE_IAP_PRIVATE_KEY: appleKey.privateKey.export({ format: 'pem', type: 'pkcs8' }) as string, SMASH_FESTIVAL_APPLE_TEST_HOST: `http://127.0.0.1:${APPLE}`,
  GOOGLE_PLAY_SERVICE_ACCOUNT_KEY: '', SMASH_FESTIVAL_PLAY_SERVICE_ACCOUNT_KEY: '', SMASH_FESTIVAL_PLAY_LICENSE_KEY: play.publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
};
Object.assign(process.env, env);

let step = 0;
const ok = (name: string) => console.log(`  ✓ ${++step}. ${name}`);

async function call(method: string, p: string, body?: unknown, token?: string, ip?: string) {
  const res = await fetch((p.startsWith('http') ? '' : API) + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(ip ? { 'cf-connecting-ip': ip } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, json: (await res.json()) as any };
}

/** Apple's server, played here: `sold` is what it knows, `down` makes it fail. */
const sold = new Map<string, { env: string; t: Record<string, unknown> }>();
let down = false;
let signedWell = true;
const apple = createServer((req, res) => {
  const [head, body, sig] = (req.headers.authorization ?? '').replace('Bearer ', '').split('.');
  const jwt = JSON.parse(Buffer.from(body, 'base64url').toString());
  signedWell &&= jwt.bid === 'com.test.smash' && jwt.aud === 'appstoreconnect-v1' && verify('sha256', Buffer.from(`${head}.${body}`), { key: appleKey.publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url'));
  const [, env, id] = /^\/(production|sandbox)\/inApps\/v1\/transactions\/(\d+)$/.exec(req.url ?? '') ?? [];
  const one = sold.get(id);
  res.statusCode = down ? 500 : one?.env === env ? 200 : 404;
  res.end(res.statusCode === 200 ? JSON.stringify({ signedTransactionInfo: `e30.${Buffer.from(JSON.stringify(one!.t)).toString('base64url')}.x` }) : '{}');
});

async function main() {
  await new Promise<void>((r) => apple.listen(APPLE, '127.0.0.1', r));
  const { db, Timestamp } = await import('../src/firebase');
  const { pointsOf } = await import('../src/smashfestival/levels');
  const { orderKey, periodBefore, raceOf } = await import('../src/smashfestival/rules');
  const server = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'index.js')], { env, stdio: ['ignore', 'inherit', 'inherit'] });
  try {
    for (let i = 0; i < 50; i++) {
      if (await fetch(`http://127.0.0.1:${PORT}/health`).then((r) => r.ok, () => false)) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    const TR = '78.160.0.1';
    const US = '8.8.8.8';
    const join = async (name: string, ip: string, passed = 0) => {
      const deviceSecret = randomBytes(32).toString('hex');
      const r = await call('POST', '/auth/register', { deviceSecret, name, avatar: 'parrot', passed, locale: 'en-US' }, undefined, ip);
      assert.equal(r.status, 201, JSON.stringify(r.json));
      return { id: r.json.player.playerId as string, token: r.json.token as string, deviceSecret, player: r.json.player };
    };
    /** As if the last win had been long ago: the pace check lets the next ones in. */
    const rest = (id: string) => db.collection(PRE + 'players').doc(id).update({ passedAt: Timestamp.fromMillis(Date.now() - 86_400_000) });

    const a = await join('Ayşe', TR, 10);
    const b = await join('Bob', US);
    const c = await join('Can', TR);
    assert.equal(a.player.country, 'TR');
    assert.equal(b.player.country, 'US');
    ok('players join; the country comes from the address, not from the phone');

    assert.equal((await call('GET', '/me')).status, 401);
    const ads = await call('GET', '/config/ads/ios');
    assert.deepEqual([ads.status, ads.json.enabled, ads.json.interFrequency], [200, false, 120]);
    assert.equal((await call('GET', '/config/ads/windows')).status, 404);
    const ver = await call('GET', '/config/version/android');
    assert.deepEqual([ver.status, ver.json.enabled, ver.json.latest], [200, false, '']);
    assert.equal((await call('GET', '/config/version/windows')).status, 404);
    assert.equal((await call('GET', `http://127.0.0.1:${PORT}/api/v1/players/me`, undefined, a.token)).status, 401);
    const again = await call('POST', '/auth/token', { playerId: a.id, deviceSecret: a.deviceSecret });
    assert.equal(again.status, 200);
    assert.equal((await call('POST', '/auth/token', { playerId: a.id, deviceSecret: b.deviceSecret })).status, 401);
    ok('tokens: needed, not good for the other game, renewed only with the right secret');

    for (const p of [a, b, c]) await rest(p.id);
    const wa = await call('POST', '/wins', { passed: 25, firstTry: [11, 12, 25] }, a.token);
    let sum = 0;
    for (let n = 11; n <= 25; n++) sum += pointsOf(n);
    // 11 at x1, 12 at x10; 13 was lost before, so 14 would be at x10 but was lost too, and so on to 25, back at x10.
    const ducks = pointsOf(11) + pointsOf(12) * 10 + (sum - pointsOf(11) - pointsOf(12) - pointsOf(25)) + pointsOf(25) * 10;
    assert.deepEqual([wa.json.passed, wa.json.week, wa.json.month, wa.json.duck], [25, sum, sum, ducks], JSON.stringify(wa.json));
    const twice = await call('POST', '/wins', { passed: 25, firstTry: [11, 12, 25] }, a.token);
    assert.deepEqual([twice.json.passed, twice.json.week, twice.json.duck], [25, sum, ducks]);
    ok('points: plain 1, hard 2, super hard 3, the race times the multiplier; sent twice, counted once; levels from before do not count');

    await call('POST', '/wins', { passed: 25 }, b.token);
    await new Promise((r) => setTimeout(r, 20));
    await call('POST', '/wins', { passed: 25 }, c.token);
    const world = await call('GET', '/boards?kind=all&scope=world', undefined, c.token);
    assert.deepEqual(world.json.rows.map((r: any) => r.name), ['Ayşe', 'Bob', 'Can']);
    assert.equal(world.json.me.rank, 3);
    assert.equal(world.json.rows[2].me, true);
    ok('the same level: whoever got there first is above');
    const tr = await call('GET', '/boards?kind=week&scope=country', undefined, a.token);
    assert.deepEqual(tr.json.rows.map((r: any) => r.name), ['Can', 'Ayşe']);
    assert.equal(tr.json.country, 'TR');
    assert.ok(tr.json.endsInMs > 0);
    ok("a country's list has only its own, and this week's points only");

    const fast = await call('POST', '/wins', { passed: 900 }, c.token);
    assert.equal(fast.json.passed, 28);
    for (let i = 0; i < 2; i++) await call('POST', '/wins', { passed: 5000 }, c.token);
    await new Promise((r) => setTimeout(r, 10_500));
    const clean = await call('GET', '/boards?kind=all&scope=world', undefined, a.token);
    assert.deepEqual(clean.json.rows.map((r: any) => r.name), ['Ayşe', 'Bob']);
    ok('impossible claims are cut, and after three the player is off the boards');

    const me = await call('PATCH', '/me', { name: 'Ayşe Su', avatar: 'penguin' }, a.token);
    assert.equal(me.json.player.avatar, 'penguin');
    const renamed = await call('GET', '/boards?kind=month&scope=world', undefined, b.token);
    assert.ok(renamed.json.rows.some((r: any) => r.name === 'Ayşe Su' && r.avatar === 'penguin'));
    ok('a new name and picture show on the boards');

    // Last month's and last week's lists, as they would have been left.
    for (const kind of ['week', 'month'] as const) {
      const period = periodBefore(kind, Date.now()).id;
      const t = Date.now() - 40 * 86_400_000;
      for (const [p, pts, code] of [[a, 40, 'TR'], [b, 60, 'US']] as const) {
        const key = orderKey(pts, t);
        await db.collection(PRE + (kind === 'week' ? 'weekly' : 'monthly')).doc(`${period}_${p.id}`).set({ playerId: p.id, name: p.player.name, avatar: 'crab', country: code, points: pts, reachedAt: Timestamp.fromMillis(t), period, order: { [`${period}_world`]: key, [`${period}_${code}`]: key } });
      }
    }
    const home = await call('GET', '/me', undefined, a.token, TR);
    assert.deepEqual(home.json.prizes.map((p: any) => [p.kind, p.place, p.prize.coins]), [['week', 2, 150], ['month', 2, 600]]);
    const month = { kind: 'month', period: periodBefore('month', Date.now()).id };
    assert.equal((await call('POST', '/prizes/claim', { kind: 'month', period: '2020-01' }, a.token)).status, 409);
    const [x, y] = await Promise.all([call('POST', '/prizes/claim', month, a.token), call('POST', '/prizes/claim', month, a.token)]);
    assert.deepEqual([x.status, y.status].sort(), [200, 409]);
    const after = await call('GET', '/me', undefined, a.token, US);
    assert.equal(after.json.player.cups.second, 1);
    assert.equal(after.json.player.country, 'TR');
    assert.deepEqual(after.json.prizes.map((p: any) => p.kind), ['week']);
    ok('prizes of the ended week and month, each taken once; the cup stays; the country does not change');
    const champs = await call('GET', '/champions?scope=world', undefined, a.token);
    assert.deepEqual(champs.json.months[0].rows.map((r: any) => r.name), ['Bob', 'Ayşe']);
    ok('last month is among the champions');

    const duck = await call('GET', '/duck', undefined, a.token);
    assert.equal(duck.json.rows.length, 50);
    assert.equal(duck.json.rows.filter((r: any) => r.me).length, 1);
    assert.ok(duck.json.rows.some((r: any) => r.name === 'Bob'));
    assert.equal(duck.json.result, null);
    const late = await join('Late', US);
    const seen = await call('GET', '/duck', undefined, late.token);
    assert.equal(seen.json.rows.length, 50);
    assert.deepEqual(seen.json.rows[49], { rank: 50, name: 'Late', avatar: 'parrot', points: 0, me: true });
    ok('the Duck Race: fifty in a group, real players together; not joined yet, shown last');

    const old = String(Number(raceOf(Date.now()).id) - 1);
    await db.collection(PRE + 'duck_entries').doc(`${old}_${a.id}`).set({ race: old, playerId: a.id, group: `${old}_0`, points: 500_000, reachedAt: Timestamp.now(), name: 'Ayşe', avatar: 'crab' });
    await db.collection(PRE + 'players').doc(a.id).update({ duckWaiting: old });
    const res = await call('GET', '/duck', undefined, a.token);
    assert.deepEqual([res.json.result.place, res.json.result.points, res.json.result.prize.coins, res.json.result.rows.length], [1, 500_000, 2000, 50]);
    assert.equal((await call('POST', '/duck/claim', { race: old }, a.token)).status, 200);
    assert.equal((await call('POST', '/duck/claim', { race: old }, a.token)).status, 409);
    assert.equal((await call('GET', '/duck', undefined, a.token)).json.rows.find((r: any) => r.me).points, ducks);
    ok('an ended race: its result waits, its prize is taken once, the new race goes on');

    const deniz = await join('Deniz', US, 10);
    await rest(deniz.id);
    await db.collection(PRE + 'players').doc(deniz.id).update({ duckRace: old, duckStep: 3 });
    const fresh = await call('POST', '/wins', { passed: 12, firstTry: [11, 12] }, deniz.token);
    assert.equal(fresh.json.duck, pointsOf(11) + pointsOf(12) * 10, JSON.stringify(fresh.json));
    ok('a new race begins at x1, whatever the last one ended with');

    /** A receipt as Unity hands it over, signed as Google signs it. */
    const receipt = (productId: string, token: string, more: Record<string, unknown> = {}, forged = false) => {
      const json = JSON.stringify({ orderId: `GPA.${token}`, packageName: 'com.blocks.boom', productId, purchaseTime: Date.now(), purchaseState: 0, purchaseToken: token, quantity: 1, acknowledged: false, ...more });
      const signature = createSign('sha1').update(json).sign(play.privateKey, 'base64');
      return { productId, receipt: JSON.stringify({ Store: 'GooglePlay', TransactionID: token, Payload: JSON.stringify({ json: forged ? json.replace('coins_1000', 'coins_100000') : json, signature }) }) };
    };
    const buy = async (r: unknown, token: string) => {
      const got = await call('POST', '/purchases/verify', r, token);
      return [got.status, got.json.status, got.json.grant, got.json.reason];
    };
    assert.equal((await call('POST', '/purchases/verify', receipt('coins_1000', 't0'))).status, 401);
    const first = await call('POST', '/purchases/verify', receipt('pack_medium', 't1'), a.token);
    assert.deepEqual([first.json.status, first.json.grant, first.json.verifiedBy, first.json.contents.coins, first.json.contents.wand], ['granted', true, 'signature', 10000, 4], JSON.stringify(first.json));
    assert.deepEqual(await buy(receipt('pack_medium', 't1'), a.token), [200, 'already_granted', true, undefined]);
    assert.deepEqual(await buy(receipt('pack_medium', 't1'), b.token), [200, 'rejected', false, 'already_used']);
    const same = await Promise.all([1, 2, 3].map(() => buy(receipt('coins_5000', 't2'), a.token)));
    assert.deepEqual(same.map((s) => s[1]).sort(), ['already_granted', 'already_granted', 'granted']);
    ok('a purchase: given once, the same answer when asked again, to nobody else');
    assert.deepEqual(await buy(receipt('coins_1000', 't3', {}, true), a.token), [200, 'rejected', false, 'bad_signature']);
    assert.deepEqual(await buy(receipt('coins_1000', 't4', { packageName: 'com.puzzle.blockescape' }), a.token), [200, 'rejected', false, 'wrong_package']);
    assert.deepEqual(await buy(receipt('coins_1000', 't5', { purchaseState: 4 }), a.token), [200, 'pending', false, undefined]);
    assert.deepEqual(await buy(receipt('coins_1000', 't5'), a.token), [200, 'granted', true, undefined]);
    assert.equal((await call('POST', '/purchases/verify', receipt('stars_1000', 't6'), a.token)).status, 400);
    assert.equal((await call('POST', '/purchases/verify', { receipt: 'this is not a receipt at all' }, a.token)).status, 400);
    ok('forged, of another app, unknown: refused; a slow payment waits, then is given');
    assert.deepEqual(await buy(receipt('remove_ads', 't7'), a.token), [200, 'granted', true, undefined]);
    assert.deepEqual(await buy(receipt('remove_ads', 't7'), b.token), [200, 'already_granted', true, undefined]);
    const buyer = (await db.collection(PRE + 'players').doc(a.id).get()).data()!;
    assert.deepEqual([buyer.purchaseCount, buyer.noAds, buyer.lastPurchaseProduct], [4, true, 'remove_ads']);
    assert.equal((await db.collection(PRE + 'players').doc(b.id).get()).get('noAds'), true);
    ok('Remove Ads comes along to a new install; the player keeps count of the purchases');

    /** Sold on the App Store: what Apple will say about it. */
    const sell = (id: string, productId: string, more: Record<string, unknown> = {}, env = 'production') => {
      sold.set(id, { env, t: { transactionId: id, originalTransactionId: id, bundleId: 'com.test.smash', productId: `com.blocks.boom.${productId}`, purchaseDate: Date.now(), environment: env === 'production' ? 'Production' : 'Sandbox', ...more } });
      return id;
    };
    const ios = async (transactionId: string, token: string) => {
      const got = await call('POST', '/purchases/ios/verify', { transactionId }, token);
      return [got.status, got.json.status, got.json.grant, got.json.reason];
    };
    assert.equal((await call('POST', '/purchases/ios/verify', { transactionId: '100' })).status, 401);
    const iosFirst = await call('POST', '/purchases/ios/verify', { transactionId: sell('101', 'pack_medium') }, a.token);
    assert.deepEqual([iosFirst.json.status, iosFirst.json.environment, iosFirst.json.contents.id, iosFirst.json.contents.giant], ['granted', 'production', 'pack_medium', 3], JSON.stringify(iosFirst.json));
    assert.deepEqual(await ios('101', a.token), [200, 'already_granted', true, undefined]);
    assert.deepEqual(await ios('101', b.token), [200, 'rejected', false, 'already_used']);
    sell('102', 'coins_5000', {}, 'sandbox');
    assert.deepEqual((await Promise.all([1, 2, 3].map(() => ios('102', a.token)))).map((x2) => x2[1]).sort(), ['already_granted', 'already_granted', 'granted']);
    assert.deepEqual(await ios('999', a.token), [200, 'rejected', false, 'apple_unknown_transaction']);
    assert.deepEqual(await ios(sell('103', 'coins_1000', { bundleId: 'com.puzzle.royalsmash' }), a.token), [200, 'rejected', false, 'wrong_bundle']);
    assert.equal((await ios(sell('104', 'coins_1000', { productId: 'coins_1000' }), a.token))[0], 400);
    assert.equal((await ios('not-a-number', a.token))[0], 400);
    assert.deepEqual(await ios(sell('105', 'coins_1000', { revocationDate: Date.now() }), a.token), [200, 'rejected', false, 'refunded']);
    sell('101', 'pack_medium', { revocationDate: Date.now() });
    assert.deepEqual(await ios('101', a.token), [200, 'rejected', false, 'refunded']);
    down = true;
    assert.equal((await ios(sell('106', 'coins_1000'), a.token))[0], 503);
    down = false;
    assert.deepEqual(await ios('106', a.token), [200, 'granted', true, undefined]);
    ok('App Store: given once, nothing for a forged, foreign or refunded one; Apple away: asked again later');
    assert.deepEqual(await ios(sell('107', 'remove_ads'), c.token), [200, 'granted', true, undefined]);
    assert.deepEqual(await ios(sell('108', 'remove_ads', { originalTransactionId: '107' }), a.token), [200, 'already_granted', true, undefined]);
    const iosDocs = await db.collection(PRE + 'purchases_ios').get();
    assert.equal(iosDocs.size, 5);
    assert.equal((await db.collection(PRE + 'purchases').get()).docs.some((d) => d.get('apple')), false);
    assert.ok(signedWell);
    ok('App Store: a restored Remove Ads comes along; all in a collection of its own');

    // Accounts: a list of its own country, so nothing read before is in the way.
    const DE = '91.0.0.1';
    const d = await join('Dora', DE, 100);
    assert.equal(d.player.country, 'DE');
    for (let from = 0; from < 1200; from += 400) {
      const batch = db.batch();
      for (let i = from; i < from + 400; i++) batch.set(db.collection(PRE + 'leaderboard').doc(`seed${i}`), { playerId: `seed${i}`, name: `S${i}`, avatar: 'crab', country: 'DE', points: 2000 - i, order: { DE: orderKey(2000 - i, Date.now()) } });
      await batch.commit();
    }
    const low = (await call('GET', '/boards?kind=all&scope=country', undefined, d.token)).json;
    assert.deepEqual([low.rows.length, low.rows[999].rank, low.rows.some((r: any) => r.me), low.me.rank, low.me.points], [1000, 1000, false, 1201, 100]);
    await db.collection(PRE + 'players').doc(d.id).update({ passed: 1490 });
    await rest(d.id);
    assert.equal((await call('POST', '/wins', { passed: 1500, firstTry: [] }, d.token)).json.passed, 1500);
    await new Promise((r) => setTimeout(r, 200));
    const high = (await call('GET', '/boards?kind=all&scope=country', undefined, d.token)).json;
    const mine = high.rows.find((r: any) => r.me);
    assert.deepEqual([high.rows.length, mine.rank, high.me.rank, mine.points, high.rows[mine.rank].points], [1000, 502, 502, 1500, 1499]);
    assert.ok(high.rows.every((r: any, i: number) => r.rank === i + 1 && (i === 0 || high.rows[i - 1].points >= r.points)));
    for (let i = 0; i < 60; i++) await db.collection(PRE + 'weekly').doc(`w${i}`).set({ playerId: `w${i}`, name: 'W', avatar: 'crab', country: 'DE', points: 5000 + i, order: { [`${new Date(Date.now() - ((new Date().getUTCDay() + 6) % 7) * 86_400_000).toISOString().slice(0, 10)}_DE`]: 5000 + i } });
    assert.equal((await call('GET', '/boards?kind=week&scope=country', undefined, d.token)).json.rows.length, 50);
    ok('the lasting list shows a thousand, the player in their place at once; the week still fifty');

    const made = await call('POST', '/me/account', { username: 'Dora_99', password: 'secret1' }, d.token);
    assert.deepEqual([made.status, made.json.player.username, made.json.player.name, made.json.player.passwordHash], [200, 'Dora_99', 'Dora_99', undefined], JSON.stringify(made.json));
    assert.equal((await call('POST', '/me/account', { username: 'Other', password: 'secret1' }, d.token)).json.error, 'account_exists');
    assert.equal((await call('POST', '/me/account', { username: 'dora_99', password: 'secret1' }, a.token)).json.error, 'username_taken');
    assert.equal((await call('POST', '/me/account', { username: 'a b', password: 'secret1' }, a.token)).status, 400);
    assert.equal((await call('POST', '/me/account', { username: 'Ayse', password: '123' }, a.token)).status, 400);
    assert.equal((await call('PATCH', '/me', { name: 'Elsewhere', avatar: 'crab' }, d.token)).json.player.name, 'Dora_99');
    const stored = (await db.collection(PRE + 'players').doc(d.id).get()).data()!;
    assert.ok(stored.passwordHash.startsWith('scrypt$') && !JSON.stringify(stored).includes('secret1'));
    ok('an account: the username once and for good, unique whatever its case, the password only as a hash');

    const keys = { bs_level: '1501', bs_coins: '1234', bs_rockets: '4', bs_power_wand: '2', bs_player_name: 'Döra "x"' };
    assert.equal((await call('GET', '/me/save', undefined, d.token)).json.save, null);
    assert.equal((await call('PUT', '/me/save', { rev: 3, keys }, d.token)).json.rev, 3);
    const staleSave = await call('PUT', '/me/save', { rev: 3, keys }, d.token);
    assert.deepEqual([staleSave.status, staleSave.json.error, staleSave.json.details.rev], [409, 'stale_save', 3]);
    assert.equal((await call('PUT', '/me/save', { rev: 4, keys: { other: '1' } }, d.token)).status, 400);
    const kept = (await db.collection(PRE + 'saves').doc(d.id).get()).data()!;
    assert.deepEqual([kept.level, kept.coins, kept.boosters], [1501, 1234, { rocket: 4, wand: 2, giant: 0, unlimited: 0 }]);
    ok('the save: kept whole, an older one refused');

    const phone2 = randomBytes(32).toString('hex');
    assert.equal((await call('POST', '/auth/recover', { username: 'Dora_99', password: 'wrong', deviceSecret: phone2 })).json.error, 'invalid_credentials');
    assert.equal((await call('POST', '/auth/recover', { username: 'nobody', password: 'wrong', deviceSecret: phone2 })).json.error, 'invalid_credentials');
    const back = await call('POST', '/auth/recover', { username: 'DORA_99', password: 'secret1', deviceSecret: phone2 });
    assert.deepEqual([back.status, back.json.player.playerId, back.json.player.passed, back.json.save], [200, d.id, 1500, { rev: 3, keys }], JSON.stringify(back.json));
    assert.deepEqual([(await call('GET', '/me', undefined, d.token)).json.error, (await call('POST', '/auth/token', { playerId: d.id, deviceSecret: d.deviceSecret })).json.error], ['session_replaced', 'session_replaced']);
    assert.equal((await call('PUT', '/me/save', { rev: 4, keys }, back.json.token)).status, 200);
    const renewed = await call('POST', '/auth/token', { playerId: d.id, deviceSecret: phone2 });
    assert.equal((await call('GET', '/me', undefined, renewed.json.token)).json.player.username, 'Dora_99');
    ok('opened on another phone: the save comes back, the old phone is told it moved');

    for (let i = 0; i < 5; i++) await call('POST', '/auth/recover', { username: 'Dora_99', password: 'guess', deviceSecret: phone2 });
    assert.equal((await call('POST', '/auth/recover', { username: 'Dora_99', password: 'secret1', deviceSecret: phone2 })).json.error, 'account_locked');
    await db.collection(PRE + 'players').doc(d.id).update({ lockedUntil: null });
    ok('five wrong passwords close it for a while');

    assert.equal((await call('DELETE', '/me', undefined, renewed.json.token)).json.deleted, true);
    for (const c2 of ['players', 'leaderboard', 'weekly', 'monthly', 'duck_entries', 'prizes', 'saves', 'usernames']) {
      const left = (await db.collection(PRE + c2).get()).docs.filter((x2) => x2.id.includes(d.id) || x2.get('playerId') === d.id);
      assert.equal(left.length, 0, c2);
    }
    assert.equal((await call('GET', '/me', undefined, renewed.json.token)).json.error, 'player_not_found');
    const e = await join('Eve', DE);
    assert.equal((await call('POST', '/me/account', { username: 'Dora_99', password: 'secret2' }, e.token)).status, 200);
    const page = async (password: string) => {
      const r = await fetch(`${API}/account/delete`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ username: 'Dora_99', password }) });
      return [r.status, (await r.text()).includes('is deleted')];
    };
    assert.ok((await (await fetch(`${API}/account/delete`)).text()).includes('Delete your Smash Festival account'));
    assert.deepEqual([await page('no'), await page('secret2')], [[401, false], [200, true]]);
    assert.equal((await db.collection(PRE + 'players').doc(e.id).get()).exists, false);
    ok('deleted for good from the game and from the web page, the username free again');

    assert.equal((await call('POST', '/wins', { passed: 'x' }, a.token)).status, 400);
    assert.equal((await call('GET', '/nothing', undefined, a.token)).status, 404);
    await new Promise((r) => setTimeout(r, 5000));
    const names = (await db.listCollections()).map((x2) => x2.id);
    // The other game has only its log: the server's start, and the one call step 2 made to it on purpose.
    assert.deepEqual(names.filter((n) => n.startsWith(KPRE)), [`${KPRE}logs`]);
    const theirs = (await db.collection(`${KPRE}logs`).get()).docs.map((d) => `${d.get('name')} ${d.get('path')}`);
    assert.deepEqual(theirs.sort(), ['GET /api/v1/players/me /api/v1/players/me', 'server_started null']);
    console.log('    ', names.filter((n) => n.startsWith(PRE)).map((n) => n.replace(/^e2e\d+_/, '')).join(', '));
    ok("its own collections, nothing in the other game's");
    console.log('\nAll good.');
  } finally {
    server.kill('SIGTERM');
    apple.close();
  }
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
