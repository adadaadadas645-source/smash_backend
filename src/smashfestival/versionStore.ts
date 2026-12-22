import { GoogleAuth } from 'google-auth-library';
import { logger } from '../utils/logger';
import { errorInfo } from '../utils/safeLog';
import type { SfAdsPlatform } from './ads';
import { IOS_PREFIX } from './catalog';
import { sfPlay } from './play';
import { sf } from './store';
import { OFF, parseAppStore, parsePlayTrack, versionOf, type SfVersion, type StoreVersion } from './version';

const CACHE_MS = 60_000;
const STORE_MS = 30 * 60_000;     // the stores are asked at most twice an hour
const cached: Partial<Record<SfAdsPlatform, { at: number; value: SfVersion }>> = {};
const stores: Partial<Record<SfAdsPlatform, { at: number; value: StoreVersion | null }>> = {};

/** The iOS bundle id, the same as the products' prefix (com.blocks.boom). */
const BUNDLE_ID = process.env.SMASH_FESTIVAL_IOS_BUNDLE_ID || IOS_PREFIX.replace(/\.$/, '');
/** Storefronts asked in turn: an app not sold in one is not in its lookup. */
const COUNTRIES = (process.env.SMASH_FESTIVAL_APP_STORE_COUNTRIES || 'us,tr').split(',').map((c) => c.trim()).filter(Boolean);

async function appStore(): Promise<StoreVersion | null> {
  for (const country of COUNTRIES) {
    const url = `https://itunes.apple.com/lookup?bundleId=${encodeURIComponent(BUNDLE_ID)}&country=${encodeURIComponent(country)}&t=${Date.now()}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`app store lookup ${res.status}`);
    const found = parseAppStore(await res.json());
    if (found) return found;
  }
  return null;
}

let auth: GoogleAuth | null = null;

/** Reads the production track through a throwaway edit (nothing is changed; the edit is deleted). The service account
 *  needs "View app information" for Blocks Boom! in Play Console. */
async function googlePlay(): Promise<StoreVersion | null> {
  if (!sfPlay.serviceAccountKey) return null;
  auth ??= new GoogleAuth({ credentials: JSON.parse(sfPlay.serviceAccountKey), scopes: ['https://www.googleapis.com/auth/androidpublisher'] });
  const app = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${encodeURIComponent(sfPlay.packageName)}`;
  const edit = await auth.request<{ id: string }>({ url: `${app}/edits`, method: 'POST', data: {}, timeout: 10_000 });
  const id = encodeURIComponent(edit.data.id);
  try {
    const track = await auth.request<unknown>({ url: `${app}/edits/${id}/tracks/production`, method: 'GET', timeout: 10_000 });
    return parsePlayTrack(track.data);
  } finally {
    auth.request({ url: `${app}/edits/${id}`, method: 'DELETE', timeout: 10_000 }).catch(() => undefined);
  }
}

/** What the store says now, kept half an hour; asking it failing keeps the last answer, never an error to the game. */
async function storeVersion(platform: SfAdsPlatform): Promise<StoreVersion | null> {
  const s = stores[platform];
  if (s && Date.now() - s.at < STORE_MS) return s.value;
  try {
    const value = platform === 'ios' ? await appStore() : await googlePlay();
    stores[platform] = { at: Date.now(), value };
    return value;
  } catch (err) {
    const status = (err as { response?: { status?: number } }).response?.status;
    logger.warn({ err: errorInfo(err), status, platform }, 'smash-festival: store version not read');
    stores[platform] = { at: Date.now(), value: s?.value ?? null };
    return s?.value ?? null;
  }
}

/** Read by every launch: kept a minute. The database not answering is never an error to the game. */
export async function sfVersion(platform: SfAdsPlatform): Promise<SfVersion> {
  const c = cached[platform];
  if (c && Date.now() - c.at < CACHE_MS) return c.value;
  const store = await storeVersion(platform);
  try {
    const snap = await sf.config().doc(`version_${platform}`).get();
    const value = versionOf(snap.data(), store);
    cached[platform] = { at: Date.now(), value };
    return value;
  } catch (err) {
    logger.warn({ err: errorInfo(err), platform }, 'smash-festival: version settings not read');
    return c?.value ?? (store ? versionOf(undefined, store) : OFF);
  }
}
