import { z } from 'zod';

/**
 * Which version of Smash Festival each store has, so the game can ask the player to update (its "Update" card).
 * Firestore: smash_festival_config/version_ios and /version_android, changed by hand in the console, no deploy:
 *   { latest: "1.0.55", min: "1.0.50", url?: "…", enabled?: true }
 * latest: the newest version in that store. A phone below it sees the card once a day and may close it.
 * min:    the oldest version still allowed. A phone below it sees the card with no close and cannot play.
 * url:    where its button goes; empty: the game's own store link.
 * No document, or enabled false: nobody is asked.
 */
const version = z.string().trim().regex(/^\d+(\.\d+){0,3}$/).or(z.literal(''));
const schema = z.object({
  enabled: z.boolean().default(true),
  latest: version.default(''),
  min: version.default(''),
  url: z.string().trim().max(300).regex(/^(https:\/\/|itms-apps:\/\/|market:\/\/)/).or(z.literal('')).default(''),
});
export type SfVersion = z.infer<typeof schema>;

export const OFF: SfVersion = { enabled: false, latest: '', min: '', url: '' };

/** A document's fields; a field that makes no sense is left out, not the whole. */
export function versionOf(doc: Record<string, unknown> | undefined): SfVersion {
  if (!doc) return OFF;
  const out: Record<string, unknown> = {};
  for (const [key, part] of Object.entries(schema.shape)) {
    if (doc[key] === undefined) continue;
    const r = part.safeParse(doc[key]);
    if (r.success) out[key] = r.data;
  }
  const v = schema.parse(out);
  return { ...v, enabled: v.enabled && (v.latest !== '' || v.min !== '') };
}
