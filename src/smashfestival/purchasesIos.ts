import { createHash } from 'crypto';
import { FieldValue, Timestamp } from '../firebase';
import { AppError } from '../middleware/errorHandler';
import { currentContext } from '../utils/context';
import { checkSfTransaction, sfApple } from './apple';
import { findSfIosProduct, SF_LIST_PRICES } from './catalog';
import { mailSale } from '../services/saleMail';
import { fromRecord, SfPurchaseAnswer, writeOnce } from './purchases';
import { sf, sfLog } from './store';

/**
 * A Smash Festival purchase on the App Store, checked once and given once: Google Play's twin
 * (purchases.ts) with its own endpoint and its own collection.
 *
 * smash_festival_purchases_ios/{sha256("ios:" + originalTransactionId)}. A coin pack's original
 * transaction is itself; Remove Ads keeps its own when it is restored, so it lands on the same document.
 *
 * Only the transaction's id comes from the game; all that counts is what Apple says about it. When
 * Apple cannot be asked the answer is 503: the game keeps the purchase open and asks again later.
 */
export async function verifySfIosPurchase(playerId: string, input: { productId?: string; transactionId: string }): Promise<SfPurchaseAnswer> {
  const hash = (id: string) => createHash('sha256').update(`ios:${id}`).digest('hex');
  const check = await checkSfTransaction(input.transactionId);
  if (check.kind === 'unavailable') {
    sfLog('purchase_ios_unchecked', playerId, { transactionId: input.transactionId, reason: check.reason }, 'error');
    throw new AppError(503, 'verification_unavailable');
  }
  const t = check.kind === 'ok' ? check.transaction : null;
  const original = t?.originalTransactionId || input.transactionId;
  const tokenHash = hash(original);
  const base = { productId: t?.productId ?? input.productId ?? '', orderId: t?.transactionId ?? input.transactionId, tokenHash };
  const environment = t?.environment === 'Production' ? 'production' : t?.environment === 'Sandbox' ? 'test' : 'unknown';
  const no = (reason: string): SfPurchaseAnswer => {
    sfLog('purchase_ios_rejected', playerId, { ...base, reason, environment }, 'warn');
    return { ...base, status: 'rejected', grant: false, environment, verifiedBy: 'apple_api', reason, contents: null };
  };
  if (!t) return no('apple_unknown_transaction');
  if (t.bundleId !== sfApple.bundleId) return no('wrong_bundle');
  const product = findSfIosProduct(t.productId);
  if (!product) throw new AppError(400, 'unknown_product');

  const ref = sf.purchasesIos().doc(tokenHash);
  const seen = await ref.get();
  if (seen.exists) {
    // The money was given back since: nothing more is handed over for it.
    if (t.revocationDate && seen.get('status') === 'granted') {
      await ref.update({ revokedAt: Timestamp.fromMillis(t.revocationDate), checkedAt: FieldValue.serverTimestamp() });
      return no('refunded');
    }
    return fromRecord(seen, playerId, product, base);
  }

  const fault = t.revocationDate ? 'refunded' : environment !== 'production' && !sfApple.allowSandbox ? 'test_purchase_not_allowed' : null;
  const raced = await writeOnce(
    ref,
    {
      tokenHash,
      playerId,
      owners: [playerId],
      productId: product.id,
      storeProductId: t.productId,
      orderId: t.transactionId,
      originalTransactionId: original,
      status: fault ? 'rejected' : 'granted',
      reason: fault,
      once: product.once,
      environment,
      verifiedBy: 'apple_api',
      apple: t,
      contents: fault ? null : product,
      purchasedAt: t.purchaseDate ? Timestamp.fromMillis(t.purchaseDate) : null,
      createdAt: Timestamp.now(),
      appVersion: currentContext()?.appVersion ?? null,
      requestId: currentContext()?.requestId ?? null,
    },
    playerId,
    fault ? null : product,
  );
  if (raced) return fromRecord(raced, playerId, product, base);
  if (fault) return no(fault);
  sfLog('purchase_ios_granted', playerId, { ...base, environment });
  mailSale({
    game: 'Smash Festival', platform: 'iOS', playerId, playersCollection: sf.players().path, productId: product.id, contents: product,
    price: t.price != null ? t.price / 1000 : null, currency: t.currency ?? null, listPrice: SF_LIST_PRICES[product.id] ?? null,
    country: t.storefront ?? null, environment, transactionId: t.transactionId, at: t.purchaseDate,
  });
  return { ...base, status: 'granted', grant: true, environment, verifiedBy: 'apple_api', contents: product };
}
