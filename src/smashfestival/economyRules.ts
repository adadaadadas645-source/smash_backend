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
 *   pieces           how sturdy the pieces are against the ball (BSSmashObject): the overall factor, one step's worth, the blow
 *                    that breaks a jar, and per kind its steps (a big piece of it: notchesBig) and its weight (1 = as now)
 *   music            the game's music: music_game (as always), music_game2 or music_game3 (a phone without that file plays
 *                    music_game)
 */
/**
 * balls: every setting of the measure that deals a level's balls (the game's BSGameManager.DealBalls, BSBackend.Learn,
 * BSLevelBalls.Bonus), as in 1.10:
 *   minFactor, maxFactor    the player's factor stays between these (0.6, 1.15)
 *   targetSpare             a win with this share of the balls left over is "just right" (0.08)
 *   learnWin, learnLose     how far the factor moves toward what a level showed, after a win / a loss (0.6, 0.5)
 *   loseExtra               a loss asks for this much more on top of the share of pieces left (0.1)
 *   aimLearn                a loss teaches only when at least this share of the shots met the table (0.6)
 *   powerBalls              a power used counts as this many balls needed (2)
 *   minBalls                never fewer balls than this (5); capToFile: never more than the level's file has, gifts aside
 *   firstBalls, firstFloor  levels 1-10's own numbers and the most the measure takes from them (0.85 = 15%)
 *   firstLostBalls          levels 1-10 lost twice: this many more (3)
 *   giftLevels, giftBalls   the first N levels give this many more to everyone (6, 5); extra: [{level, balls}] the same for one level
 *   earlyLevels, earlyBalls up to level N a level's own balls count as at most M before the measure (15, 16)
 *   lost2Factor, lost3Factor a level lost twice / three times deals at least this factor (1, 1.1)
 *   powerCutPer, powerCutFree   the cut for powers held: this much each past the first N (0.03, 2)
 *   coinCutBase, coinCutPer1000 the cut for coins past a "Continue?"'s price: this, and this much more each 1000 (0.03, 0.02)
 *   bonusFrom, bonusPer, bonusMax   a retry's balls: from N pieces left, one each M, at most K (8, 4, 6)
 *   aimFull, aimHalf        ... all of it when this share of the shots met the table, half of it from this share, else none (0.8, 0.6)
 */
export interface BallsSettings {
  minFactor: number; maxFactor: number; targetSpare: number; learnWin: number; learnLose: number; loseExtra: number; aimLearn: number;
  powerBalls: number; minBalls: number; capToFile: boolean; firstBalls: number[]; firstFloor: number; firstLostBalls: number;
  giftLevels: number; giftBalls: number; earlyLevels: number; earlyBalls: number; extra: { level: number; balls: number }[];
  lost2Factor: number; lost3Factor: number; powerCutPer: number; powerCutFree: number; coinCutBase: number; coinCutPer1000: number;
  bonusFrom: number; bonusPer: number; bonusMax: number; aimFull: number; aimHalf: number;
}
export const BALLS_DEFAULT: BallsSettings = {
  minFactor: 0.6, maxFactor: 1.15, targetSpare: 0.08, learnWin: 0.6, learnLose: 0.5, loseExtra: 0.1, aimLearn: 0.6,
  powerBalls: 2, minBalls: 5, capToFile: true, firstBalls: [6, 6, 6, 8, 9, 11, 8, 12, 12, 15], firstFloor: 0.85, firstLostBalls: 3,
  giftLevels: 6, giftBalls: 5, earlyLevels: 15, earlyBalls: 16, extra: [{ level: 15, balls: 4 }],
  lost2Factor: 1, lost3Factor: 1.1, powerCutPer: 0.03, powerCutFree: 2, coinCutBase: 0.03, coinCutPer1000: 0.02,
  bonusFrom: 8, bonusPer: 4, bonusMax: 6, aimFull: 0.8, aimHalf: 0.6,
};
const share = z.number().min(0).max(1);
const ballsInput = z.object({
  minFactor: z.number().min(0.2).max(1), maxFactor: z.number().min(0.5).max(3), targetSpare: z.number().min(0).max(0.5),
  learnWin: share, learnLose: share, loseExtra: z.number().min(0).max(1), aimLearn: share,
  powerBalls: z.number().int().min(0).max(10), minBalls: z.number().int().min(1).max(50), capToFile: z.boolean(),
  firstBalls: z.array(z.number().int().min(1).max(100)).min(1).max(30), firstFloor: share, firstLostBalls: z.number().int().min(0).max(20),
  giftLevels: z.number().int().min(0).max(100), giftBalls: z.number().int().min(0).max(30),
  earlyLevels: z.number().int().min(0).max(100), earlyBalls: z.number().int().min(1).max(100),
  extra: z.array(z.object({ level: z.number().int().min(1).max(100_000), balls: z.number().int().min(0).max(50) })).max(200),
  lost2Factor: z.number().min(0.2).max(3), lost3Factor: z.number().min(0.2).max(3),
  powerCutPer: share, powerCutFree: z.number().int().min(0).max(50), coinCutBase: share, coinCutPer1000: share,
  bonusFrom: z.number().int().min(0).max(200), bonusPer: z.number().int().min(1).max(50), bonusMax: z.number().int().min(0).max(50),
  aimFull: share, aimHalf: share,
}).partial().refine((b) => b.minFactor === undefined || b.maxFactor === undefined || b.minFactor <= b.maxFactor, 'minFactor > maxFactor');

/**
 * personal: each player's shop to their liking (personal.ts). swapToFavorite: in a pack without the player's favourite power
 * (from what they bought, with money or coins, and used), its biggest power becomes that one ("3 rockets" -> "3 giant balls"),
 * in the shop's packs, the deals and the "Continue?" offers as chosen in swapIn. continueByFavorite: "Continue?" shows the
 * offer of that power first. continueFirst: this offer first for everyone (a player's own setting wins). Off: as in 1.10.
 */
export const POWERS = ['rocket', 'wand', 'giant', 'unlimited'] as const;
export type Power = (typeof POWERS)[number];
export const OFFER_IDS = ['pack_comeback', 'offer_coins', 'offer_wand', 'offer_giant', 'offer_unlimited', 'offer_power'] as const;
export const OFFER_OF: Record<Power, string> = { rocket: 'pack_comeback', wand: 'offer_wand', giant: 'offer_giant', unlimited: 'offer_unlimited' };
export interface PersonalSettings { swapToFavorite: boolean; continueByFavorite: boolean; swapIn: ('packs' | 'deals' | 'offers')[] }
export const PERSONAL_DEFAULT: PersonalSettings = { swapToFavorite: false, continueByFavorite: false, swapIn: ['packs', 'deals', 'offers'] };

export const MUSICS = ['music_game', 'music_game2', 'music_game3'] as const;
export const BALLOON_CHESTS = 35;
export const BALLOON_COINS = [30, 35, 45, 55, 65, 75, 90, 100, 110, 125, 140, 155, 170, 190, 240, 260, 280, 300, 320, 340, 360, 380, 400, 420, 450, 470, 490, 510, 530, 550, 580, 610, 640, 680, 900];

export interface Contents { coins: number; lifeMinutes: number; balls: number; rocket: number; wand: number; giant: number; unlimited: number }
const DEALS: (Contents & { key: string })[] = [
  ['welcome', 1500, 1, 2, 0, 0, 0], ['special_rocket', 1200, 2, 3, 0, 0, 0], ['lucky_giant', 1300, 2, 0, 0, 2, 0],
  ['mega_unlimited', 1400, 4, 0, 0, 0, 2], ['lucky_rocket', 1250, 3, 2, 0, 0, 0], ['treasure_giant', 1350, 5, 0, 0, 2, 0],
  ['mega_wand', 1450, 2, 0, 2, 0, 0], ['special_unlimited', 1300, 1, 0, 0, 0, 2], ['treasure_rocket', 1450, 4, 2, 0, 0, 0],
].map(([key, coins, hours, rocket, wand, giant, unlimited]) => ({ key: key as string, coins: coins as number, lifeMinutes: (hours as number) * 60, balls: 0, rocket: rocket as number, wand: wand as number, giant: giant as number, unlimited: unlimited as number }));

export interface PieceKind { type: number; name: string; notches: number; notchesBig: number; mass: number }
/** As in BSSmashObject.NotchesOf (Dec 23 2026); mass a factor on the game's own weight. */
const PIECE_KINDS: PieceKind[] = [
  [1, 'teneke', 5], [2, 'külah', 7], [3, 'blok', 4], [11, 'kavanoz', 2], [12, 'kavanoz', 2], [13, 'kavanoz', 2], [14, 'kavanoz', 2],
  [15, 'kavanoz', 2], [16, 'kavanoz', 2], [21, 'taş', 2], [22, 'taş', 2], [31, 'kurt deliği', 0], [41, 'tahta kutu', 4], [42, 'kütük', 4],
  [51, 'TNT', 0], [61, 'buz', 5, 7], [62, 'buz', 5, 7],
].map(([type, name, notches, big]) => ({ type: type as number, name: name as string, notches: notches as number, notchesBig: (big ?? notches) as number, mass: 1 }));
export const PIECE_TYPE_IDS = PIECE_KINDS.map((k) => String(k.type));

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
  music: z.enum(MUSICS),
  personal: z.object({ swapToFavorite: z.boolean(), continueByFavorite: z.boolean(), swapIn: z.array(z.enum(['packs', 'deals', 'offers'])).max(3) }).partial(),
  continueFirst: z.enum(OFFER_IDS).or(z.literal('')),
  balls: ballsInput,
  pieces: z.object({
    sturdiness: z.number().min(0.5).max(3),
    notchStep: z.number().min(0).max(0.5),
    jarBreak: z.number().min(5).max(60),
    types: z.record(z.string().refine((t) => PIECE_TYPE_IDS.includes(t), 'unknown piece'), z.object({
      notches: z.number().int().min(0).max(20), notchesBig: z.number().int().min(0).max(20), mass: z.number().min(0.2).max(5),
    }).partial()),
  }).partial(),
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
  pieces: { sturdiness: number; notchStep: number; jarBreak: number; types: PieceKind[] };
  music: (typeof MUSICS)[number];
  balls: BallsSettings;
  personal: PersonalSettings;
  /** "Continue?"'s first offer ('' : by what is left on the table, as always). */
  continueFirst: string;
  /** The player's favourite power, when the answer was for one player ('' : not known). */
  favorite: string;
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
  pieces: { sturdiness: 1.12, notchStep: 0.1, jarBreak: 20, types: PIECE_KINDS },
  music: 'music_game',
  balls: BALLS_DEFAULT,
  personal: PERSONAL_DEFAULT,
  continueFirst: '',
  favorite: '',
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
    music: input.music ?? d.music,
    balls: { ...d.balls, ...input.balls },
    personal: { ...d.personal, ...input.personal },
    continueFirst: input.continueFirst ?? d.continueFirst,
    favorite: '',
    pieces: {
      sturdiness: input.pieces?.sturdiness ?? d.pieces.sturdiness,
      notchStep: input.pieces?.notchStep ?? d.pieces.notchStep,
      jarBreak: input.pieces?.jarBreak ?? d.pieces.jarBreak,
      types: d.pieces.types.map((k) => ({ ...k, ...input.pieces?.types?.[String(k.type)] })),
    },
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

/** A pack's powers moved to the favourite: when it has none of it, its biggest other power becomes it (count kept). */
export function swapToFavorite<T extends Contents>(c: T, fav: Power): T {
  if (c[fav] > 0) return c;
  let from: Power | null = null;
  for (const p of POWERS) if (p !== fav && c[p] > 0 && (!from || c[p] > c[from])) from = p;
  if (!from) return c;
  return { ...c, [fav]: c[from], [from]: 0 };
}

/** The favourite power from scores (bought with money 3 a power, with coins 2 a pack, used 1 a time); null when nothing. */
export function favoriteOf(scores: Partial<Record<Power, number>>): Power | null {
  let best: Power | null = null;
  for (const p of POWERS) if ((scores[p] ?? 0) > 0 && (!best || (scores[p] ?? 0) > (scores[best] ?? 0))) best = p;
  return best;
}

/** One player's economy: the global one, their own values over it, then their favourite's swaps and first offer. */
export function personalEconomy(global: EconomyInput, own: EconomyInput, fav: Power | null): Economy {
  const merged: EconomyInput = {
    ...global, ...own,
    ...(global.packs || own.packs ? { packs: mergeRecords(global.packs, own.packs) } : {}),
    ...(global.deals || own.deals ? { deals: mergeRecords(global.deals, own.deals) } : {}),
    ...(global.continue || own.continue ? { continue: { ...global.continue, ...own.continue } } : {}),
    ...(global.personal || own.personal ? { personal: { ...global.personal, ...own.personal } } : {}),
  };
  const e = economyOf(merged);
  e.favorite = fav ?? '';
  if (!fav) return e;
  const offers = new Set<string>(OFFER_IDS);
  // Only what the owner did not set by hand for this player is swapped.
  const mine = (id: string, list: 'packs' | 'deals') => !!own[list]?.[id];
  if (e.personal.swapToFavorite) {
    e.packs = e.packs.map((p) => {
      const where = offers.has(p.id) ? 'offers' : 'packs';
      return e.personal.swapIn.includes(where) && !mine(p.id, 'packs') ? swapToFavorite(p, fav) : p;
    });
    if (e.personal.swapIn.includes('deals')) e.deals = e.deals.map((d) => (mine(d.key, 'deals') ? d : swapToFavorite(d, fav)));
  }
  if (e.personal.continueByFavorite && !own.continueFirst) e.continueFirst = OFFER_OF[fav];
  return e;
}

function mergeRecords<T>(a?: Record<string, T>, b?: Record<string, T>): Record<string, T> {
  const out: Record<string, T> = { ...a };
  for (const [k, v] of Object.entries(b ?? {})) out[k] = { ...(out[k] as object), ...(v as object) } as T;
  return out;
}
