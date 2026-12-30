import assert from 'node:assert/strict';
import { test } from 'node:test';
import { baseFile, baseSpread, hasModel, ownFile } from '../src/smashfestival/levelBase';
import { bulkBody, isEmpty, levelList, merged, newOrder, orderBody, patchBody } from '../src/smashfestival/levelPatchRules';
import { census, LevelError, resolve } from '../src/smashfestival/levelResolve';

test('level patches: the game\'s own files are all there, unchanged', () => {
  const l1 = baseFile(1);
  assert.equal(l1.stages.length, 1);
  assert.ok(l1.stages[0].objects.length > 0);
  assert.equal(baseFile(257).moveCount, 26);
  assert.throws(() => baseFile(1001));
  assert.ok(hasModel(51, 1, 1, 1) && !hasModel(51, 1, 1, 2) && hasModel(61, 1, 1, 8));
  assert.equal(ownFile(15), 15);
  assert.ok(ownFile(1001) >= 1 && ownFile(1001) <= 1000);
  assert.deepEqual(baseSpread(20), { slide: true, spin: false, lift: false, wagon: false, added: true, obstacle: 'none', obstacle2: 'none' });
  assert.equal(baseSpread(34).obstacle, 'shield');
  // A copy: changing it changes nothing for the next.
  l1.moveCount = 99;
  assert.notEqual(baseFile(1).moveCount, 99);
});

test('level patches: level lists', () => {
  assert.deepEqual(levelList.parse('300-303, 310 301'), [300, 301, 302, 303, 310]);
  assert.deepEqual(levelList.parse([5, 3, 5]), [3, 5]);
  assert.deepEqual(levelList.parse(1500), [1500]);
  for (const bad of ['', 'abc', '10-5', '1-2000', 0]) assert.equal(levelList.safeParse(bad).success, false, String(bad));
});

test('level patches: TNT in the middle, the same every time', () => {
  const ops = patchBody.parse({ ops: [{ op: 'convert', count: 4, to: 51 }] }).ops ?? [];
  const a = resolve(300, ops, null);
  const b = resolve(300, ops, null);
  assert.deepEqual(a.level, b.level);
  const own = baseFile(300).stages[0].objects;
  const now = a.level.stages[0].objects;
  assert.equal(now.length, own.length);
  const changed = now.filter((p, i) => p.type !== own[i].type);
  assert.equal(changed.length, 4);
  assert.ok(changed.every((p) => p.type === 51 && p.size.x === 1 && p.size.y === 1 && p.size.z === 1));
  assert.equal(census(a.level)['TNT (51)'], 4);
  assert.equal(a.level.levelIndex, 300);
});

test('level patches: every step', () => {
  const ops = patchBody.parse({ ops: [
    { op: 'set_type', idx: [0, 1], type: 61 },
    { op: 'remove', idx: [2] },
    { op: 'add', type: 51, pos: { x: 0, y: 3, z: 0 } },
    { op: 'move', idx: 0, pos: { x: 1, y: 1, z: 1 } },
    { op: 'shift', tableId: 0, by: { x: 0, y: 0.5, z: 0 } },
    { op: 'set_moves', moveCount: 40 },
    { op: 'set_difficulty', difficulty: 2 },
    { op: 'table', tableId: 0, set: { movH: true, movHMin: -2, movHMax: 2, movSpdH: 1 } },
    { op: 'blockers', blockers: [] },
    { op: 'set_type', idx: [399], type: 21 },
  ] }).ops ?? [];
  const own = baseFile(1);
  const r = resolve(1, ops, null);
  const s = r.level.stages[0];
  assert.equal(s.objects.length, own.stages[0].objects.length);
  assert.equal(s.objects[0].type, 61);
  assert.deepEqual(s.objects[0].pos, { x: 1, y: 1.5, z: 1 });
  assert.equal(s.objects.at(-1)?.type, 51);
  assert.equal(r.level.moveCount, 40);
  assert.equal(r.level.difficulty, 2);
  assert.equal(s.tables[0].movH, true);
  assert.equal(r.notes.length, 1, 'the piece past the end is told, not an error');
});

test('level patches: a level left unplayable is refused', () => {
  const all = baseFile(5).stages[0].objects.map((_, i) => i);
  assert.throws(() => resolve(5, patchBody.parse({ ops: [{ op: 'remove', idx: all }] }).ops ?? [], null), LevelError);
  assert.throws(() => resolve(5, patchBody.parse({ ops: [{ op: 'set_type', idx: all, type: 51 }] }).ops ?? [], null), LevelError);
  assert.throws(() => resolve(5, patchBody.parse({ ops: [{ op: 'remove_table', tableId: 0 }] }).ops ?? [], null), LevelError);
  assert.equal(patchBody.safeParse({ ops: [{ op: 'set_type', idx: [0], type: 99 }] }).success, false, 'unknown piece');
  assert.equal(patchBody.safeParse({ json: '{"moveCount":5}' }).success, false, 'not a level');
  assert.equal(patchBody.safeParse({ json: JSON.stringify(baseFile(7)) }).success, true);
});

test('level patches: append keeps what was there', () => {
  const was = merged(null, patchBody.parse({ ops: [{ op: 'set_moves', moveCount: 20 }], spread: { slide: true }, test: true }), 'set', 9, 1);
  const next = merged(was, patchBody.parse({ ops: [{ op: 'set_difficulty', difficulty: 1 }] }), 'append', 9, 2);
  assert.equal(next.ops.length, 2);
  assert.equal(next.spread?.slide, true);
  assert.equal(next.version, 2);
  const cleared = merged(was, patchBody.parse({ spread: null }), 'set', 9, 3);
  assert.ok(isEmpty(cleared));
  assert.equal(bulkBody.parse({ levels: '1-3', ops: [] }).mode, 'set');
});

test('level patches: the order', () => {
  const o1 = newOrder({}, orderBody.parse({ map: { 50: 120 } }));
  assert.deepEqual(o1, { 50: 120 });
  const o2 = newOrder(o1, orderBody.parse({ swap: [[50, 51]] }));
  assert.deepEqual(o2, { 50: 51, 51: 120 });
  const o3 = newOrder(o2, orderBody.parse({ map: { 50: 50 } }));
  assert.deepEqual(o3, { 51: 120 });
  assert.deepEqual(newOrder(o3, orderBody.parse({ mode: 'replace' })), {});
  assert.deepEqual(newOrder({}, orderBody.parse({ swap: [[10, 11], [10, 11]] })), {}, 'swapped twice: as it was');
});

test('level patches: table motion in plain terms, and only some obstacle fields changed', () => {
  const b = patchBody.parse({
    spreadPatch: { obstacle: 'hammer', spin: true },
    ops: [{ op: 'table_motion', spin: { on: true, speed: -30 } }, { op: 'table_motion', tableId: 0, slide: { on: true, half: 2 } }],
  });
  // Each level keeps its own table movement; only the asked fields change.
  const m = merged(null, b, 'append', 257, 1, baseSpread);
  assert.deepEqual(m.spread, { ...baseSpread(257), obstacle: 'hammer', spin: true });
  const { level } = resolve(257, m.ops, null);
  const t0 = level.stages[0].tables[0] as Record<string, unknown> & { pos: { x: number } };
  assert.equal(t0.doRot, true);
  assert.equal(t0.rotSpd, -30);
  assert.equal(t0.movH, true);
  assert.equal(t0.movHMin, t0.pos.x - 2);
  assert.equal(t0.movV, false, 'a table slides or rises, never both');
  assert.ok(level.stages[0].tables.every((t) => t.doRot === true), 'no tableId: every table');
  // A patch given whole replaces, a part merges onto what the patch had.
  const was = merged(null, patchBody.parse({ spread: { slide: true, obstacle: 'mace' } }), 'set', 5, 1, baseSpread);
  const next = merged(was, patchBody.parse({ spreadPatch: { obstacle2: 'gears' } }), 'append', 5, 2, baseSpread);
  assert.equal(next.spread?.obstacle, 'mace');
  assert.equal(next.spread?.obstacle2, 'gears');
  assert.equal(next.spread?.slide, true);
  assert.equal(patchBody.safeParse({ ops: [{ op: 'table_motion', lift: { on: true, height: 9 } }] }).success, false, 'the game rises 3.1 at most');
});
