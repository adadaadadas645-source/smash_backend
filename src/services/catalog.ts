/**
 * What each store product gives: the same table as ShopCatalog.Items in the game
 * (Assets/Scripts/UI/Data/Shop.cs) and docs/REVENUECAT_VE_SATIN_ALMA.md. The server answers
 * with this, never with what the game sends. Minutes; -1 is for good.
 */
export interface Product {
  id: string;
  once: boolean;
  coins: number;
  heartsMin: number;
  noAdsMin: number;
  giant: number;
  bombs: number;
  wand: number;
  unlimited: number;
  /** Set when bought as an offer (OFFERS): what is granted is the offer's, the store product its base. */
  offer?: string;
}

const H = 60;
const D = 24 * 60;

const p = (id: string, coins: number, heartsMin = 0, noAdsMin = 0, giant = 0, bombs = 0, once = false, wand = 0, unlimited = 0): Product => ({ id, once, coins, heartsMin, noAdsMin, giant, bombs, wand, unlimited });

export const PRODUCTS: Record<string, Product> = Object.fromEntries(
  [
    p('gold_1000', 1000),
    p('gold_5000', 5000),
    p('gold_10000', 10000),
    p('gold_25000', 25000),
    p('gold_50000', 50000),
    p('gold_100000', 100000),
    p('pack_starter', 1000, H, H, 1, 1),
    p('pack_gunner', 2000, 30, 0, 1, 0, false, 1, 0),
    p('pack_cannonball', 3000, 2 * H, 0, 1, 1, false, 1, 1),
    p('pack_siege', 10000, 3 * H, 0, 2, 2, false, 2, 2),
    p('pack_powder', 20000, 8 * H, 0, 3, 3, false, 3, 3),
    p('pack_fortress', 60000, 12 * H, 7 * D, 6, 6, false, 6, 6),
    p('pack_legend', 70000, 24 * H, -1, 10, 10, false, 10, 10),
    // The Comeback Offer under "Continue?" (+5 balls in the game): 1000 coins and 2 rockets.
    p('offer_welcome', 1000, 0, 0, 0, 2),
    // The two offers under "Continue?" in a level (each also adds +5 balls there, in the game only).
    p('offer_royal_deal', 0, H, 0, 2, 2),
    p('offer_special', 1000, 0, 0, 1, 0),
    p('remove_ads', 0, 0, -1, 0, 0, true),
    // The level campaigns (1+1 and the rest, Campaigns.cs): what each gives is the game's own table
    // (coins, boosters, the Wizard's powers); the server only checks the purchase is real and once.
    p('camp_one_plus_one', 0),
    p('camp_rocket_rush', 0),
    p('camp_bomb_blast', 0),
    p('camp_double_treasure', 0),
    p('camp_lightning_storm', 0),
    p('camp_giant_parade', 0),
    p('camp_earthquake', 0),
    p('camp_wizard_feast', 0),
    p('camp_magnet_madness', 0),
    p('camp_royal_mega', 0),
    // Goldie's piggy bank: the coins it holds are the game's (its save), not a fixed number.
    p('piggy_bank', 0),
  ].map((x) => [x.id, x]),
);

export const findProduct = (id: string): Product | null => PRODUCTS[id] ?? null;

/**
 * The packs under "Continue?" (ShopCatalog.Offers in the game, +5 balls there): no store products of their
 * own, each is bought as its `base` product (the store charges that price) and the game sends the offer's
 * id along. Only the offers of that base are taken, so an offer can never be had through another product.
 */
export const OFFERS: Record<string, { base: string; grant: Omit<Product, 'id' | 'once' | 'offer'> }> = {
  offer_rocket: { base: 'offer_royal_deal', grant: g(2500, { bombs: 3 }) },
  offer_magic: { base: 'offer_royal_deal', grant: g(2500, { wand: 3 }) },
  offer_giant: { base: 'offer_royal_deal', grant: g(2500, { giant: 3 }) },
  offer_unlimited: { base: 'offer_royal_deal', grant: g(2500, { unlimited: 3 }) },
  offer_coins_1000: { base: 'offer_welcome', grant: g(1000) },
  offer_coins_2500: { base: 'offer_special', grant: g(2500) },
  offer_coins_5000: { base: 'gold_5000', grant: g(5000) },
};

function g(coins: number, x: Partial<Pick<Product, 'giant' | 'bombs' | 'wand' | 'unlimited'>> = {}) {
  return { coins, heartsMin: 0, noAdsMin: 0, giant: x.giant ?? 0, bombs: x.bombs ?? 0, wand: x.wand ?? 0, unlimited: x.unlimited ?? 0 };
}

/** What a purchase of store product `id` grants: the offer's contents when `offer` is one of its offers, else the product's. */
export const resolveProduct = (id: string, offer?: string): Product | null => {
  const product = findProduct(id);
  if (!product || !offer) return product;
  const o = Object.prototype.hasOwnProperty.call(OFFERS, offer) ? OFFERS[offer] : undefined;
  if (!o || o.base !== id) return product;
  return { id, once: product.once, ...o.grant, offer };
};
