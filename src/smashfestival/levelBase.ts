import { gunzipSync } from 'zlib';
import { LEVEL_BASE_GZ_B64 } from './levelBaseData';
import { FILES, OBSTACLES, type LevelSpread } from './levelPatchRules';

/** The game's own levels as shipped (levelBaseData.ts), read once when first needed. */
export interface LevelPiece { tableId: number; type: number; size: { x: number; y: number; z: number }; pos: { x: number; y: number; z: number }; rot?: { x: number; y: number; z: number; w: number } }
export interface LevelTable { id: number; pos: { x: number; y: number; z: number }; dim: { x: number; y: number; z: number }; [k: string]: unknown }
export interface LevelFile {
  levelIndex?: number;
  moveCount: number;
  difficulty: number;
  stages: { objects: LevelPiece[]; tables: LevelTable[]; blockers?: unknown[] }[];
}

interface Base { files: LevelFile[]; spread: Record<string, string>; objectMap: [number, number, number, number][]; loopList: number[] }
let base: Base | null = null;
let models: Set<string> | null = null;

function load(): Base {
  base ??= JSON.parse(gunzipSync(Buffer.from(LEVEL_BASE_GZ_B64, 'base64')).toString('utf8')) as Base;
  return base;
}

/** A fresh copy of the game's own file (1..1000), to change freely. */
export function baseFile(file: number): LevelFile {
  if (!Number.isInteger(file) || file < 1 || file > FILES) throw new Error(`no level file ${file}`);
  return structuredClone(load().files[file - 1]);
}

/** Whether the game has a model of this kind and size; without one it stretches its smallest model of the kind. */
export function hasModel(type: number, x: number, y: number, z: number): boolean {
  models ??= new Set(load().objectMap.map(([t, a, b, c]) => `${t}:${a}:${b}:${c}`));
  return models.has(`${type}:${Math.max(1, Math.round(x))}:${Math.max(1, Math.round(y))}:${Math.max(1, Math.round(z))}`);
}

/** The file a level number plays when the owner has not moved it: itself up to 1000, then the game's loop. */
export function ownFile(slot: number): number {
  if (slot <= FILES) return Math.max(1, slot);
  const loop = load().loopList;
  if (loop.length) return Math.min(FILES, Math.max(1, loop[(slot - 1001) % loop.length]));
  return ((slot - 1) % FILES) + 1;
}

const kind = (field: string, which: number) => {
  const part = (field.split('+')[which] ?? '').trim().toLowerCase();
  return ((OBSTACLES as readonly string[]).includes(part) ? part : 'none') as LevelSpread['obstacle'];
};

/** The level's own line of Spread.txt, as the game reads it (BSLevelSpread.Load). */
export function baseSpread(file: number): LevelSpread {
  const line = load().spread[String(file)];
  const f = line ? line.split(',') : ['', '', ''];
  const t = f[1] ?? '';
  return {
    slide: t.includes('slide'), spin: t.includes('spin'), lift: t.includes('lift'), wagon: t.includes('wagon'),
    added: t.endsWith('!'), obstacle: kind(f[2] ?? '', 0), obstacle2: kind(f[2] ?? '', 1),
  };
}
