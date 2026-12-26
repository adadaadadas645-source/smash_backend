import { logger } from '../utils/logger';
import { errorInfo } from '../utils/safeLog';
import { adsOf, type SfAds, type SfAdsPlatform } from './ads';
import { offersOf, type SfOffers } from './offers';
import { sf } from './store';

const CACHE_MS = 60_000;
const cached: Partial<Record<SfAdsPlatform, { at: number; value: SfAds & SfOffers }>> = {};

/** Read by every launch: kept a minute. The database not answering is never an error to the game. The offers' settings
 * (offers.ts) come from the same document and go with them. */
export async function sfAds(platform: SfAdsPlatform): Promise<SfAds & SfOffers> {
  const c = cached[platform];
  if (c && Date.now() - c.at < CACHE_MS) return c.value;
  try {
    const snap = await sf.config().doc(`ads_${platform}`).get();
    const data = snap.data();
    const value = { ...adsOf(platform, data), ...offersOf(data) };
    cached[platform] = { at: Date.now(), value };
    return value;
  } catch (err) {
    logger.warn({ err: errorInfo(err), platform }, 'smash-festival: ads settings not read');
    return c?.value ?? { ...adsOf(platform, undefined), ...offersOf(undefined) };
  }
}

/** After the owner changed the settings (adsAdmin.ts): the next launch reads them anew. */
export function forgetSfAds(): void {
  delete cached.ios;
  delete cached.android;
}
