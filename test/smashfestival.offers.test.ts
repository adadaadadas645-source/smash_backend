import assert from 'node:assert/strict';
import { test } from 'node:test';
import { offersOf, SF_OFFERS_DEFAULT } from '../src/smashfestival/offers';

test('offers: defaults without a document; sensible fields win, the rest is left out', () => {
  assert.deepEqual(offersOf(undefined), SF_OFFERS_DEFAULT);
  const set = offersOf({
    campaignOn: false, campaignHours: 36, campaignGapHours: 'soon', noAdsAskAfter: 3, campaignFromLevel: 0,
    campaignPacks: ['pack_power', 'pack_large'], popular: ['coins_5000', 'pack_small'], failPick: 'yes',
  });
  assert.equal(set.campaignOn, false);
  assert.equal(set.campaignHours, 36);
  assert.equal(set.campaignGapHours, 18);
  assert.equal(set.noAdsAskAfter, 3);
  assert.equal(set.campaignFromLevel, 10);
  assert.equal(set.failPick, true);
  assert.deepEqual(set.campaignPacks, ['pack_power', 'pack_large']);
  assert.deepEqual(set.popular, ['coins_5000', 'pack_small']);
});

test('offers: a campaign takes only shop bundles; Most Popular never Remove Ads or a Continue offer', () => {
  assert.deepEqual(offersOf({ campaignPacks: ['pack_power', 'offer_wand'] }).campaignPacks, []);
  assert.deepEqual(offersOf({ campaignPacks: ['coins_1000'] }).campaignPacks, []);
  assert.deepEqual(offersOf({ popular: ['remove_ads'] }).popular, []);
  assert.deepEqual(offersOf({ popular: ['offer_coins'] }).popular, []);
  assert.deepEqual(offersOf({ campaignPacks: 'pack_power' }).campaignPacks, []);
});
