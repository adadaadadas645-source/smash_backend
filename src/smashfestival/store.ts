import { config } from '../config';
import { db, Timestamp } from '../firebase';
import { currentContext } from '../utils/context';
import { logger } from '../utils/logger';
import { errorInfo } from '../utils/safeLog';

/**
 * Smash Festival's own collections, every one named smash_festival_…; nothing of the other game
 * (kingdom_…) is read or written from this folder.
 *
 * smash_festival_players/{player}            who they are: secret's hash, name, picture, country, levels passed
 * smash_festival_leaderboard/{player}        the lasting board: levels passed
 * smash_festival_weekly/{week}_{player}      a week's points ("2026-12-14" is its Monday)
 * smash_festival_monthly/{month}_{player}    a month's points ("2026-12")
 * smash_festival_duck_races/{race}           how many joined (their places, so their groups)
 * smash_festival_duck_entries/{race}_{player} a player's points in a Duck Race
 * smash_festival_prizes/{kind}_{period}_{player} a prize taken (each once)
 * smash_festival_purchases/{sha256 of the store's token} a purchase on Google Play checked, and what it gave (each once)
 * smash_festival_purchases_ios/{sha256 of Apple's original transaction id} the same on the App Store
 * smash_festival_usernames/{username, lower case} whose the username is (accounts: account.ts)
 * smash_festival_saves/{player}              the game's save in the cloud, as the phone keeps it
 * smash_festival_level_results/{auto}        a level finished: balls, blocks, powers, continues (skill.ts), kept 120 days
 * smash_festival_config/ads_{ios|android}  the ads' ids and numbers, when changed from those in ads.ts
 * smash_festival_config/version_{ios|android} the newest and the oldest allowed version in each store (version.ts)
 * smash_festival_config/levels               { mechanism, retryBonus }: who decides a level's balls (levelBalls.ts)
 * smash_festival_level_balls/{level 1..1000} { balls }: every player's balls at that level while mechanism is false
 * smash_festival_level_patches/{file 1..1000}  the owner's changes to a level file: ops, spread, a whole file (levelPatches.ts)
 * smash_festival_level_patch_history/{auto}    every change to those, to look back at and roll back
 * smash_festival_config/level_patches          { version, testers }: bumped by every change; testers see test-only patches
 * smash_festival_config/level_order            { map: { slot: file } }: which file a level number plays
 * smash_festival_logs                        what happened, kept LOG_RETENTION_DAYS
 *
 * SMASH_FESTIVAL_PREFIX is only for tests.
 */
const prefix = process.env.SMASH_FESTIVAL_PREFIX || 'smash_festival_';
const at = (name: string) => () => db.collection(prefix + name);

export const sf = {
  players: at('players'),
  leaderboard: at('leaderboard'),
  weekly: at('weekly'),
  monthly: at('monthly'),
  duckRaces: at('duck_races'),
  duckEntries: at('duck_entries'),
  prizes: at('prizes'),
  purchases: at('purchases'),
  purchasesIos: at('purchases_ios'),
  usernames: at('usernames'),
  saves: at('saves'),
  config: at('config'),
  logs: at('logs'),
  levelResults: at('level_results'),
  levelBalls: at('level_balls'),
  levelPatches: at('level_patches'),
  coinDays: at('coin_days'),
  playerEconomy: at('player_economy'),
  homeEvents: at('home_events'),
  homeSeen: at('home_seen'),
  coinPlayers: at('coin_players'),
  levelPatchHistory: at('level_patch_history'),
};

const DAY = 86_400_000;
const QUEUE_MAX = 2000;
let queue: Array<Record<string, unknown>> = [];
let timer: NodeJS.Timeout | null = null;

/** A row for smash_festival_logs, written a few seconds later with the others. */
export function sfLog(name: string, playerId?: string, data?: Record<string, unknown>, level: 'info' | 'warn' | 'error' = 'info'): void {
  const ctx = currentContext();
  logger[level]({ game: 'smash-festival', event: name, playerId, ...data }, `smash-festival: ${name}`);
  if (!config.logs.toDb || queue.length >= QUEUE_MAX) return;
  const now = Date.now();
  queue.push({
    at: Timestamp.fromMillis(now),
    expireAt: Timestamp.fromMillis(now + config.logs.retentionDays * DAY),
    name,
    level,
    playerId: playerId ?? null,
    requestId: ctx?.requestId ?? null,
    appVersion: ctx?.appVersion ?? null,
    platform: ctx?.platform ?? null,
    data: data ?? null,
  });
  timer ??= setTimeout(() => void flushLogs(), 3000);
  timer.unref();
}

export async function flushLogs(): Promise<void> {
  if (timer) clearTimeout(timer);
  timer = null;
  while (queue.length) {
    const rows = queue.splice(0, 400);
    const batch = db.batch();
    for (const r of rows) batch.set(sf.logs().doc(), r);
    try {
      await batch.commit();
    } catch (err) {
      logger.error({ err: errorInfo(err), lost: rows.length }, 'smash-festival: logs not written');
      return;
    }
  }
}

/** Log rows past their day, a few hundred at a time. */
export async function dropOldLogs(): Promise<void> {
  const old = await sf.logs().where('expireAt', '<', Timestamp.now()).limit(400).get();
  if (old.empty) return;
  const batch = db.batch();
  old.docs.forEach((d) => batch.delete(d.ref));
  await batch.commit();
}
