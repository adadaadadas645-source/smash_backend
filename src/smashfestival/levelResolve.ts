import { baseFile, hasModel, type LevelFile, type LevelPiece } from './levelBase';
import { PIECE_NAMES, type LevelOp } from './levelPatchRules';

/**
 * A level file after the owner's steps (levelPatchRules.ts ops), worked out here so the game only ever gets a whole,
 * checked file. Each step sees the pieces as the steps before it left them. A step that cannot be done as asked (a
 * piece number past the end, fewer pieces to convert than asked) does what it can and says so in `notes`; a level
 * left unplayable (no pieces, a piece on a table that is not there) is an error and nothing is saved.
 */
export interface Resolved { level: LevelFile; notes: string[] }

export class LevelError extends Error {}

/** Pieces that "convert" picks from when the owner names none: the ordinary ones, not the powers. */
const ORDINARY = new Set([1, 2, 3, 11, 12, 13, 14, 15, 16, 21, 22, 41, 42, 61, 62]);
const ID = { x: 0, y: 0, z: 0, w: 1 };

/** The same order on every server and every time: a seeded shuffle for "random" and for ties. */
function rand(seed: number): () => number {
  let s = (seed * 2654435761) >>> 0 || 1;
  return () => {
    s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0;
    return s / 4294967296;
  };
}

function pick(pieces: LevelPiece[], op: Extract<LevelOp, { op: 'convert' }>, notes: string[]): number[] {
  const from = op.from?.length ? new Set(op.from) : ORDINARY;
  const all = pieces.map((p, i) => ({ p, i })).filter(({ p }) => p.type !== op.to && from.has(p.type) && (op.tableId === undefined || p.tableId === op.tableId));
  const fit = all.filter(({ p }) => op.stretch || hasModel(op.to, p.size.x, p.size.y, p.size.z));
  if (fit.length < all.length && !op.stretch) notes.push(`${all.length - fit.length} parça ${PIECE_NAMES[op.to]} için uygun boyda değil, atlandı (boy 1x1x1 olanlar seçilir).`);
  if (!fit.length) return [];
  const r = rand(op.seed);
  const jitter = new Map(fit.map(({ i }) => [i, r()]));
  const cx = fit.reduce((s, { p }) => s + p.pos.x, 0) / fit.length;
  const cy = fit.reduce((s, { p }) => s + p.pos.y, 0) / fit.length;
  const cz = fit.reduce((s, { p }) => s + p.pos.z, 0) / fit.length;
  const score = ({ p, i }: { p: LevelPiece; i: number }): number => {
    switch (op.near) {
      case 'center': return Math.hypot(p.pos.x - cx, p.pos.y - cy, p.pos.z - cz);
      case 'top': return -p.pos.y;
      case 'bottom': return p.pos.y;
      case 'front': return p.pos.z;
      case 'back': return -p.pos.z;
      case 'left': return p.pos.x;
      case 'right': return -p.pos.x;
      default: return jitter.get(i) as number;
    }
  };
  // "random" spreads them; the others take the nearest, a tie broken the same way every time.
  const sorted = fit.sort((a, b) => score(a) - score(b) || (jitter.get(a.i) as number) - (jitter.get(b.i) as number));
  if (sorted.length < op.count) notes.push(`${op.count} istendi, uygun ${sorted.length} parça vardı; ${sorted.length} tanesi çevrildi.`);
  return sorted.slice(0, op.count).map(({ i }) => i);
}

function within(pieces: LevelPiece[], idx: number[], notes: string[], what: string): number[] {
  const ok = idx.filter((i) => i < pieces.length);
  if (ok.length < idx.length) notes.push(`${what}: ${idx.length - ok.length} parça numarası yok (bölümde ${pieces.length} parça var), atlandı.`);
  return ok;
}

export function applyOps(level: LevelFile, ops: LevelOp[]): Resolved {
  const notes: string[] = [];
  const stage = level.stages[0];
  for (const [n, op] of ops.entries()) {
    const pieces = stage.objects;
    const step = `${n + 1}. adım (${op.op})`;
    switch (op.op) {
      case 'set_type':
        for (const i of within(pieces, op.idx, notes, step)) {
          pieces[i].type = op.type;
          if (op.size) pieces[i].size = { ...op.size };
        }
        break;
      case 'convert':
        for (const i of pick(pieces, op, notes)) pieces[i].type = op.to;
        break;
      case 'add':
        pieces.push({ tableId: op.tableId, type: op.type, size: { ...op.size }, pos: { ...op.pos }, rot: op.rot ? { ...op.rot } : { ...ID } });
        break;
      case 'remove': {
        const gone = new Set(within(pieces, op.idx, notes, step));
        stage.objects = pieces.filter((_, i) => !gone.has(i));
        break;
      }
      case 'move': {
        const [i] = within(pieces, [op.idx], notes, step);
        if (i !== undefined) {
          pieces[i].pos = { ...op.pos };
          if (op.rot) pieces[i].rot = { ...op.rot };
        }
        break;
      }
      case 'shift': {
        const which = op.idx ? within(pieces, op.idx, notes, step) : pieces.map((_, i) => i).filter((i) => op.tableId === undefined || pieces[i].tableId === op.tableId);
        for (const i of which) pieces[i].pos = { x: pieces[i].pos.x + op.by.x, y: pieces[i].pos.y + op.by.y, z: pieces[i].pos.z + op.by.z };
        break;
      }
      case 'set_moves':
        level.moveCount = op.moveCount;
        break;
      case 'set_difficulty':
        level.difficulty = op.difficulty;
        break;
      case 'table': {
        const t = stage.tables.find((x) => x.id === op.tableId);
        if (!t) notes.push(`${step}: masa ${op.tableId} yok, atlandı.`);
        else Object.assign(t, structuredClone(op.set));
        break;
      }
      case 'table_motion': {
        const ts = op.tableId === undefined ? stage.tables : stage.tables.filter((x) => x.id === op.tableId);
        if (!ts.length) notes.push(`${step}: masa ${op.tableId} yok, atlandı.`);
        for (const t of ts) {
          const r = (n: number) => Math.round(n * 100) / 100;
          if (op.spin) Object.assign(t, { doRot: op.spin.on, rotSpd: op.spin.on ? op.spin.speed : 0 });
          if (op.lift) Object.assign(t, op.lift.on ? { movV: true, movVMin: 0, movVMax: op.lift.height, dirV: 1, movSpdV: op.lift.speed } : { movV: false });
          if (op.slide) {
            Object.assign(t, op.slide.on
              ? { movH: true, movHMin: r(t.pos.x - op.slide.half), movHMax: r(t.pos.x + op.slide.half), dirH: 1, movSpdH: op.slide.speed }
              : { movH: false });
          }
          // The game moves a table one way only (BSTable: a lift tube cannot follow a slide): the one asked for last wins.
          if (op.lift?.on && op.slide?.on) notes.push(`${step}: masa ${t.id} hem kaysın hem inip kalksın olmaz; kayma kaldı.`);
          if (op.lift?.on && !op.slide?.on && t.movH) { t.movH = false; notes.push(`${step}: masa ${t.id} artık kaymıyor, inip kalkıyor.`); }
          if (op.slide?.on && t.movV) { t.movV = false; if (!op.lift?.on) notes.push(`${step}: masa ${t.id} artık inip kalkmıyor, kayıyor.`); }
        }
        break;
      }
      case 'add_table':
        if (stage.tables.some((x) => x.id === op.tableId)) notes.push(`${step}: masa ${op.tableId} zaten var, alanları değiştirildi.`);
        stage.tables = stage.tables.filter((x) => x.id !== op.tableId);
        stage.tables.push({
          id: op.tableId, rot: { ...ID }, scl: { x: 1, y: 1, z: 1 }, doRot: false, rotSpd: 0,
          movH: false, movHMin: 0, movHMax: 0, dirH: 1, movSpdH: 0, movV: false, movVMin: 0, movVMax: 0, dirV: 1, movSpdV: 0,
          ...structuredClone(op.set), pos: { ...op.set.pos }, dim: { ...op.set.dim },
        });
        break;
      case 'remove_table': {
        const before = pieces.length;
        stage.tables = stage.tables.filter((x) => x.id !== op.tableId);
        stage.objects = pieces.filter((p) => p.tableId !== op.tableId);
        notes.push(`${step}: masa ${op.tableId} ve üstündeki ${before - stage.objects.length} parça kaldırıldı.`);
        break;
      }
      case 'blockers':
        stage.blockers = structuredClone(op.blockers);
        break;
    }
  }
  return { level, notes };
}

/** What the game needs to play a level; anything else is the owner's mistake and the patch is refused. */
export function check(level: LevelFile): void {
  const stage = level.stages?.[0];
  if (!stage) throw new LevelError('bölümde aşama yok');
  if (!stage.tables?.length) throw new LevelError('bölümde masa kalmadı');
  if (!stage.objects?.length) throw new LevelError('bölümde parça kalmadı');
  if (stage.objects.length > 500) throw new LevelError(`bölümde ${stage.objects.length} parça var, en fazla 500`);
  const ids = new Set(stage.tables.map((t) => t.id));
  if (ids.size !== stage.tables.length) throw new LevelError('aynı numaralı iki masa var');
  const lost = stage.objects.filter((p) => !ids.has(p.tableId)).length;
  if (lost) throw new LevelError(`${lost} parça olmayan bir masanın üstünde`);
  if (!stage.objects.some((p) => p.type !== 31 && p.type !== 51)) throw new LevelError('kırılacak sıradan parça kalmadı (sadece TNT/kurt deliği)');
  if (!(level.moveCount >= 1)) throw new LevelError('top sayısı yok');
}

/** The level to send to the game: the owner's whole file, or the game's own, then the steps. */
export function resolve(file: number, ops: LevelOp[], json: string | null): Resolved {
  const level: LevelFile = json ? (JSON.parse(json) as LevelFile) : baseFile(file);
  level.stages = level.stages.slice(0, 1);
  level.stages[0].blockers ??= [];
  for (const p of level.stages[0].objects) p.rot ??= { ...ID };
  const out = applyOps(level, ops);
  check(out.level);
  out.level.levelIndex = file;
  return out;
}

/** How many of each kind, for the owner's page. */
export function census(level: LevelFile): Record<string, number> {
  const c: Record<string, number> = {};
  for (const p of level.stages[0].objects) {
    const k = `${PIECE_NAMES[p.type] ?? 'tür ' + p.type} (${p.type})`;
    c[k] = (c[k] ?? 0) + 1;
  }
  return c;
}
