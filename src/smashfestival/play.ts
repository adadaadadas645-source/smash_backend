import { GoogleAuth } from 'google-auth-library';
import { config } from '../config';
import { ProductPurchase } from '../services/googlePlay';
import { logger } from '../utils/logger';
import { errorInfo } from '../utils/safeLog';
import { pickServiceAccountKey } from './playKey';

/**
 * Smash Festival's own Google Play settings. It is published in the app com.blocks.boom, so the other
 * game's ANDROID_PACKAGE_NAME, GOOGLE_PLAY_LICENSE_KEY and ALLOW_TEST_PURCHASES are not used here.
 *
 * SMASH_FESTIVAL_PLAY_LICENSE_KEY          Play Console, Blocks Boom! → Monetization setup → Licensing
 * SMASH_FESTIVAL_PLAY_SERVICE_ACCOUNT_KEY  optional; without it the server's own service account asks
 *                                          (it has to be invited to Blocks Boom! in Play Console)
 * SMASH_FESTIVAL_ALLOW_TEST_PURCHASES      licence testers' purchases are given unless this is "false"
 */
const picked = pickServiceAccountKey([
  ['SMASH_FESTIVAL_PLAY_SERVICE_ACCOUNT_KEY', process.env.SMASH_FESTIVAL_PLAY_SERVICE_ACCOUNT_KEY],
  ['GOOGLE_PLAY_SERVICE_ACCOUNT_KEY', process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_KEY],
  ['FIREBASE_SERVICE_ACCOUNT_KEY', config.firebase.serviceAccountKey],
]);
if (picked.skipped.length) logger.warn({ skipped: picked.skipped }, 'smash-festival: service account key not a valid JSON key, skipped');

export const sfPlay = {
  packageName: process.env.SMASH_FESTIVAL_PACKAGE_NAME || 'com.blocks.boom',
  licenseKey: process.env.SMASH_FESTIVAL_PLAY_LICENSE_KEY || null,
  serviceAccountKey: picked.key,
  allowTest: process.env.SMASH_FESTIVAL_ALLOW_TEST_PURCHASES !== 'false',
};

export type SfPlayCheck = { kind: 'ok'; purchase: ProductPurchase } | { kind: 'not_found' } | { kind: 'unavailable'; reason: string };

/** What an error from Google means: the purchase is not real, or Google could not be asked. */
export function playError(status: number | undefined, body: unknown): SfPlayCheck {
  if (status === 401 || status === 403) return { kind: 'unavailable', reason: 'no_permission' };
  // The app itself not found for this account says nothing about the purchase.
  if (status === 404 && /applicationNotFound|package name/i.test(JSON.stringify(body ?? ''))) return { kind: 'unavailable', reason: 'app_not_found' };
  if (status === 400 || status === 404 || status === 410) return { kind: 'not_found' };
  return { kind: 'unavailable', reason: 'google_error' };
}

let auth: GoogleAuth | null = null;

export async function checkSfPurchase(productId: string, token: string): Promise<SfPlayCheck> {
  if (!sfPlay.serviceAccountKey) return { kind: 'unavailable', reason: 'no_service_account' };
  try {
    auth ??= new GoogleAuth({ credentials: JSON.parse(sfPlay.serviceAccountKey), scopes: ['https://www.googleapis.com/auth/androidpublisher'] });
    const url =
      `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${encodeURIComponent(sfPlay.packageName)}` +
      `/purchases/products/${encodeURIComponent(productId)}/tokens/${encodeURIComponent(token)}`;
    const res = await auth.request<ProductPurchase>({ url, method: 'GET', timeout: 10000, retry: true });
    return { kind: 'ok', purchase: res.data };
  } catch (err) {
    const response = (err as { response?: { status?: number; data?: unknown } }).response;
    const answer = playError(response?.status, response?.data);
    logger.warn({ productId, status: response?.status, answer, err: errorInfo(err) }, 'smash-festival: Google Play check failed');
    return answer;
  }
}
