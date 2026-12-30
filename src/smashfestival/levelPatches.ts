import { createHash } from 'crypto';
import { db } from '../firebase';
import { usernameKey } from '../services/accountService';
import { logger } from '../utils/logger';
import { errorInfo } from '../utils/safeLog';
import { baseFile, baseSpread, ownFile, type LevelFile } from './levelBase';
import { FILES, isEmpty, merged, newOrder, type LevelSpread, type orderBody, type PatchBody, type StoredPatch } from './levelPatchRules';
import { census, LevelError, resolve } from './levelResolve';
import { splitNames } from './pushRules';
import { sf, sfLog } from './store';
import type { z } from 'zod';

/**
 * The owner's changes to the levels (levelPatchRules.ts), kept in Firestore, worked out here into whole level files
 * (levelResolve.ts) and handed to the game (GET /config/level-patches, Scripts/BSLevelPatches.cs).
 *
 * The game asks often (opening, coming back, the home screen every half minute) with the label of what it has; the
 * label is a hash of everything it would get, so a change is seen at its next ask and an unchanged answer is a few bytes.
 * A level a player is in the middle of is never changed under them: the game takes a new file at the next level start.
 * Every change is written to the history first, and can be rolled back one by one or as the whole batch it came in.
 */
export interface PatchSettings { enabled: boolean; testers: string[]; order: Record<string, number>; next: number }
export interface PatchDoc extends StoredPatch { resolved: string | null; notes: string[]; at: number }

const CACHE_MS = 10_000;
let cache: { at: number; settings: PatchSettings; patches: Map<number, PatchDoc> } | null = null;

const settingsDoc = () => sf.config().doc('level_patches');

function settingsOf(d: FirebaseFirestore.DocumentData | undefined): PatchSettings {
  const order: Record<string, number> = {};
  for (const [k, v] of Object.entries((d?.order as Record<string, unknown>) ?? {})) {
    if (/^\d{1,6}$/.test(k) && Number.isInteger(v) && (v as number) >= 1 && (v as number) <= FILES) order[k] = v as number;
  }
  return {
    enabled: d?.enabled !== false,
    testers: Array.isArray(d?.testers) ? (d?.testers as unknown[]).filter((t): t is string => typeof t === 'string') : [],
    order,
    next: typeof d?.next === 'number' ? d.next : 0,
  };
}

/** Forgotten after every change, so the very next ask sees it. */
export const forgetPatches = () => { cache = null; };

async function state(): Promise<{ settings: PatchSettings; patches: Map<number, PatchDoc> }> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache;
  const [conf, snap] = await Promise.all([settingsDoc().get(), sf.levelPatches().get()]);
  const patches = new Map<number, PatchDoc>();
  for (const d of snap.docs) {
    const file = Number(d.id);
    if (Number.isInteger(file) && file >= 1 && file <= FILES) patches.set(file, d.data() as PatchDoc);
  }
  cache = { at: Date.now(), settings: settingsOf(conf.data()), patches };
  return cache;
}

// ---------------------------------------------------------------- what the game gets

export interface ManifestFile { f: number; v: number; j: boolean; hasSpread: boolean; spread: LevelSpread | null; test: boolean }
export interface Manifest { label: string; enabled: boolean; order: { slot: number; file: number }[]; files: ManifestFile[] }

/** Everything the game needs to know, for a tester with the test-only changes too. */
export async function sfLevelManifest(tester: boolean): Promise<Manifest> {
  try {
    const { settings, patches } = await state();
    const files: ManifestFile[] = [];
    if (settings.enabled) {
      for (const p of [...patches.values()].sort((a, b) => a.file - b.file)) {
        if (p.test && !tester) continue;
        files.push({ f: p.file, v: p.version, j: !!p.resolved, hasSpread: !!p.spread, spread: p.spread ?? null, test: p.test });
      }
    }
    const order = settings.enabled ? Object.entries(settings.order).map(([slot, file]) => ({ slot: Number(slot), file })).sort((a, b) => a.slot - b.slot) : [];
    const label = createHash('sha1').update(JSON.stringify([settings.enabled, order, files])).digest('base64url').slice(0, 16);
    return { label, enabled: settings.enabled, order, files };
  } catch (err) {
    logger.warn({ err: errorInfo(err) }, 'smash-festival: level patches not read');
    // The game keeps what it has when the label is empty.
    return { label: '', enabled: true, order: [], files: [] };
  }
}

/** The worked-out files the game asked for (at most 40), only those it may see. */
export async function sfLevelFiles(ids: number[], tester: boolean): Promise<{ f: number; v: number; json: string }[]> {
  const { settings, patches } = await state();
  if (!settings.enabled) return [];
  const out: { f: number; v: number; json: string }[] = [];
  for (const id of ids.slice(0, 40)) {
    const p = patches.get(id);
    if (p?.resolved && (!p.test || tester)) out.push({ f: id, v: p.version, json: p.resolved });
  }
  return out;
}

export async function isTester(playerId: string | undefined): Promise<boolean> {
  if (!playerId) return false;
  return (await state()).settings.testers.includes(playerId);
}

// ---------------------------------------------------------------- the owner's changes

type History = { kind: 'patch' | 'order' | 'testers' | 'enabled' | 'rollback'; file?: number; before: unknown; after: unknown; note: string };

async function reserve(count: number): Promise<number> {
  return db.runTransaction(async (tx) => {
    const s = settingsOf((await tx.get(settingsDoc())).data());
    tx.set(settingsDoc(), { next: s.next + count }, { merge: true });
    return s.next + 1;
  });
}

const plain = (p: PatchDoc | StoredPatch | null | undefined): StoredPatch | null =>
  p ? { file: p.file, ops: p.ops, spread: p.spread ?? null, json: p.json ?? null, test: !!p.test, note: p.note ?? '', version: p.version } : null;

export interface Change { file: number; notes: string[]; removed?: boolean; pieces?: Record<string, number> }

/**
 * Writes the patches (each one checked first: one level that cannot be played and nothing at all is written), the
 * history of each in the same batch. `make` gives each file's new patch from its old one, null to take it away.
 */
async function writePatches(files: number[], note: string, make: (file: number, was: StoredPatch | null, version: number) => StoredPatch | null): Promise<{ batch: string; changes: Change[] }> {
  const { patches } = await state();
  const first = await reserve(files.length);
  const batch = `b${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const at = Date.now();
  const writes: { file: number; doc: PatchDoc | null; was: StoredPatch | null }[] = [];
  const changes: Change[] = [];
  files.forEach((file, i) => {
    const was = plain(patches.get(file));
    const next = make(file, was, first + i);
    if (!next || isEmpty(next)) {
      if (was) {
        writes.push({ file, doc: null, was });
        changes.push({ file, notes: [], removed: true });
      }
      return;
    }
    let resolved: string | null = null;
    let notes: string[] = [];
    let pieces: Record<string, number> | undefined;
    if (next.ops.length || next.json) {
      try {
        const r = resolve(file, next.ops, next.json);
        resolved = JSON.stringify(r.level);
        notes = r.notes;
        pieces = census(r.level);
      } catch (err) {
        if (err instanceof LevelError) throw new LevelError(`Bölüm ${file}: ${err.message}`);
        throw err;
      }
    }
    writes.push({ file, doc: { ...next, resolved, notes, at }, was });
    changes.push({ file, notes, pieces });
  });
  for (let from = 0; from < writes.length; from += 200) {
    const b = db.batch();
    for (const w of writes.slice(from, from + 200)) {
      const ref = sf.levelPatches().doc(String(w.file));
      if (w.doc) b.set(ref, w.doc);
      else b.delete(ref);
      const h: History = { kind: 'patch', file: w.file, before: w.was, after: plain(w.doc), note };
      b.set(sf.levelPatchHistory().doc(), { ...h, batch, at });
    }
    await b.commit();
  }
  forgetPatches();
  sfLog('admin_level_patches', undefined, { batch, files: writes.length, note });
  return { batch, changes };
}

/** One level's or many levels' patches: `set` in place of what they had, `append` after it. */
export async function putPatches(files: number[], body: PatchBody, mode: 'set' | 'append') {
  return writePatches(files, body.note, (file, was, v) => merged(was, body, mode, file, v, baseSpread));
}

/** Back to the game's own files. */
export async function removePatches(files: number[], note = '') {
  return writePatches(files, note || 'kaldırıldı', () => null);
}

/** Test-only changes made live (or live ones made test-only again). */
export async function setTest(files: number[], test: boolean, note = '') {
  const { patches } = await state();
  const there = files.filter((f) => patches.has(f));
  return writePatches(there, note || (test ? 'teste alındı' : 'yayına alındı'), (_f, was, v) => (was ? { ...was, test, version: v } : null));
}

async function writeSettings(kind: History['kind'], change: Partial<PatchSettings>, note: string) {
  const before = (await state()).settings;
  // mergeFields: a field given is replaced whole (a map merged would keep the slots taken out).
  await settingsDoc().set(change, { mergeFields: Object.keys(change) });
  const after = { ...before, ...change };
  const pick = (s: PatchSettings) => (kind === 'order' ? s.order : kind === 'testers' ? s.testers : s.enabled);
  await sf.levelPatchHistory().add({ kind, before: pick(before), after: pick(after), note, batch: `b${Date.now().toString(36)}`, at: Date.now() });
  forgetPatches();
  sfLog('admin_level_settings', undefined, { kind, note });
  return after;
}

/** Which file each level number plays. */
export async function setOrder(body: z.infer<typeof orderBody>, note = '') {
  const was = (await state()).settings.order;
  const order = newOrder(was, body);
  for (const [slot, file] of Object.entries(order)) {
    if (Number(slot) > 100_000 || file < 1 || file > FILES) throw new LevelError(`sıra ${slot} → ${file} olmaz`);
  }
  return writeSettings('order', { order }, note || 'sıra değişti');
}

/** Testers by player id, username, or the name the game shows. */
export async function setTesters(add: string[], remove: string[]) {
  const look = async (names: string[]) => {
    const { ids, usernames } = splitNames(names);
    const owners = await Promise.all(usernames.map((u) => sf.usernames().doc(usernameKey(u)).get()));
    const missing: string[] = [];
    const rest: string[] = [];
    owners.forEach((o, i) => (o.exists && o.get('playerId') ? ids.push(o.get('playerId') as string) : rest.push(usernames[i])));
    // Not an account name: the name the game shows (not unique; every player with it, at most 5).
    for (const n of rest) {
      const snap = await sf.players().where('name', '==', n).limit(5).get();
      if (snap.empty) missing.push(n);
      else snap.docs.forEach((d) => ids.push(d.id));
    }
    return { ids, missing };
  };
  const a = await look(add);
  const r = await look(remove);
  const now = new Set((await state()).settings.testers);
  a.ids.forEach((id) => now.add(id));
  r.ids.forEach((id) => now.delete(id));
  const after = await writeSettings('testers', { testers: [...now] }, 'test oyuncuları');
  return { testers: after.testers, notFound: [...a.missing, ...r.missing] };
}

/** The master switch: off, every phone plays the game's own levels in their own order at its next ask. */
export async function setEnabled(enabled: boolean) {
  return writeSettings('enabled', { enabled }, enabled ? 'açıldı' : 'kapatıldı');
}

export interface HistoryRow { id: string; at: number; batch: string; kind: string; file?: number; note: string; before: unknown; after: unknown }

export async function history(file: number | undefined, limit: number): Promise<HistoryRow[]> {
  let q: FirebaseFirestore.Query = sf.levelPatchHistory();
  if (file) q = q.where('file', '==', file);
  const snap = await q.orderBy('at', 'desc').limit(Math.min(500, Math.max(1, limit))).get().catch(async (err) => {
    // Without the index for file + at, the newest of all and filtered here.
    logger.warn({ err: errorInfo(err) }, 'smash-festival: level patch history query');
    return sf.levelPatchHistory().orderBy('at', 'desc').limit(1000).get();
  });
  return snap.docs
    .map((d) => ({ id: d.id, ...(d.data() as Omit<HistoryRow, 'id'>) }))
    .filter((h) => !file || h.file === file)
    .slice(0, limit);
}

/** A history entry undone, or the whole batch it came in: each file back to what it was before it. */
export async function rollback(id: string | undefined, batch: string | undefined) {
  let rows: HistoryRow[];
  if (batch) {
    const snap = await sf.levelPatchHistory().where('batch', '==', batch).get();
    rows = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<HistoryRow, 'id'>) }));
  } else {
    const d = id ? await sf.levelPatchHistory().doc(id).get() : null;
    rows = d?.exists ? [{ id: d.id, ...(d.data() as Omit<HistoryRow, 'id'>) }] : [];
  }
  if (!rows.length) throw new LevelError('geçmişte böyle bir kayıt yok');
  const note = `geri alındı (${batch ?? id})`;
  const files = rows.filter((r) => r.kind === 'patch' && r.file);
  const back = new Map(files.map((r) => [r.file as number, r.before as StoredPatch | null]));
  let out: { batch: string; changes: Change[] } | null = null;
  if (back.size) out = await writePatches([...back.keys()], note, (file, _was, v) => {
    const b = back.get(file);
    return b ? { ...b, version: v } : null;
  });
  for (const r of rows.filter((x) => x.kind !== 'patch')) {
    if (r.kind === 'order') await writeSettings('order', { order: (r.before as Record<string, number>) ?? {} }, note);
    if (r.kind === 'testers') await writeSettings('testers', { testers: (r.before as string[]) ?? [] }, note);
    if (r.kind === 'enabled') await writeSettings('enabled', { enabled: r.before !== false }, note);
  }
  return { undone: rows.length, ...(out ?? {}) };
}

// ---------------------------------------------------------------- looking at a level

export function pieceList(level: LevelFile) {
  return level.stages[0].objects.map((p, i) => ({ i, type: p.type, tableId: p.tableId, size: `${p.size.x}x${p.size.y}x${p.size.z}`, pos: p.pos }));
}

/** A level as the game ships it, as the owner has it now, and what a change would make of it (nothing saved). */
export async function inspect(slotOrFile: number, asFile: boolean, preview?: { body: PatchBody; mode: 'set' | 'append' }) {
  const { settings, patches } = await state();
  const file = asFile ? slotOrFile : settings.order[String(slotOrFile)] ?? ownFile(slotOrFile);
  const own = baseFile(file);
  const p = patches.get(file);
  const now = p?.resolved ? (JSON.parse(p.resolved) as LevelFile) : own;
  let tried: { level: LevelFile; notes: string[] } | null = null;
  let nextSpread: LevelSpread | undefined;
  if (preview) {
    const next = merged(plain(p), preview.body, preview.mode, file, 0, baseSpread);
    nextSpread = next.spread ?? baseSpread(file);
    tried = next.ops.length || next.json ? resolve(file, next.ops, next.json) : { level: own, notes: [] };
  }
  const show = tried?.level ?? now;
  return {
    slot: asFile ? undefined : slotOrFile,
    file,
    patch: plain(p),
    notes: tried?.notes ?? p?.notes ?? [],
    own: { moveCount: own.moveCount, difficulty: own.difficulty, pieces: census(own), tables: own.stages[0].tables.length, spread: baseSpread(file) },
    now: { moveCount: now.moveCount, difficulty: now.difficulty, pieces: census(now), tables: now.stages[0].tables.length, spread: p?.spread ?? baseSpread(file) },
    preview: tried ? { moveCount: show.moveCount, difficulty: show.difficulty, pieces: census(show), tables: show.stages[0].tables.length, spread: nextSpread } : undefined,
    pieceList: pieceList(show),
    tables: show.stages[0].tables,
    blockers: show.stages[0].blockers ?? [],
    bounds: bounds(show),
    /** The file as it is played now (or as the preview would make it), for the owner to edit and upload whole. */
    json: JSON.stringify(show),
  };
}

/** Where the pieces stand in the game's world (each table's place and turn applied, as BSGameManager builds them), so the
 *  owner can give obstacle paths and table ranges in the same numbers. Rounded to 0.1. */
export function bounds(level: LevelFile) {
  const stage = level.stages[0];
  const r = (n: number) => Math.round(n * 10) / 10;
  const lo = { x: Infinity, y: Infinity, z: Infinity }, hi = { x: -Infinity, y: -Infinity, z: -Infinity };
  for (const p of stage.objects) {
    const t = stage.tables.find((x) => x.id === p.tableId);
    const base = t ? t.pos : { x: 0, y: 2.9, z: 0 };
    const q = (t?.rot as { x: number; y: number; z: number; w: number } | undefined) ?? { x: 0, y: 0, z: 0, w: 1 };
    const w = turn(q, p.pos);
    const at = { x: base.x + w.x, y: base.y + w.y, z: base.z + w.z };
    for (const k of ['x', 'y', 'z'] as const) {
      lo[k] = Math.min(lo[k], at[k] - 0.5);
      hi[k] = Math.max(hi[k], at[k] + 0.5);
    }
  }
  if (!Number.isFinite(lo.x)) return null;
  return { min: { x: r(lo.x), y: r(lo.y), z: r(lo.z) }, max: { x: r(hi.x), y: r(hi.y), z: r(hi.z) }, center: { x: r((lo.x + hi.x) / 2), y: r((lo.y + hi.y) / 2) } };
}

/** v turned by the unit quaternion q. */
function turn(q: { x: number; y: number; z: number; w: number }, v: { x: number; y: number; z: number }) {
  const n = Math.hypot(q.x, q.y, q.z, q.w) || 1;
  const x = q.x / n, y = q.y / n, z = q.z / n, w = q.w / n;
  const tx = 2 * (y * v.z - z * v.y), ty = 2 * (z * v.x - x * v.z), tz = 2 * (x * v.y - y * v.x);
  return { x: v.x + w * tx + (y * tz - z * ty), y: v.y + w * ty + (z * tx - x * tz), z: v.z + w * tz + (x * ty - y * tx) };
}

/** Everything the owner has changed, for the list. */
export async function overview() {
  const { settings, patches } = await state();
  return {
    enabled: settings.enabled,
    testers: settings.testers,
    order: settings.order,
    patches: [...patches.values()].sort((a, b) => a.file - b.file).map((p) => ({
      file: p.file, test: p.test, note: p.note, version: p.version, at: p.at, ops: p.ops.length, spread: !!p.spread, json: !!p.json, notes: p.notes,
    })),
  };
}

/** The files behind level numbers (the order map, then the game's own loop past 1000), each once. */
export async function filesOf(levels: number[], byFile: boolean): Promise<{ files: number[]; notes: string[] }> {
  const notes: string[] = [];
  if (byFile) {
    const bad = levels.filter((n) => n > FILES);
    if (bad.length) throw new LevelError(`dosya numarası 1-${FILES} arası olmalı: ${bad.slice(0, 5).join(', ')}`);
    return { files: levels, notes };
  }
  const { settings } = await state();
  const files = new Set<number>();
  for (const slot of levels) {
    const file = settings.order[String(slot)] ?? ownFile(slot);
    if (file !== slot) notes.push(`Bölüm ${slot} şu an dosya ${file}'i oynatıyor; değişiklik dosya ${file}'e yapıldı (onu oynatan her bölümde görünür).`);
    files.add(file);
  }
  return { files: [...files].sort((a, b) => a - b), notes: notes.slice(0, 50) };
}
