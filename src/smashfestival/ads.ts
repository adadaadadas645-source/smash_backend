import { z } from 'zod';

/**
 * Smash Festival's ads (Unity LevelPlay), each platform on its own, changed without a new version of the game.
 * Nothing of the other game's ads is used here: this app (com.blocks.boom) has its own app key and ad units.
 *
 * Two kinds of ad, three units each: "normal"; "high", asked for only while `highFloor` is on; "fallback",
 * asked for three seconds later when neither of the others has come.
 *
 * The ids go in IDS below, or in Firestore: smash_festival_config/ads_ios and /ads_android, whose fields win over
 * everything here (any of them, e.g. { interFrequency: 90 }). No app key: that platform shows no ads.
 */
export const sfAdsPlatform = z.enum(['ios', 'android']);
export type SfAdsPlatform = z.infer<typeof sfAdsPlatform>;

const id = z.string().trim().max(64);
const units = z.object({ normal: id.default(''), high: id.default(''), fallback: id.default('') });
const schema = z.object({
  enabled: z.boolean().default(true),
  appKey: id.default(''),
  interstitial: units.default({ normal: '', high: '', fallback: '' }),
  rewarded: units.default({ normal: '', high: '', fallback: '' }),
  /** The "high" units are used. */
  highFloor: z.boolean().default(false),
  /** Seconds between two ads between levels, counted from when the last one closed. */
  interFrequency: z.number().int().min(0).max(86_400).default(120),
  /** For a test: an ad after every try, whatever the seconds. */
  interOnEveryTry: z.boolean().default(false),
  /** No ad between levels before this one. */
  interFromLevel: z.number().int().min(1).max(100_000).default(20),
  /** When an ad between levels may come (games from 1.10 on; older ones go by the three fields above): after a level
   *  won, after one lost, after one left in the middle; at most one every `interEvery` of those moments; none in the first
   *  `interGraceSeconds` of a launch. `interScenario` only names the choice (adsSchedule.ts). */
  interOnWin: z.boolean().default(true),
  interOnLose: z.boolean().default(true),
  interOnQuit: z.boolean().default(true),
  interEvery: z.number().int().min(1).max(20).default(1),
  interGraceSeconds: z.number().int().min(0).max(3600).default(0),
  interScenario: z.string().trim().max(40).default('standart'),
  /** Out of balls: a video for this many more. */
  continueVideo: z.boolean().default(true),
  continueBalls: z.number().int().min(1).max(10).default(3),
  /** Out of lives: a video for one. */
  moreLivesVideo: z.boolean().default(true),
  /** Gifts for videos in the shop. */
  shopVideos: z.boolean().default(false),
});
export type SfAds = z.infer<typeof schema>;

/** From the LevelPlay platform, the apps of com.blocks.boom. */
const IDS: Record<SfAdsPlatform, { appKey: string; interstitial: z.infer<typeof units>; rewarded: z.infer<typeof units> }> = {
  ios: { appKey: '2aa97c17d', interstitial: { normal: 'lvwrpj0x5jap2gfd', high: '', fallback: '' }, rewarded: { normal: 'dvvrc0oowgpk3yjx', high: '', fallback: '' } },
  android: { appKey: '2aa98a79d', interstitial: { normal: 'ki7xcdngm4fe57c5', high: '', fallback: '' }, rewarded: { normal: 'tvyesph8nwu5pu4d', high: '', fallback: '' } },
};

/** The ids above with a document's fields over them; a field that makes no sense is left out, not the whole. */
export function adsOf(platform: SfAdsPlatform, doc: Record<string, unknown> | undefined): SfAds {
  const base: Record<string, unknown> = { ...IDS[platform] };
  for (const [key, part] of Object.entries(schema.shape)) {
    if (doc?.[key] === undefined) continue;
    const isUnits = key === 'interstitial' || key === 'rewarded';
    const value = isUnits && typeof doc[key] === 'object' ? { ...(base[key] as object), ...(doc[key] as object) } : doc[key];
    const r = part.safeParse(value);
    if (r.success) base[key] = r.data;
  }
  const ads = schema.parse(base);
  return { ...ads, enabled: ads.enabled && ads.appKey !== '' };
}
