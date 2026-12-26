import { z } from 'zod';
import { SF_PRODUCTS } from './catalog';
import { PRIZES, type Prize, type PrizeTable } from './rules';

/**
 * Smash Festival's economy, changed from outside the game (economy.ts, Firestore smash_festival_config/economy; the
 * owner's page /admin/economy). Every value here is what the game had written in it (1.10), so with nothing set nothing
 * changes; a field set wins. The game gets them all, whole (GET /config/economy, Scripts/BSEconomy.cs), from 1.11 on.
 *
 *   lives            how many at most, and minutes for one to come back
 *   cut              how much the measure takes from a level's balls for coins and powers held (BSGameManager.DealBalls)
 *   continue         "Continue?": balls for coins, the price of the first and of each later one in a try; the video
 *                    (off: coins only, as now), and its balls (0: by what is left, three or five, as it used to be)
 *   packs            what each shop product gives (the price stays the store's); packBonus: % more coins in all of them
 *   deals            the home page's campaign deals (BSCampaign.Deals): coins, hours of unlimited lives, powers
 *   balloon          the coins of each of the Captain's Balloon's 35 chests
 *   duck             the Duck Race's coins for the 1st, 2nd, 3rd and each of the 4th to 10th
 *   week, month      the lasting list's prizes for the first three
 */
export const BALLOON_CHESTS = 35;
export const BALLOON_COINS = [30, 35, 45, 55, 65, 75, 90, 100, 110, 125, 140, 155, 170, 190, 240, 260, 280, 300, 320, 340, 360, 380, 400, 420, 450, 470, 490, 510, 530, 550, 580, 610, 640, 680, 900];

export interface Contents { coins: number; lifeMinutes: number; balls: number; rocket: number; wand: number; giant: number; unlimited: number }
const DEALS: (Contents & { key: string })[] = [
  ['welcome', 1500, 1, 2, 0, 0, 0], ['special_rocket', 1200, 2, 3, 0, 0, 0], ['lucky_giant', 1300, 2, 0, 0, 2, 0],
  ['mega_unlimited', 1400, 4, 0, 0, 0, 2], ['lucky_rocket', 1250, 3, 2, 0, 0, 0], ['treasure_giant', 1350, 5, 0, 0, 2, 0],
  ['mega_wand', 1450, 2, 0, 2, 0, 0], ['special_unlimited', 1300, 1, 0, 0, 0, 2], ['treasure_rocket', 1450, 4, 2, 0, 0, 0],
].map(([key, coins, hours, rocket, wand, giant, unlimited]) => ({ key: key as string, coins: coins as number, lifeMinutes: (hours as number) * 60, balls: 0, rocket: rocket as number, wand: wand as number, giant: giant as number, unlimited: unlimited as number }));

export const DEAL_KEYS = DEALS.map((d) => d.key);
export const PACK_IDS = SF_PRODUCTS.filter((p) => !p.noAds).map((p) => p.id);

const count = (max: number) => z.number().int().min(0).max(max);
const contents = z.object({
  coins: count(1_000_000), lifeMinutes: count(30 * 1440), balls: count(50),
  rocket: count(100), wand: count(100), giant: count(100), unlimited: count(100),
}).partial();
const prize = z.object({ coins: count(1_000_000), rockets: count(100), lifeMinutes: count(30 * 1440) });

/** What the owner may set; every field optional. */
export const economyInput = z.object({
  lives: z.object({ max: z.number().int().min(1).max(20), minutes: z.number().int().min(1).max(24 * 60) }).partial(),
  cut: z.object({ maxPower: z.number().min(0).max(0.5), maxCoin: z.number().min(0).max(0.5), max: z.number().min(0).max(0.5), buyer: z.number().min(0).max(1) }).partial(),
  continue: z.object({
    coinBalls: z.number().int().min(1).max(20), coinCost: count(100_000), coinCostAgain: count(100_000),
    video: z.boolean(), videoBalls: z.number().int().min(0).max(20),
  }).partial(),
  packs: z.record(z.string().refine((id) => PACK_IDS.includes(id), 'unknown product'), contents),
  packBonus: z.number().int().min(0).max(500),
  deals: z.record(z.string().refine((k) => DEAL_KEYS.includes(k), 'unknown deal'), contents),
  balloon: z.array(count(100_000)).length(BALLOON_CHESTS),
  duck: z.array(count(1_000_000)).length(4),
  week: z.array(prize).length(3),
  month: z.array(prize).length(3),
}).partial();
export type EconomyInput = z.infer<typeof economyInput>;

export interface Economy {
  lives: { max: number; minutes: number };
  cut: { maxPower: number; maxCoin: number; max: number; buyer: number };
  continue: { coinBalls: number; coinCost: number; coinCostAgain: number; video: boolean; videoBalls: number };
  packBonus: number;
  packs: (Contents & { id: string })[];
  deals: (Contents & { key: string })[];
  balloon: number[];
  duck: number[];
  week: Prize[];
  month: Prize[];
}

const ownContents = (p: (typeof SF_PRODUCTS)[number]): Contents => ({
  coins: p.coins, lifeMinutes: p.lifeMinutes, balls: p.balls, rocket: p.rocket, wand: p.wand, giant: p.giant, unlimited: p.unlimited,
});
const plainPrize = (p: Prize): Prize => ({ coins: p.coins, rockets: p.rockets, lifeMinutes: p.lifeMinutes });

/** The game's own values, as in 1.10. */
export const ECONOMY_DEFAULT: Economy = {
  lives: { max: 5, minutes: 30 },
  cut: { maxPower: 0.1, maxCoin: 0.1, max: 0.14, buyer: 0.5 },
  continue: { coinBalls: 5, coinCost: 900, coinCostAgain: 1900, video: false, videoBalls: 3 },
  packBonus: 0,
  packs: SF_PRODUCTS.filter((p) => !p.noAds).map((p) => ({ id: p.id, ...ownContents(p) })),
  deals: DEALS,
  balloon: BALLOON_COINS,
  duck: PRIZES.duck.map((p) => p.coins),
  week: PRIZES.week.slice(0, 3).map(plainPrize),
  month: PRIZES.month.slice(0, 3).map(plainPrize),
};

/** What is stored, read leniently: anything that does not parse is dropped field by field, its default stays. */
export function inputOf(raw: unknown): EconomyInput {
  if (!raw || typeof raw !== 'object') return {};
  const out: Record<string, unknown> = {};
  const shape = economyInput.shape;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const field = shape[k as keyof typeof shape];
    if (!field) continue;
    const ok = field.safeParse(v);
    if (ok.success && ok.data !== undefined) out[k] = ok.data;
  }
  return out as EconomyInput;
}

/** The whole economy: the owner's values over the game's own. */
export function economyOf(input: EconomyInput): Economy {
  const d = ECONOMY_DEFAULT;
  const bonus = input.packBonus ?? d.packBonus;
  const withBonus = (c: Contents) => ({ ...c, coins: Math.round((c.coins * (100 + bonus)) / 100) });
  return {
    lives: { ...d.lives, ...input.lives },
    cut: { ...d.cut, ...input.cut },
    continue: { ...d.continue, ...input.continue },
    packBonus: bonus,
    packs: d.packs.map((p) => ({ ...withBonus({ ...p, ...input.packs?.[p.id] }), id: p.id })),
    deals: d.deals.map((p) => ({ ...withBonus({ ...p, ...input.deals?.[p.key] }), key: p.key })),
    balloon: input.balloon ?? d.balloon,
    duck: input.duck ?? d.duck,
    week: input.week ?? d.week,
    month: input.month ?? d.month,
  };
}

/** The prizes of the lists and the Duck Race, as service.ts gives them. */
export function prizeTableOf(e: Economy): PrizeTable {
  const none: Prize = { coins: 0, rockets: 0, lifeMinutes: 0 };
  const cup = (p: Prize): Prize => ({ ...p, cup: true });
  return {
    week: [e.week[0], e.week[1], e.week[2], none],
    month: [cup(e.month[0]), cup(e.month[1]), cup(e.month[2]), none],
    duck: [0, 1, 2, 3].map((i) => ({ coins: e.duck[i], rockets: 0, lifeMinutes: 0 })) as PrizeTable['duck'],
  };
}
