import { db } from '../firebase';
import { logger } from '../utils/logger';
import { errorInfo } from '../utils/safeLog';
import { LEVEL_BALLS_SEED } from './levelBallsSeed';
import { answerOf, ballsOf, fixedOf, LEVEL_BALLS_COUNT, LEVEL_BALLS_DEFAULT, switchesOf, tableOf, type LevelBalls } from './levelBallsRules';
import { sf } from './store';

/** Read by every launch, kept 5 minutes: with mechanism false the 1000 levels are read in one go. */
const CACHE_MS = 5 * 60_000;
let cached: { at: number; value: LevelBalls } | null = null;
let made: Promise<void> | null = null;

/**
 * First time only: smash_festival_config/levels with both switches on (the game goes on as it always has) and
 * smash_festival_level_balls with a document for each of the 1000 levels, written with the balls a player gets today
 * (levelBallsSeed.ts), ready to be changed by hand. Nothing that is there already is ever written over.
 */
async function makeOnce(): Promise<void> {
  const conf = sf.config().doc('levels');
  if (!(await conf.get()).exists) {
    await conf.create({ mechanism: true, retryBonus: true, note: 'mechanism false: every player gets smash_festival_level_balls/{level}.balls' })
      .catch(() => undefined);
  }
  const any = await sf.levelBalls().limit(1).get();
  if (!any.empty) return;
  for (let from = 0; from < LEVEL_BALLS_SEED.length; from += 400) {
    const batch = db.batch();
    LEVEL_BALLS_SEED.slice(from, from + 400).forEach(([file, pieces, balls], i) => {
      const level = from + i + 1;
      batch.create(sf.levelBalls().doc(String(level)), { level, balls, fileBalls: file, pieces });
    });
    await batch.commit();
  }
  logger.info({ levels: LEVEL_BALLS_SEED.length }, 'smash-festival: level balls written for the first time');
}

/** Who decides the balls, and with mechanism false every level's. The database not answering is never an error to the game. */
export async function sfLevelBalls(): Promise<LevelBalls> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.value;
  try {
    made ??= makeOnce().catch((err) => {
      made = null;
      logger.warn({ err: errorInfo(err) }, 'smash-festival: level balls not made');
    });
    await made;
    const data = (await sf.config().doc('levels').get()).data();
    const switches = switchesOf(data);
    let balls: number[] = [];
    if (!switches.mechanism) {
      const snap = await sf.levelBalls().get();
      balls = tableOf(snap.docs.map((d) => ({ id: d.id, data: d.data() })));
    }
    const value: LevelBalls = answerOf(switches, balls, fixedOf(data));
    cached = { at: Date.now(), value };
    return value;
  } catch (err) {
    logger.warn({ err: errorInfo(err) }, 'smash-festival: level balls not read');
    return cached?.value ?? LEVEL_BALLS_DEFAULT;
  }
}

/** The owner's always-this-many levels, as written (not as the game is told). */
export async function sfFixedBalls(): Promise<Record<number, number>> {
  return fixedOf((await sf.config().doc('levels').get()).data());
}

/** Level `level` always starts with `balls` for everyone; 0 takes it off (the measure deals it again). */
export async function setFixedBalls(level: number, balls: number): Promise<Record<number, number>> {
  if (!Number.isInteger(level) || level < 1 || level > LEVEL_BALLS_COUNT) throw new Error('bölüm 1-1000 olmalı');
  const b = balls === 0 ? 0 : ballsOf(balls);
  if (balls !== 0 && !b) throw new Error('top 1-200 olmalı');
  const doc = sf.config().doc('levels');
  const fixed = fixedOf((await doc.get()).data());
  if (b) fixed[level] = b;
  else delete fixed[level];
  const stored = Object.fromEntries(Object.entries(fixed).map(([k, v]) => [k, v]));
  await doc.set({ fixed: stored }, { mergeFields: ['fixed'] });
  cached = null;
  logger.info({ level, balls: b }, 'smash-festival: fixed balls set');
  return fixed;
}
