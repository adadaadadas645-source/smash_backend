import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_LIST, pushSendSchema, pushTokenSchema, splitNames, targetOf } from '../src/smashfestival/pushRules';

const TOKEN = 'a'.repeat(64);

test('push: a phone token is an iPhone (sandbox or production) or an Android (fcm) one', () => {
  assert.ok(pushTokenSchema.safeParse({ token: TOKEN, env: 'production' }).success);
  assert.ok(pushTokenSchema.safeParse({ token: 'fcm:' + 'b'.repeat(140), env: 'fcm' }).success);
  assert.equal(pushTokenSchema.safeParse({ token: 'short', env: 'fcm' }).success, false);
  assert.equal(pushTokenSchema.safeParse({ token: TOKEN, env: 'web' }).success, false);
  assert.equal(targetOf('p_x', undefined), null);
  assert.deepEqual(targetOf('p_x', { token: TOKEN, env: 'sandbox', at: 1 }), { playerId: 'p_x', token: TOKEN, env: 'sandbox' });
});

test('push: to everyone, or to players by id or username, at most 100', () => {
  assert.ok(pushSendSchema.safeParse({ to: 'all', title: 'Hi', body: 'There' }).success);
  const p = pushSendSchema.parse({ to: 'players', players: 'p_clI_1oYwx4MZSiE4-tFG, Cey\nCey', title: 'Hi', body: 'There', dry: 'on' });
  assert.deepEqual(p.players, ['p_clI_1oYwx4MZSiE4-tFG', 'Cey']);
  assert.equal(p.dry, true);
  assert.equal(pushSendSchema.safeParse({ to: 'players', players: '', title: 'Hi', body: 'There' }).success, false);
  assert.equal(pushSendSchema.safeParse({ to: 'players', players: Array.from({ length: MAX_LIST + 1 }, (_, i) => `u${i}`), title: 'Hi', body: 'x' }).success, false);
  assert.ok(pushSendSchema.safeParse({ to: 'players', players: Array.from({ length: MAX_LIST }, (_, i) => `u${i}`), title: 'Hi', body: 'x' }).success);
  assert.equal(pushSendSchema.safeParse({ to: 'all', title: '', body: 'x' }).success, false);
  assert.deepEqual(splitNames(['p_clI_1oYwx4MZSiE4-tFG', 'Cey', 'p_']), { ids: ['p_clI_1oYwx4MZSiE4-tFG'], usernames: ['Cey', 'p_'] });
});
