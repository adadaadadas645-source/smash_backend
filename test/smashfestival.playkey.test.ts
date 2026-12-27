import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pickServiceAccountKey } from '../src/smashfestival/playKey';

const GOOD = JSON.stringify({ type: 'service_account', client_email: 'x@y.iam.gserviceaccount.com', private_key: 'k' });

test('play key: a value that is not JSON (a file name) is passed over for the next one', () => {
  assert.deepEqual(pickServiceAccountKey([['A', 'firebase-adminsdk-fbsvc.json'], ['B', undefined], ['C', GOOD]]), { key: GOOD, skipped: ['A'] });
});

test('play key: JSON without client_email/private_key is passed over too', () => {
  assert.deepEqual(pickServiceAccountKey([['A', '{"a":1}'], ['B', GOOD]]), { key: GOOD, skipped: ['A'] });
});

test('play key: the first good one wins, and none good is null', () => {
  const other = JSON.stringify({ client_email: 'z@y', private_key: 'q' });
  assert.equal(pickServiceAccountKey([['A', other], ['B', GOOD]]).key, other);
  assert.deepEqual(pickServiceAccountKey([['A', ''], ['B', 'nope'], ['C', null]]), { key: null, skipped: ['B'] });
});
