import { SF_PRODUCTS } from './catalog';

/**
 * Smash Festival's offers, sent with the ads' settings (GET /config/ads/:platform) so the game needs no second call, and
 * changed the same way: fields in Firestore smash_festival_config/ads_ios and /ads_android, all optional. No product of
 * their own: a campaign is one of the shop's bundles under a name and a clock (BSCampaign in the game).
 *
 *   campaignOn          false: no campaign badge or card at all
 *   campaignFromLevel   no campaign before this level (default 10; the first comes the first time the player runs out of
 *                       balls from here on, or by this level + 5)
 *   campaignHours       how long one runs (24), campaignFirstHours the very first, the Starter Pack's "Welcome Deal" (48)
 *   campaignGapHours    the rest after one ends or is bought (18)
 *   campaignEveryWins   levels won since the last that start the next (8; a loss or a new day starts one too)
 *   campaignPacks       the bundles taken in turn, e.g. ["pack_power", "pack_medium"] (empty: the game's own order)
 *   popular             products the shop marks "Most Popular" (empty: the game's own, pack_medium and coins_10000)
 *   noAdsAsk            false: the Remove Ads card never opens by itself
 *   noAdsAskAfter       it opens after this many ads between levels in a day (2), once a day at most
 *   failPick            false: the offers under "Continue?" keep their old order
 *
 * A field that makes no sense is left out and its default stays.
 */
export interface SfOffers {
  campaignOn: boolean;
  campaignFromLevel: number;
  campaignHours: number;
  campaignFirstHours: number;
  campaignGapHours: number;
  campaignEveryWins: number;
  campaignPacks: string[];
  popular: string[];
  noAdsAsk: boolean;
  noAdsAskAfter: number;
  failPick: boolean;
}

export const SF_OFFERS_DEFAULT: SfOffers = {
  campaignOn: true,
  campaignFromLevel: 10,
  campaignHours: 24,
  campaignFirstHours: 48,
  campaignGapHours: 18,
  campaignEveryWins: 8,
  campaignPacks: [],
  popular: [],
  noAdsAsk: true,
  noAdsAskAfter: 2,
  failPick: true,
};

const BUNDLES = new Set(SF_PRODUCTS.filter((p) => p.id.startsWith('pack_') && p.balls === 0).map((p) => p.id));
const SHOP = new Set(SF_PRODUCTS.filter((p) => p.balls === 0 && !p.noAds).map((p) => p.id));

const RANGES: Record<string, [number, number]> = {
  campaignFromLevel: [1, 100_000],
  campaignHours: [1, 24 * 14],
  campaignFirstHours: [1, 24 * 14],
  campaignGapHours: [0, 24 * 60],
  campaignEveryWins: [1, 1000],
  noAdsAskAfter: [1, 20],
};

function ids(value: unknown, allowed: Set<string>): string[] | undefined {
  if (!Array.isArray(value) || value.length > 20) return undefined;
  const list = value.filter((v): v is string => typeof v === 'string').map((v) => v.trim());
  return list.length === value.length && list.every((v) => allowed.has(v)) ? list : undefined;
}

/** The defaults with a document's sensible fields over them. */
export function offersOf(doc: Record<string, unknown> | undefined): SfOffers {
  const out: SfOffers = { ...SF_OFFERS_DEFAULT, campaignPacks: [], popular: [] };
  if (!doc) return out;
  for (const key of ['campaignOn', 'noAdsAsk', 'failPick'] as const) if (typeof doc[key] === 'boolean') out[key] = doc[key] as boolean;
  for (const [key, [min, max]] of Object.entries(RANGES)) {
    const v = doc[key];
    if (typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max) (out as unknown as Record<string, number>)[key] = v;
  }
  out.campaignPacks = ids(doc.campaignPacks, BUNDLES) ?? out.campaignPacks;
  out.popular = ids(doc.popular, SHOP) ?? out.popular;
  return out;
}
