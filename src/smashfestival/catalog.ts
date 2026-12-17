/**
 * What Smash Festival's products give: the same table as BSStore in the game (BSPowers.cs), and the
 * same ids as in Play Console (app com.blocks.boom). The server answers with this, never with what
 * the game sends. `balls` are added in the level the offer was bought in, by the game alone.
 */
export interface SfProduct {
  id: string;
  /** Bought once, owned for good. */
  once: boolean;
  coins: number;
  lifeMinutes: number;
  rocket: number;
  wand: number;
  giant: number;
  unlimited: number;
  balls: number;
  noAds: boolean;
}

const p = (id: string, coins: number, more: Partial<SfProduct> = {}): SfProduct => ({
  id, once: false, coins, lifeMinutes: 0, rocket: 0, wand: 0, giant: 0, unlimited: 0, balls: 0, noAds: false, ...more,
});

export const SF_PRODUCTS: SfProduct[] = [
  p('pack_starter', 1000, { lifeMinutes: 60, rocket: 2 }),
  p('pack_power', 2000, { rocket: 2, wand: 3, giant: 2, unlimited: 2 }),
  p('pack_small', 5000, { lifeMinutes: 60, wand: 2, giant: 1 }),
  p('pack_medium', 10000, { lifeMinutes: 360, wand: 4, giant: 3, unlimited: 2 }),
  p('pack_large', 25000, { lifeMinutes: 1440, rocket: 7, wand: 7, giant: 7, unlimited: 7 }),
  p('coins_1000', 1000),
  p('coins_5000', 5000),
  p('coins_10000', 10000),
  p('coins_25000', 25000),
  p('coins_50000', 50000),
  p('coins_100000', 100000),
  p('pack_comeback', 2500, { rocket: 3, balls: 5 }),
  p('offer_coins', 1000, { balls: 5 }),
  p('offer_wand', 2500, { wand: 3, balls: 5 }),
  p('offer_giant', 2500, { giant: 3, balls: 5 }),
  p('offer_unlimited', 2500, { unlimited: 2, balls: 5 }),
  p('offer_power', 2000, { rocket: 2, wand: 3, giant: 2, unlimited: 2, balls: 5 }),
  p('remove_ads', 0, { once: true, noAds: true }),
];

export const findSfProduct = (id: string): SfProduct | undefined => SF_PRODUCTS.find((x) => x.id === id);

/**
 * On the App Store a product id is one of a kind in the whole developer account, and the other game
 * already has pack_starter and remove_ads: there every id of this game carries this before it.
 */
export const IOS_PREFIX = 'com.blocks.boom.';
export const findSfIosProduct = (id: string): SfProduct | undefined =>
  id.startsWith(IOS_PREFIX) ? findSfProduct(id.slice(IOS_PREFIX.length)) : undefined;
