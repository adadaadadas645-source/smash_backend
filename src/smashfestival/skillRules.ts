import { z } from 'zod';

/**
 * How well a player plays, measured from every level they finish, and the balls their next levels are
 * dealt from it. The game sends one result a level (won, or given up out of balls); each is kept in
 * smash_festival_level_results for a while (to look at later) and folded into the player's `skill`.
 *
 * The measure is "spare": the share of the level's balls still in hand at the win. Balls bought or
 * watched for after running out, and powers used (each worth about two balls), are taken off first;
 * a level lost counts below zero, by how much of the table was left. A player who keeps winning with
 * a third of the balls left is dealt fewer; one who keeps running out is dealt more. The aim is wins
 * with a ball or three to spare: "I nearly had it, I can do better".
 *
 * POST /levels/result  (LevelResult) → { plan: { factor, rate, n } }
 */

/** One finished level, as the phone saw it. */
export const levelResultSchema = z.object({
  level: z.number().int().min(1).max(100_000),
  won: z.boolean(),
  /** Left in the middle (or the game closed): kept to look at, no measure of how they play. */
  quit: z.boolean().default(false),
  /** Dealt from smash_festival_level_balls with the mechanism off (levelBalls.ts): kept to look at, no measure of how they play. */
  fixed: z.boolean().default(false),
  /** Dealt at the start (after this player's factor), and still in hand at the end. */
  ballsGiven: z.number().int().min(1).max(500),
  ballsLeft: z.number().int().min(0).max(500),
  /** Balls added after running out: watched for, or paid with coins. */
  extraBalls: z.number().int().min(0).max(500).default(0),
  shots: z.number().int().min(0).max(1000),
  /** Of the shots, those whose ball met a piece or an obstacle (older games send none). */
  hits: z.number().int().min(0).max(1000).optional(),
  blocksTotal: z.number().int().min(1).max(5000),
  blocksLeft: z.number().int().min(0).max(5000),
  powers: z
    .object({
      rocket: z.number().int().min(0).max(100).default(0),
      wand: z.number().int().min(0).max(100).default(0),
      giant: z.number().int().min(0).max(100).default(0),
      unlimited: z.number().int().min(0).max(100).default(0),
    })
    .default({}),
  videoContinues: z.number().int().min(0).max(20).default(0),
  coinContinues: z.number().int().min(0).max(20).default(0),
  seconds: z.number().min(0).max(86_400).default(0),
  /** 1 on the first try of the level. */
  tryNo: z.number().int().min(1).max(10_000).default(1),
  difficulty: z.number().int().min(0).max(2).default(0),
  /** What the player has, to see how prizes and purchases are spent. */
  coins: z.number().int().min(0).max(100_000_000).default(0),
  factor: z.number().min(0.1).max(3).default(1),
});
export type LevelResult = z.infer<typeof levelResultSchema>;

export interface Skill {
  /** Results counted. */
  n: number;
  /** Average spare of the recent ones (see above), -1 to 1. */
  spare: number;
  /** Blocks a shot, recent average. */
  rate: number;
  wins: number;
  losses: number;
  continues: number;
  powers: number;
  /** The balls of a level are its own times this. */
  factor: number;
}

export const SKILL_START: Skill = { n: 0, spare: 0.12, rate: 0, wins: 0, losses: 0, continues: 0, powers: 0, factor: 1 };

/** Wins with this share of the balls left are just right. */
export const TARGET_SPARE = 0.12;
export const FACTOR_MIN = 0.7;
export const FACTOR_MAX = 1.15;
/** Results needed before the balls change at all. */
export const SKILL_FROM = 5;
const WEIGHT = 0.2; // each result is a fifth of the average: about the last ten count
const STEP = 0.1; // the factor moves at most this much a result
const POWER_BALLS = 2;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const round2 = (v: number) => Math.round(v * 100) / 100;

/** -1 to 1: the share of balls to spare at a win (less what was added or used), below zero for a loss. */
export function spareOf(r: LevelResult): number {
  if (!r.won) return clamp(-(r.blocksLeft / r.blocksTotal) - 0.1, -1, 0);
  const powers = r.powers.rocket + r.powers.wand + r.powers.giant + r.powers.unlimited;
  return clamp((r.ballsLeft - r.extraBalls - POWER_BALLS * powers) / r.ballsGiven, -1, 1);
}

/** The player's skill after one more result. */
export function nextSkill(s: Skill, r: LevelResult): Skill {
  const spare = spareOf(r);
  const cleared = r.blocksTotal - r.blocksLeft;
  const rate = r.shots > 0 ? cleared / r.shots : null;
  const n = s.n + 1;
  const next: Skill = {
    n,
    spare: round2(s.n === 0 ? spare : s.spare + WEIGHT * (spare - s.spare)),
    rate: rate === null ? s.rate : round2(s.rate === 0 ? rate : s.rate + WEIGHT * (rate - s.rate)),
    wins: s.wins + (r.won ? 1 : 0),
    losses: s.losses + (r.won ? 0 : 1),
    continues: s.continues + r.videoContinues + r.coinContinues,
    powers: s.powers + r.powers.rocket + r.powers.wand + r.powers.giant + r.powers.unlimited,
    factor: s.factor,
  };
  if (n >= SKILL_FROM) {
    const aim = clamp(1 - (next.spare - TARGET_SPARE), FACTOR_MIN, FACTOR_MAX);
    next.factor = round2(clamp(s.factor + clamp(aim - s.factor, -STEP, STEP), FACTOR_MIN, FACTOR_MAX));
  }
  return next;
}

export function planOf(s: Skill) {
  return { factor: s.factor, rate: s.rate, n: s.n };
}

