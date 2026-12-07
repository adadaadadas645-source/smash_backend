import { z } from 'zod';
import { col } from '../firebase';
import { logger } from '../utils/logger';
import { errorInfo } from '../utils/safeLog';
import { AdsPlatform } from './adsConfigService';

/**
 * Which version of the game is out, per platform, so an older game asks the player to update:
 *
 *   latest  the version in the store now: older games show "A new version is ready" (Update / Later,
 *           at most once a day)
 *   min     the oldest version still allowed: older games show "Update required" (only Update)
 *
 * One Firestore document per platform: kingdom_config/version_android, kingdom_config/version_ios
 * { latest, min, updatedAt }, changed with PUT /admin/config/version/:platform or by hand in the
 * console (after the new version is live in the store). Empty or missing: nobody is asked, as before.
 * Read by every launch (GET /config/version/:platform): kept in memory for a minute.
 */
export const versionString = z.string().regex(/^\d{1,4}(\.\d{1,4}){0,3}$/);
export interface VersionConfig {
  latest: string;
  min: string;
}

const CACHE_MS = 60_000;
const cached: Partial<Record<AdsPlatform, { at: number; value: VersionConfig }>> = {};
const doc = (platform: AdsPlatform) => col.appConfig().doc(`version_${platform}`);
const clean = (v: unknown) => (versionString.safeParse(v).success ? (v as string) : '');

/** Compares two dotted versions part by part ("1.0.9" < "1.0.33", "1.9" < "1.12"); a missing part is 0. */
export function compareVersions(a: string, b: string): number {
  const x = a.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const y = b.split('.').map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}


export const versionConfigService = {
  async get(platform: AdsPlatform): Promise<VersionConfig> {
    const c = cached[platform];
    if (c && Date.now() - c.at < CACHE_MS) return c.value;
    try {
      const snap = await doc(platform).get();
      const value = { latest: clean(snap.get('latest')), min: clean(snap.get('min')) };
      cached[platform] = { at: Date.now(), value };
      return value;
    } catch (err) {
      // The database not answering: the last answer, or nobody asked; never an error to the game.
      logger.warn({ err: errorInfo(err), platform }, 'Version config read failed');
      return c?.value ?? { latest: '', min: '' };
    }
  },

  async set(platform: AdsPlatform, value: VersionConfig): Promise<void> {
    await doc(platform).set({ latest: value.latest, min: value.min, updatedAt: new Date().toISOString() }, { merge: true });
    delete cached[platform];
  },
};
