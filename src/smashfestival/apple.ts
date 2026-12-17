import { createPrivateKey, sign } from 'crypto';
import { config } from '../config';
import { logger } from '../utils/logger';
import { errorInfo } from '../utils/safeLog';

/**
 * Smash Festival's own way to ask Apple about a purchase (App Store Server API). Nothing of the other
 * game's appStore.ts is used: the app is another one (its bundle id goes into the signed request).
 *
 * SMASH_FESTIVAL_IOS_BUNDLE_ID            the app on the App Store
 * SMASH_FESTIVAL_APPLE_IAP_KEY_ID         optional, with _ISSUER_ID and _PRIVATE_KEY (the .p8 text): without them the
 *                                         account's In-App Purchase key the server already has is used, as such a
 *                                         key is for every app of the account
 * SMASH_FESTIVAL_ALLOW_SANDBOX_PURCHASES  TestFlight's and App Review's purchases are given unless this is "false"
 */
const own = !!process.env.SMASH_FESTIVAL_APPLE_IAP_KEY_ID;
export const sfApple = {
  bundleId: process.env.SMASH_FESTIVAL_IOS_BUNDLE_ID || 'com.blocks.boom',
  keyId: own ? process.env.SMASH_FESTIVAL_APPLE_IAP_KEY_ID! : config.apple.keyId,
  issuerId: own ? process.env.SMASH_FESTIVAL_APPLE_IAP_ISSUER_ID || null : config.apple.issuerId,
  privateKey: own ? (process.env.SMASH_FESTIVAL_APPLE_IAP_PRIVATE_KEY || '').replace(/\\n/g, '\n') || null : config.apple.privateKey,
  allowSandbox: process.env.SMASH_FESTIVAL_ALLOW_SANDBOX_PURCHASES !== 'false',
};

const HOSTS = [
  // Only tests answer in Apple's place.
  process.env.NODE_ENV === 'test' && process.env.SMASH_FESTIVAL_APPLE_TEST_HOST ? `${process.env.SMASH_FESTIVAL_APPLE_TEST_HOST}/production` : 'https://api.storekit.itunes.apple.com',
  process.env.NODE_ENV === 'test' && process.env.SMASH_FESTIVAL_APPLE_TEST_HOST ? `${process.env.SMASH_FESTIVAL_APPLE_TEST_HOST}/sandbox` : 'https://api.storekit-sandbox.itunes.apple.com',
];

export interface SfTransaction {
  transactionId: string;
  originalTransactionId?: string;
  bundleId: string;
  productId: string;
  purchaseDate?: number;
  type?: string;
  environment?: string;
  revocationDate?: number;
  storefront?: string;
  price?: number;
  currency?: string;
}

export type SfAppleCheck = { kind: 'ok'; transaction: SfTransaction } | { kind: 'not_found' } | { kind: 'unavailable'; reason: string };

/** What Apple's two answers say together: production's counts first, and a purchase is unknown only when neither knows it. */
export function bothAnswers(production: SfAppleCheck, sandbox: SfAppleCheck): SfAppleCheck {
  if (production.kind === 'ok') return production;
  if (sandbox.kind === 'ok') return sandbox;
  return production.kind === 'unavailable' ? production : sandbox;
}

/** The payload of a JWS from Apple, read as it came: over TLS, in answer to our own signed request. */
export const readJws = <T>(jws: string): T => JSON.parse(Buffer.from(jws.split('.')[1] ?? '', 'base64url').toString('utf8')) as T;

let token: { value: string; until: number } | null = null;
function bearer(): string {
  const now = Math.floor(Date.now() / 1000);
  if (token && token.until > now) return token.value;
  const part = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const unsigned = `${part({ alg: 'ES256', kid: sfApple.keyId, typ: 'JWT' })}.${part({ iss: sfApple.issuerId, iat: now, exp: now + 1200, aud: 'appstoreconnect-v1', bid: sfApple.bundleId })}`;
  const signature = sign('sha256', Buffer.from(unsigned), { key: createPrivateKey(sfApple.privateKey!), dsaEncoding: 'ieee-p1363' });
  token = { value: `${unsigned}.${signature.toString('base64url')}`, until: now + 900 };
  return token.value;
}

async function ask(host: string, id: string): Promise<SfAppleCheck> {
  try {
    const res = await fetch(`${host}/inApps/v1/transactions/${encodeURIComponent(id)}`, { headers: { Authorization: `Bearer ${bearer()}` }, signal: AbortSignal.timeout(10_000) });
    if (res.status === 404) return { kind: 'not_found' };
    if (!res.ok) {
      logger.warn({ host, status: res.status }, 'smash-festival: App Store check failed');
      return { kind: 'unavailable', reason: res.status === 401 ? 'no_permission' : 'apple_error' };
    }
    const { signedTransactionInfo } = (await res.json()) as { signedTransactionInfo?: string };
    if (!signedTransactionInfo) return { kind: 'unavailable', reason: 'empty_answer' };
    return { kind: 'ok', transaction: readJws<SfTransaction>(signedTransactionInfo) };
  } catch (err) {
    logger.warn({ host, err: errorInfo(err) }, 'smash-festival: App Store check failed');
    return { kind: 'unavailable', reason: 'network' };
  }
}

export async function checkSfTransaction(id: string): Promise<SfAppleCheck> {
  if (!sfApple.keyId || !sfApple.issuerId || !sfApple.privateKey) return { kind: 'unavailable', reason: 'no_iap_key' };
  const [production, sandbox] = await Promise.all(HOSTS.map((h) => ask(h, id)));
  return bothAnswers(production, sandbox);
}
