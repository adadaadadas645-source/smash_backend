import { z } from 'zod';
import { config } from '../config';
import { col } from '../firebase';
import { logger } from '../utils/logger';
import { errorInfo } from '../utils/safeLog';

/**
 * Which ad network the game uses, each platform on its own, changed without a release:
 *
 *   "levelplay"  Unity LevelPlay's mediation (Unity Ads and the rest), as the game always did.
 *   "admob"      Google AdMob alone; LevelPlay is not started at all. Android only for now:
 *                the AdMob ad units exist for the Android app alone, so iOS takes "levelplay" only.
 *
 * One Firestore document per platform: kingdom_config/ads_android, kingdom_config/ads_ios
 * { provider, updatedAt }, changed with PUT /admin/config/ads/:platform or by hand in the console.
 * A missing or unknown value falls back to the environment (ADS_PROVIDER_ANDROID /
 * ADS_PROVIDER_IOS, "levelplay" by default), so an empty database keeps the game as it was.
 *
 * Read by every launch (GET /config/ads/:platform): kept in memory for a minute, so a change
 * reaches the players within a minute and the database is read at most once a minute per server.
 */
export const adsPlatform = z.enum(['android', 'ios']);
export type AdsPlatform = z.infer<typeof adsPlatform>;
export const adsProvider = z.enum(['levelplay', 'admob']);
export type AdsProvider = z.infer<typeof adsProvider>;

/** What each platform may be switched to. */
export const allowedProviders: Record<AdsPlatform, AdsProvider[]> = {
  android: ['levelplay', 'admob'],
  ios: ['levelplay'],
};

const CACHE_MS = 60_000;
const cached: Partial<Record<AdsPlatform, { at: number; value: AdsProvider }>> = {};

function pick(platform: AdsPlatform, v: unknown): AdsProvider {
  const r = adsProvider.safeParse(v);
  if (r.success && allowedProviders[platform].includes(r.data)) return r.data;
  const fallback = config.ads[platform];
  return allowedProviders[platform].includes(fallback) ? fallback : 'levelplay';
}

const doc = (platform: AdsPlatform) => col.appConfig().doc(`ads_${platform}`);

export const adsConfigService = {
  async get(platform: AdsPlatform): Promise<AdsProvider> {
    const c = cached[platform];
    if (c && Date.now() - c.at < CACHE_MS) return c.value;
    try {
      const snap = await doc(platform).get();
      const value = pick(platform, snap.get('provider'));
      cached[platform] = { at: Date.now(), value };
      return value;
    } catch (err) {
      // The database not answering: the last answer, or the environment's, never an error to the game.
      logger.warn({ err: errorInfo(err), platform }, 'Ads config read failed');
      return c?.value ?? pick(platform, undefined);
    }
  },

  /** Seen at once by this server, within a minute by the others. False: not allowed on that platform. */
  async set(platform: AdsPlatform, provider: AdsProvider): Promise<boolean> {
    if (!allowedProviders[platform].includes(provider)) return false;
    await doc(platform).set({ provider, updatedAt: new Date().toISOString() }, { merge: true });
    delete cached[platform];
    return true;
  },
};
