import { logger } from '../utils/logger';
import { errorInfo } from '../utils/safeLog';
import type { SfAdsPlatform } from './ads';
import { sf } from './store';
import { OFF, versionOf, type SfVersion } from './version';

const CACHE_MS = 60_000;
const cached: Partial<Record<SfAdsPlatform, { at: number; value: SfVersion }>> = {};

/** Read by every launch: kept a minute. The database not answering is never an error to the game. */
export async function sfVersion(platform: SfAdsPlatform): Promise<SfVersion> {
  const c = cached[platform];
  if (c && Date.now() - c.at < CACHE_MS) return c.value;
  try {
    const snap = await sf.config().doc(`version_${platform}`).get();
    const value = versionOf(snap.data());
    cached[platform] = { at: Date.now(), value };
    return value;
  } catch (err) {
    logger.warn({ err: errorInfo(err), platform }, 'smash-festival: version settings not read');
    return c?.value ?? OFF;
  }
}
