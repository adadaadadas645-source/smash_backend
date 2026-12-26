/**
 * Who decides how many balls a level starts with (levelBalls.ts, GET /config/levels).
 *
 * smash_festival_config/levels:
 *   mechanism  true (the default): the game deals each player by how they play (the level's own balls times what it has
 *              learnt of them), as it always has. false: every player gets the balls written for that level in
 *              smash_festival_level_balls, the same for all, and the measure neither changes them nor learns from them.
 *   retryBonus true (the default): a level just lost with many pieces still standing gives a few balls more on the next
 *              try (the game works it out: about one ball for four pieces left, from 8 left, at most 6), in both cases.
 *
 * smash_festival_level_balls/{1..1000}: { balls }. Past level 1000 the game plays the old levels round again (levels.ts
 * LOOP), and their own numbers go with them. A level missing there, or set to 0, is dealt by the measure as before.
 */
export interface LevelBalls {
  mechanism: boolean;
  retryBonus: boolean;
  /** Balls of levels 1..1000 (index 0 = level 1); 0 = not written. Empty while mechanism is true: the game needs none. */
  balls: number[];
}

export const LEVEL_BALLS_COUNT = 1000;
export const BALLS_MIN = 1;
export const BALLS_MAX = 200;

export const LEVEL_BALLS_DEFAULT: LevelBalls = { mechanism: true, retryBonus: true, balls: [] };

/** The two switches from the config document; anything but a real `false` keeps the default. */
export function switchesOf(data: Record<string, unknown> | undefined): Pick<LevelBalls, 'mechanism' | 'retryBonus'> {
  return { mechanism: data?.mechanism !== false, retryBonus: data?.retryBonus !== false };
}

/** One level's written balls: a whole number in range, else 0 (not written). */
export function ballsOf(v: unknown): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  if (!Number.isFinite(n)) return 0;
  const r = Math.round(n);
  return r >= BALLS_MIN && r <= BALLS_MAX ? r : 0;
}

/** The documents of smash_festival_level_balls (id = level number) as a list of 1000. */
export function tableOf(docs: Array<{ id: string; data: Record<string, unknown> | undefined }>): number[] {
  const out = new Array<number>(LEVEL_BALLS_COUNT).fill(0);
  for (const d of docs) {
    const level = Number(d.id);
    if (!Number.isInteger(level) || level < 1 || level > LEVEL_BALLS_COUNT) continue;
    out[level - 1] = ballsOf(d.data?.balls);
  }
  return out;
}
