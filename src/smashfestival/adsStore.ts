import { logger } from '../utils/logger';
import { errorInfo } from '../utils/safeLog';
import { adsOf, type SfAds, type SfAdsPlatform } from './ads';
import { sf } from './store';

const CACHE_MS = 60_000;
const cached: Partial<Record<SfAdsPlatform, { at: number; value: SfAds }>> = {};

/** Read by every launch: kept a minute. The database not answering is never an error to the game. */
export async function sfAds(platform: SfAdsPlatform): Promise<SfAds> {
  const c = cached[platform];
  if (c && Date.now() - c.at < CACHE_MS) return c.value;
  try {
    const snap = await sf.config().doc(`ads_${platform}`).get();
    const value = adsOf(platform, snap.data());
    cached[platform] = { at: Date.now(), value };
    return value;
  } catch (err) {
    logger.warn({ err: errorInfo(err), platform }, 'smash-festival: ads settings not read');
    return c?.value ?? adsOf(platform, undefined);
  }
}
