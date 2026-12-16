/**
 * Smash Festival against the Firestore emulator (firebase emulators:start --only firestore --project demo-kingdom):
 * players, boards, prizes of ended periods, the Duck Race, and that nothing of it reaches the other game's data.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import path from 'node:path';

const PORT = 4978;
const API = `http://127.0.0.1:${PORT}/api/v1/smash-festival`;
const PRE = `e2e${Date.now()}_smash_festival_`;
const KPRE = `e2e${Date.now()}_kingdom_`;
const env = {
  ...process.env, NODE_ENV: 'test', PORT: String(PORT), LOG_LEVEL: 'error',
  FIRESTORE_EMULATOR_HOST: process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8085', FIREBASE_PROJECT_ID: 'demo-kingdom', FIREBASE_SERVICE_ACCOUNT_KEY: '',
  JWT_SECRET: randomBytes(32).toString('hex'), DEVICE_SECRET_PEPPER: randomBytes(16).toString('hex'), SMASH_FESTIVAL_PREFIX: PRE, COLLECTION_PREFIX: KPRE,
};
Object.assign(process.env, env);

let step = 0;
const ok = (name: string) => console.log(`  ✓ ${++step}. ${name}`);

async function call(method: string, p: string, body?: unknown, token?: string, ip?: string) {
  const res = await fetch((p.startsWith('http') ? '' : API) + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(ip ? { 'cf-connecting-ip': ip } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, json: (await res.json()) as any };
}

async function main() {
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
    assert.equal((await call('GET', `http://127.0.0.1:${PORT}/api/v1/players/me`, undefined, a.token)).status, 401);
    const again = await call('POST', '/auth/token', { playerId: a.id, deviceSecret: a.deviceSecret });
    assert.equal(again.status, 200);
    assert.equal((await call('POST', '/auth/token', { playerId: a.id, deviceSecret: b.deviceSecret })).status, 401);
    ok('tokens: needed, not good for the other game, renewed only with the right secret');

    for (const p of [a, b, c]) await rest(p.id);
    const wa = await call('POST', '/wins', { passed: 25, firstTry: [11, 12, 25] }, a.token);
    let sum = 0;
    for (let n = 11; n <= 25; n++) sum += pointsOf(n);
    assert.deepEqual([wa.json.passed, wa.json.week, wa.json.month, wa.json.duck], [25, sum, sum, sum + 3], JSON.stringify(wa.json));
    const twice = await call('POST', '/wins', { passed: 25, firstTry: [11, 12, 25] }, a.token);
    assert.deepEqual([twice.json.passed, twice.json.week, twice.json.duck], [25, sum, sum + 3]);
    ok('points: plain 1, hard 2, super hard 3, a first try +1; sent twice, counted once; levels from before do not count');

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
    assert.deepEqual(home.json.prizes.map((p: any) => [p.kind, p.place, p.prize.coins]), [['week', 2, 1000], ['month', 2, 3000]]);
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
    await db.collection(PRE + 'duck_entries').doc(`${old}_${a.id}`).set({ race: old, playerId: a.id, group: `${old}_0`, points: 500, reachedAt: Timestamp.now(), name: 'Ayşe', avatar: 'crab' });
    await db.collection(PRE + 'players').doc(a.id).update({ duckWaiting: old });
    const res = await call('GET', '/duck', undefined, a.token);
    assert.deepEqual([res.json.result.place, res.json.result.points, res.json.result.prize.coins, res.json.result.rows.length], [1, 500, 2000, 50]);
    assert.equal((await call('POST', '/duck/claim', { race: old }, a.token)).status, 200);
    assert.equal((await call('POST', '/duck/claim', { race: old }, a.token)).status, 409);
    assert.equal((await call('GET', '/duck', undefined, a.token)).json.rows.find((r: any) => r.me).points, sum + 3);
    ok('an ended race: its result waits, its prize is taken once, the new race goes on');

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
  }
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
