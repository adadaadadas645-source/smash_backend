import { z } from 'zod';

/**
 * The owner's changes to the game's levels from outside the app (levelPatches.ts). The game keeps its 1000 level files;
 * a patch says what to do to one of them when it is loaded, and the game does it (Scripts/BSLevelPatches.cs):
 *
 *  - ops: steps run in order on the file's first stage. Pieces are named by their place in the list as it stands when
 *    that step runs (0 = first); "convert" picks pieces itself, the same on every phone (by where they stand, then by
 *    the seed), so the owner can say "four of the middle ones become TNT" without knowing their numbers.
 *  - spread: the level's moving table, wagon and obstacles (Resources/Levels/Spread.txt), in place of its own line.
 *  - json: a whole level file in place of the game's own.
 *  - test: seen only by the testers (smash_festival_config/level_patches.testers) till it is made live.
 *
 * A patch belongs to a level FILE (1..1000). Past 1000 the files come round again and their patches with them. Which
 * file a level number plays is the order map (smash_festival_config/level_order): { "50": 120 } plays file 120 at
 * level 50. The game already knows every piece below; a new kind of piece needs a new version of the game.
 */
export const FILES = 1000;
export const PIECE_TYPES = [1, 2, 3, 11, 12, 13, 14, 15, 16, 21, 22, 31, 41, 42, 51, 61, 62] as const;
export const PIECE_NAMES: Record<number, string> = {
  1: 'tin can', 2: 'party cone', 3: 'block', 11: 'jar', 12: 'jar', 13: 'jar', 14: 'jar', 15: 'jar', 16: 'jar',
  21: 'stone', 22: 'stone', 31: 'wormhole', 41: 'wooden box', 42: 'log', 51: 'TNT', 61: 'ice', 62: 'ice',
};
export const OBSTACLES = ['none', 'shield', 'propeller', 'hammer', 'bridge', 'gears', 'mace'] as const;

const MAX_OPS = 300;
const MAX_PIECES = 500;

const num = (lo: number, hi: number) => z.number().finite().min(lo).max(hi);
const pieceType = z.number().int().refine((t) => (PIECE_TYPES as readonly number[]).includes(t), { message: 'unknown piece type' });
const vec = z.object({ x: num(-12, 12), y: num(-2, 30), z: num(-12, 12) });
const size = z.object({ x: z.number().int().min(1).max(8), y: z.number().int().min(1).max(8), z: z.number().int().min(1).max(8) });
const quat = z.object({ x: num(-1, 1), y: num(-1, 1), z: num(-1, 1), w: num(-1, 1) });
const idx = z.array(z.number().int().min(0).max(MAX_PIECES - 1)).min(1).max(MAX_PIECES);
const tableId = z.number().int().min(0).max(9);

const tableFields = z.object({
  pos: vec, rot: quat, scl: z.object({ x: num(0.1, 5), y: num(0.1, 5), z: num(0.1, 5) }),
  dim: z.object({ x: num(1, 14), y: num(0.5, 10), z: num(0, 10) }),
  doRot: z.boolean(), rotSpd: num(-360, 360),
  movH: z.boolean(), movHMin: num(-10, 10), movHMax: num(-10, 10), dirH: z.number().int().min(-1).max(1), movSpdH: num(0, 10),
  movV: z.boolean(), movVMin: num(-5, 10), movVMax: num(-5, 10), dirV: z.number().int().min(-1).max(1), movSpdV: num(0, 10),
}).partial();

export const opSchema = z.discriminatedUnion('op', [
  /** These pieces become another kind (and size, when given). */
  z.object({ op: z.literal('set_type'), idx, type: pieceType, size: size.optional() }),
  /** `count` pieces become `to`: those nearest `near` (center: the middle of the stack, top, bottom, front, back,
   *  left, right, random), only of the kinds in `from` and on `tableId` when given. */
  z.object({
    op: z.literal('convert'), count: z.number().int().min(1).max(MAX_PIECES), to: pieceType,
    from: z.array(pieceType).max(17).optional(), tableId: tableId.optional(),
    near: z.enum(['center', 'top', 'bottom', 'front', 'back', 'left', 'right', 'random']).default('center'),
    seed: z.number().int().min(0).max(1_000_000).default(1),
    /** Also pieces with no model of `to` in their size (the game stretches its smallest one). */
    stretch: z.boolean().default(false),
  }),
  /** A new piece. */
  z.object({ op: z.literal('add'), type: pieceType, size: size.default({ x: 1, y: 1, z: 1 }), pos: vec, rot: quat.optional(), tableId: tableId.default(0) }),
  /** These pieces go. */
  z.object({ op: z.literal('remove'), idx }),
  /** This piece stands here instead. */
  z.object({ op: z.literal('move'), idx: z.number().int().min(0).max(MAX_PIECES - 1), pos: vec, rot: quat.optional() }),
  /** These pieces (all of them when idx is left out, or those on tableId) moved by `by`. */
  z.object({ op: z.literal('shift'), idx: idx.optional(), tableId: tableId.optional(), by: vec }),
  /** The level's own balls (its file's moveCount). */
  z.object({ op: z.literal('set_moves'), moveCount: z.number().int().min(1).max(200) }),
  /** 0 plain, 1 hard, 2 super hard (the play button's colour, the coins won). */
  z.object({ op: z.literal('set_difficulty'), difficulty: z.number().int().min(0).max(2) }),
  /** A table's fields changed (where it stands, its size, how it moves). */
  z.object({ op: z.literal('table'), tableId, set: tableFields }),
  /** How tables move, in plain terms (the owner's "Masa hareketi" form): every table, or only `tableId`. Each part left
   *  out stays as it is. spin: degrees a second (minus: the other way). lift: how high it rises from where it stands (the
   *  game allows 3.1 at most). slide: how far it goes to each side of where it stands. Speeds in units a second. The
   *  level's Spread line (spreadPatch) must also say spin/lift/slide for the game to move it. */
  z.object({
    op: z.literal('table_motion'), tableId: tableId.optional(),
    spin: z.object({ on: z.boolean(), speed: num(-360, 360).default(20) }).optional(),
    lift: z.object({ on: z.boolean(), height: num(0.2, 3.1).default(1.8), speed: num(0.1, 10).default(0.8) }).optional(),
    slide: z.object({ on: z.boolean(), half: num(0.2, 8).default(1.3), speed: num(0.1, 10).default(1) }).optional(),
  }),
  /** A new table (with every field given; the others at rest). */
  z.object({ op: z.literal('add_table'), tableId, set: tableFields.required({ pos: true, dim: true }) }),
  /** A table goes, and the pieces on it. */
  z.object({ op: z.literal('remove_table'), tableId }),
  /** The level's moving obstacles (blockers) all at once; [] for none. */
  z.object({
    op: z.literal('blockers'),
    blockers: z.array(z.object({
      width: num(0.1, 20), initZ: num(-20, 20), startNormalized: num(0, 1),
      minPos: z.object({ x: num(-20, 20), y: num(-20, 20) }), maxPos: z.object({ x: num(-20, 20), y: num(-20, 20) }),
      posHalfCycleDuration: num(0, 60), initRotEuler: num(-360, 360), rotInSecEuler: num(-720, 720),
    })).max(6),
  }),
]);
export type LevelOp = z.infer<typeof opSchema>;

export const spreadSchema = z.object({
  slide: z.boolean().default(false), spin: z.boolean().default(false), lift: z.boolean().default(false), wagon: z.boolean().default(false),
  /** The movement is ours: a table without one of its own in the file gets it too. */
  added: z.boolean().default(false),
  obstacle: z.enum(OBSTACLES).default('none'),
  obstacle2: z.enum(OBSTACLES).default('none'),
});
export type LevelSpread = z.infer<typeof spreadSchema>;

/** A whole level file, as the game's own are written (only what the game reads, checked). */
const levelFile = z.object({
  levelIndex: z.number().int().optional(),
  moveCount: z.number().int().min(1).max(200),
  difficulty: z.number().int().min(0).max(2).default(0),
  stages: z.array(z.object({
    objects: z.array(z.object({ tableId, type: pieceType, size: z.object({ x: num(1, 8), y: num(1, 8), z: num(1, 8) }), pos: vec, rot: quat.optional() }).passthrough()).min(1).max(MAX_PIECES),
    tables: z.array(z.object({ id: tableId, pos: vec, dim: z.object({ x: num(1, 14), y: num(0.5, 10) }).passthrough() }).passthrough()).min(1).max(6),
    blockers: z.array(z.unknown()).max(6).optional(),
  }).passthrough()).min(1).max(1),
}).passthrough();

const levelJson = z.string().max(400_000).transform((text, ctx) => {
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { ctx.addIssue({ code: 'custom', message: 'json is not JSON' }); return z.NEVER; }
  const ok = levelFile.safeParse(parsed);
  if (!ok.success) { ctx.addIssue({ code: 'custom', message: 'json is not a level: ' + ok.error.issues.map((i) => i.path.join('.')).join(', ') }); return z.NEVER; }
  return JSON.stringify(parsed);
});

/** What a patch holds; at least one of the three. */
export const patchBody = z.object({
  ops: z.array(opSchema).max(MAX_OPS).optional(),
  spread: spreadSchema.nullable().optional(),
  /** Only these fields of the level's movement and obstacles changed; the rest stay as each level has them now (its own
   *  change, else the game's Spread.txt). For many levels at once: "a hammer on all of them" keeps each one's table. */
  spreadPatch: spreadSchema.partial().optional(),
  json: levelJson.nullable().optional(),
  test: z.boolean().default(false),
  note: z.string().trim().max(300).default(''),
});
export type PatchBody = z.infer<typeof patchBody>;

/** "300-350, 400" or [300, 301]: level numbers (or files, with byFile), each once, in order. */
export const MAX_SLOT = 100_000;
export const levelList = z.preprocess((v) => {
  if (typeof v === 'number') return [v];
  if (Array.isArray(v)) return v;
  if (typeof v !== 'string') return v;
  const out: number[] = [];
  for (const part of v.split(/[\s,;]+/).filter(Boolean)) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(part);
    if (!m) return [NaN];
    const a = Number(m[1]), b = m[2] ? Number(m[2]) : a;
    if (b < a || b - a >= FILES) return [NaN];
    for (let n = a; n <= b; n++) out.push(n);
  }
  return out;
}, z.array(z.number().int().min(1).max(MAX_SLOT)).min(1).max(FILES).transform((a) => [...new Set(a)].sort((x, y) => x - y)));

export const bulkBody = patchBody.extend({
  levels: levelList,
  /** set: each level's patch becomes this one; append: these ops after each one's own (and spread/json/test when given). */
  mode: z.enum(['set', 'append']).default('set'),
  /** The numbers are level files, not level numbers (they differ only when the order was changed, or past 1000). */
  byFile: z.boolean().default(false),
});

export const levelsOnly = z.object({ levels: levelList, byFile: z.boolean().default(false), note: z.string().trim().max(300).default('') });

export const orderBody = z.object({
  /** { "50": 120 }: level 50 plays file 120. A slot set to itself or 0 goes back to its own file. */
  map: z.record(z.string().regex(/^\d{1,6}$/), z.number().int().min(0).max(FILES)).default({}),
  /** Swaps, each [slotA, slotB]: their files change places. */
  swap: z.array(z.tuple([z.number().int().min(1).max(100_000), z.number().int().min(1).max(100_000)])).max(500).default([]),
  /** replace: the map becomes exactly this one; merge: these slots change, the rest stay. */
  mode: z.enum(['merge', 'replace']).default('merge'),
});

export interface StoredPatch {
  file: number;
  ops: LevelOp[];
  spread: LevelSpread | null;
  json: string | null;
  test: boolean;
  note: string;
  version: number;
}

/** A patch as written: what the body says, over what was there (for append). */
export function merged(was: StoredPatch | null, body: PatchBody, mode: 'set' | 'append', file: number, version: number,
  own?: (file: number) => LevelSpread): StoredPatch {
  const fresh = mode === 'set' || !was;
  let spread = fresh ? body.spread ?? null : body.spread === undefined ? was.spread : body.spread;
  if (body.spreadPatch && Object.keys(body.spreadPatch).length) {
    const base = spread ?? (own ? own(file) : spreadSchema.parse({}));
    spread = { ...base, ...body.spreadPatch };
  }
  if (fresh) {
    return { file, ops: body.ops ?? [], spread, json: body.json ?? null, test: body.test, note: body.note, version };
  }
  return {
    file,
    ops: [...was.ops, ...(body.ops ?? [])].slice(0, MAX_OPS),
    spread,
    json: body.json === undefined ? was.json : body.json,
    test: body.test,
    note: body.note || was.note,
    version,
  };
}

/** True when the patch changes nothing (then it is taken away instead of kept). */
export const isEmpty = (p: Pick<StoredPatch, 'ops' | 'spread' | 'json'>) => !p.ops.length && !p.spread && !p.json;

/** The order map after a change: each slot's file, slots that play their own file left out. */
export function newOrder(was: Record<string, number>, body: z.infer<typeof orderBody>): Record<string, number> {
  const map: Record<string, number> = body.mode === 'replace' ? {} : { ...was };
  const fileAt = (slot: number) => map[String(slot)] ?? (slot <= FILES ? slot : 0);
  for (const [slot, file] of Object.entries(body.map)) {
    if (!file || Number(slot) === file) delete map[slot];
    else map[slot] = file;
  }
  for (const [a, b] of body.swap) {
    const fa = fileAt(a), fb = fileAt(b);
    if (fb && fb !== a) map[String(a)] = fb; else delete map[String(a)];
    if (fa && fa !== b) map[String(b)] = fa; else delete map[String(b)];
  }
  return map;
}
