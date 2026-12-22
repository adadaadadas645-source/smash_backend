import { z } from 'zod';

/**
 * Which version of Smash Festival each store has, so the game can ask the player to update (its "Update" card).
 *
 * Found by itself (versionStore.ts), nothing to type when a new version ships:
 *   iOS      the App Store's public lookup by bundle id: the version on sale and the app's id (the button's link)
 *   Android  Google Play's production track: the highest versionCode fully rolled out (a staged rollout is not
 *            counted until it reaches everyone), and its version name from the release's name, e.g. "55 (1.0.55)"
 *
 * Firestore smash_festival_config/version_ios and /version_android, changed by hand, no deploy, all optional:
 *   { min: "1.0.50", latest?: "1.0.55", url?: "…", enabled?: true }
 * min:     the oldest version still allowed. A phone below it sees the card with no close and cannot play. Never found
 *          by itself: raise it only when old versions must stop.
 * latest:  only to ask for a version above what the store says; the higher of the two counts.
 * url:     where its button goes, over the one found.
 * enabled: false turns the card off for everyone on that platform.
 */
const version = z.string().trim().regex(/^\d+(\.\d+){0,3}$/).or(z.literal(''));
const schema = z.object({
  enabled: z.boolean().default(true),
  latest: version.default(''),
  min: version.default(''),
  url: z.string().trim().max(300).regex(/^(https:\/\/|itms-apps:\/\/|market:\/\/)/).or(z.literal('')).default(''),
});

/** What a store says: its version name, Google Play's versionCode (0 on iOS), the app's page. */
export type StoreVersion = { latest: string; latestCode: number; url: string };

export type SfVersion = z.infer<typeof schema> & { latestCode: number };

export const OFF: SfVersion = { enabled: false, latest: '', min: '', url: '', latestCode: 0 };

/** "1.0.9" before "1.0.10"; a missing part counts as 0. */
export function compareVersions(a: string, b: string): number {
  const x = a.split('.').map((p) => parseInt(p, 10) || 0);
  const y = b.split('.').map((p) => parseInt(p, 10) || 0);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

const isVersion = (v: unknown): v is string => typeof v === 'string' && /^\d+(\.\d+){0,3}$/.test(v.trim());

/** The App Store's lookup answer (itunes.apple.com/lookup?bundleId=…): the version on sale and the app's page. */
export function parseAppStore(body: unknown): StoreVersion | null {
  const r = (body as { results?: Array<{ version?: unknown; trackId?: unknown }> })?.results?.[0];
  if (!r || !isVersion(r.version)) return null;
  const id = typeof r.trackId === 'number' && Number.isInteger(r.trackId) && r.trackId > 0 ? r.trackId : 0;
  return { latest: r.version.trim(), latestCode: 0, url: id ? `itms-apps://apps.apple.com/app/id${id}` : '' };
}

/** Google Play's production track: the highest versionCode of a release that reached everyone, and its name. */
export function parsePlayTrack(body: unknown): StoreVersion | null {
  const releases = (body as { releases?: Array<{ name?: unknown; status?: unknown; versionCodes?: unknown }> })?.releases ?? [];
  let best: StoreVersion | null = null;
  for (const rel of releases) {
    if (rel.status !== 'completed' || !Array.isArray(rel.versionCodes)) continue;
    const code = Math.max(0, ...rel.versionCodes.map((c) => parseInt(String(c), 10) || 0));
    if (code <= 0 || (best && code <= best.latestCode)) continue;
    // Play Console names a release "55 (1.0.55)" unless it is renamed; a bare "1.0.55" is taken too.
    const name = typeof rel.name === 'string' ? rel.name : '';
    const inBrackets = /\((\d+(?:\.\d+){0,3})\)/.exec(name)?.[1];
    best = { latest: inBrackets ?? (isVersion(name) ? name.trim() : ''), latestCode: code, url: '' };
  }
  return best;
}

/** A document's fields over what the store says; a field that makes no sense is left out, not the whole. */
export function versionOf(doc: Record<string, unknown> | undefined, store: StoreVersion | null = null): SfVersion {
  const out: Record<string, unknown> = {};
  for (const [key, part] of Object.entries(schema.shape)) {
    if (doc?.[key] === undefined) continue;
    const r = part.safeParse(doc[key]);
    if (r.success) out[key] = r.data;
  }
  const v = schema.parse(out);
  const found = store?.latest ?? '';
  const latest = v.latest === '' ? found : found === '' ? v.latest : compareVersions(v.latest, found) >= 0 ? v.latest : found;
  const latestCode = store?.latestCode ?? 0;
  const url = v.url || store?.url || '';
  return { enabled: v.enabled && (latest !== '' || latestCode > 0 || v.min !== ''), latest, min: v.min, url, latestCode };
}
