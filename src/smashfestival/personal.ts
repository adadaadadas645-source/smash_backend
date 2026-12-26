import { logger } from '../utils/logger';
import { errorInfo } from '../utils/safeLog';
import { TtlCache } from '../utils/ttlCache';
import { findSfProduct } from './catalog';
import { sfEconomy, sfEconomyInput } from './economy';
import { favoriteOf, inputOf, personalEconomy, POWERS, type Economy, type EconomyInput, type Power } from './economyRules';
import { sf, sfLog } from './store';

/**
 * Each player's shop (economyRules.ts personalEconomy): the owner's own values for them
 * (smash_festival_player_economy/{playerId} { input, favorite?, note }) and their favourite power, from what they bought
 * with money (3 a power), bought with coins (2 a pack, the coins' ledger) and used in levels (1 a time).
 */
export interface Taste { favorite: Power | null; scores: Record<Power, number>; set: boolean }
const tastes = new TtlCache<Taste>(10 * 60_000, 20_000);
const owns = new TtlCache<{ input: EconomyInput; favorite: Power | null; note: string }>(60_000, 20_000);

const COIN_BUYS: Record<string, Power> = { buy_rocket: 'rocket', buy_rockets: 'rocket', buy_wand: 'wand', buy_giant: 'giant', buy_unlimited: 'unlimited' };
const POWER_PRICE: Record<Power, number> = { rocket: 1800, wand: 1500, giant: 1500, unlimited: 2000 };

async function ownOf(playerId: string) {
  return owns.getOrLoad(playerId, async () => {
    const d = (await sf.playerEconomy().doc(playerId).get()).data();
    const fav = d?.favorite as string | undefined;
    return { input: inputOf(d?.input), favorite: (POWERS as readonly string[]).includes(fav ?? '') ? (fav as Power) : null, note: (d?.note as string) ?? '' };
  });
}

export async function tasteOf(playerId: string): Promise<Taste> {
  const own = await ownOf(playerId);
  const t = await tastes.getOrLoad(playerId, async () => {
    const scores: Record<Power, number> = { rocket: 0, wand: 0, giant: 0, unlimited: 0 };
    const [android, ios, coins, played] = await Promise.all([
      sf.purchases().where('playerId', '==', playerId).where('status', '==', 'granted').limit(100).get(),
      sf.purchasesIos().where('playerId', '==', playerId).where('status', '==', 'granted').limit(100).get(),
      sf.coinPlayers().doc(playerId).get(),
      sf.levelResults().where('playerId', '==', playerId).select('powers').limit(300).get(),
    ]);
    for (const d of [...android.docs, ...ios.docs]) {
      const p = findSfProduct(String(d.get('productId') ?? ''));
      if (p) for (const k of POWERS) scores[k] += 3 * p[k];
    }
    for (const [src, coinsSpent] of Object.entries((coins.get('out') as Record<string, number> | undefined) ?? {})) {
      const k = COIN_BUYS[src];
      if (k) scores[k] += 2 * Math.max(1, Math.round(coinsSpent / POWER_PRICE[k]));
    }
    for (const d of played.docs) {
      const used = d.get('powers') as Partial<Record<Power, number>> | undefined;
      if (used) for (const k of POWERS) scores[k] += used[k] ?? 0;
    }
    return { favorite: favoriteOf(scores), scores, set: false };
  });
  return own.favorite ? { ...t, favorite: own.favorite, set: true } : t;
}

/** The economy for this player; the global one when there is no player or anything fails. */
export async function economyFor(playerId: string | undefined): Promise<Economy> {
  const global = await sfEconomy();
  if (!playerId) return global;
  try {
    const [input, own, taste] = await Promise.all([sfEconomyInput(), ownOf(playerId), tasteOf(playerId)]);
    return personalEconomy(input, own.input, taste.favorite);
  } catch (err) {
    logger.warn({ err: errorInfo(err), playerId }, 'smash-festival: personal economy not made');
    return global;
  }
}

export async function playerEconomyView(playerId: string) {
  const [own, taste, economy] = await Promise.all([ownOf(playerId), tasteOf(playerId), economyFor(playerId)]);
  return { playerId, own, taste, economy };
}

/** The owner's values for these players ({} : none of their own any more); favorite '' : from their play again. */
export async function setPlayerEconomy(playerIds: string[], input: EconomyInput, favorite: Power | '' | undefined, note: string) {
  const batch = sf.playerEconomy().firestore.batch();
  for (const id of playerIds) {
    const ref = sf.playerEconomy().doc(id);
    if (!Object.keys(input).length && !favorite) batch.delete(ref);
    else batch.set(ref, { input, favorite: favorite || null, note, at: Date.now() });
    owns.delete(id);
    tastes.delete(id);
  }
  await batch.commit();
  sfLog('admin_player_economy', undefined, { players: playerIds.length, fields: Object.keys(input), favorite, note });
}
