import { logger } from '../utils/logger';
import { errorInfo } from '../utils/safeLog';
import { ECONOMY_DEFAULT, economyOf, inputOf, prizeTableOf, type Economy, type EconomyInput } from './economyRules';
import { PRIZES, type PrizeTable } from './rules';
import { sf, sfLog } from './store';

/** The owner's economy (economyRules.ts), read from smash_festival_config/economy and kept 30 seconds. */
const CACHE_MS = 30_000;
let cache: { at: number; input: EconomyInput; value: Economy } | null = null;
const doc = () => sf.config().doc('economy');

export const forgetEconomy = () => { cache = null; };

export async function sfEconomyInput(): Promise<EconomyInput> {
  await sfEconomy();
  return cache?.input ?? {};
}

/** Never an error to the game: the database not answering gives the last values, or the game's own. */
export async function sfEconomy(): Promise<Economy> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.value;
  try {
    const input = inputOf((await doc().get()).data());
    const value = economyOf(input);
    cache = { at: Date.now(), input, value };
    return value;
  } catch (err) {
    logger.warn({ err: errorInfo(err) }, 'smash-festival: economy not read');
    return cache?.value ?? ECONOMY_DEFAULT;
  }
}

export async function sfPrizeTable(): Promise<PrizeTable> {
  try {
    return prizeTableOf(await sfEconomy());
  } catch {
    return PRIZES;
  }
}

/** The owner's values become these (whole: a field left out goes back to the game's own); the old ones to the history. */
export async function setEconomy(input: EconomyInput, note: string): Promise<Economy> {
  const before = (await doc().get()).data() ?? null;
  await doc().set(input);
  await sf.config().doc('economy').collection('history').add({ at: Date.now(), before, after: input, note });
  forgetEconomy();
  sfLog('admin_economy_changed', undefined, { fields: Object.keys(input), note });
  return sfEconomy();
}

export async function economyHistory(limit = 30) {
  const snap = await sf.config().doc('economy').collection('history').orderBy('at', 'desc').limit(limit).get();
  return snap.docs.map((d) => ({ id: d.id, ...(d.data() as { at: number; before: unknown; after: unknown; note: string }) }));
}

export async function economyRollback(id: string): Promise<Economy> {
  const h = await sf.config().doc('economy').collection('history').doc(id).get();
  if (!h.exists) throw new Error('no such entry');
  return setEconomy(inputOf(h.get('before')), `geri alındı (${id})`);
}
