import { createHash } from 'crypto';
import { db, FieldValue, Timestamp } from '../firebase';
import { AppError } from '../middleware/errorHandler';
import { ProductPurchase } from '../services/googlePlay';
import { parseUnityReceipt, signatureValid } from '../services/receipt';
import { currentContext } from '../utils/context';
import { findSfProduct, SF_LIST_PRICES, SfProduct } from './catalog';
import { mailSale } from '../services/saleMail';
import { checkSfPurchase, sfPlay } from './play';
import { sf, sfLog } from './store';

/**
 * A Smash Festival purchase, checked once and given once.
 *
 * smash_festival_purchases/{sha256(purchaseToken)}: who it went to, what Google said, what was given.
 * The token's hash is the document's id, so one purchase is never given to two players, nor twice.
 *
 * Checked with the Google Play Developer API when it can be asked, else by the signature Google put on
 * the purchase (SMASH_FESTIVAL_PLAY_LICENSE_KEY). With neither the answer is 503: the game keeps the
 * purchase open and asks again later.
 */
export type SfPurchaseStatus = 'granted' | 'already_granted' | 'pending' | 'rejected';

export interface SfPurchaseAnswer {
  status: SfPurchaseStatus;
  /** Hand it over, unless this phone already did for this tokenHash. */
  grant: boolean;
  productId: string;
  orderId: string | null;
  tokenHash: string;
  environment: string;
  verifiedBy: string;
  reason?: string;
  contents: SfProduct | null;
}

const environmentOf = (g: ProductPurchase | null) => (!g ? 'unknown' : g.purchaseType === undefined ? 'production' : g.purchaseType === 0 ? 'test' : g.purchaseType === 1 ? 'promo' : 'other');

export async function verifySfPurchase(playerId: string, input: { receipt: string; productId?: string; price?: number; currency?: string }): Promise<SfPurchaseAnswer> {
  const parsed = parseUnityReceipt(input.receipt);
  const bought = parsed.purchase;
  const tokenHash = createHash('sha256').update(bought.purchaseToken).digest('hex');
  const base = { productId: bought.productId, orderId: bought.orderId, tokenHash };
  const no = (reason: string): SfPurchaseAnswer => ({ ...base, status: 'rejected', grant: false, environment: 'unknown', verifiedBy: 'none', reason, contents: null });

  if (bought.packageName !== sfPlay.packageName) {
    sfLog('purchase_rejected', playerId, { ...base, reason: 'wrong_package', packageName: bought.packageName }, 'warn');
    return no('wrong_package');
  }
  const product = findSfProduct(bought.productId);
  if (!product) throw new AppError(400, 'unknown_product');

  const ref = sf.purchases().doc(tokenHash);
  const seen = await ref.get();
  if (seen.exists) return fromRecord(seen, playerId, product, base);

  let google: ProductPurchase | null = null;
  let verifiedBy = '';
  let fault: string | null = null;
  const check = await checkSfPurchase(bought.productId, bought.purchaseToken);
  if (check.kind === 'ok') {
    google = check.purchase;
    verifiedBy = 'google_api';
  } else if (check.kind === 'not_found') {
    verifiedBy = 'google_api';
    fault = 'google_unknown_token';
  } else if (sfPlay.licenseKey) {
    verifiedBy = 'signature';
    if (!parsed.signature || !signatureValid(parsed.signedData, parsed.signature, sfPlay.licenseKey)) fault = 'bad_signature';
  } else {
    sfLog('purchase_unchecked', playerId, { ...base, reason: check.reason }, 'error');
    throw new AppError(503, 'verification_unavailable');
  }

  const environment = environmentOf(google);
  // Google signs purchaseState 0 (bought) and 4 (waiting for a slow payment); its API says 0, 1 (canceled), 2 (waiting).
  const state = google ? google.purchaseState : bought.purchaseState;
  if (!fault && (google ? state === 2 : state === 4 || state === 2)) {
    sfLog('purchase_pending', playerId, base);
    return { ...base, status: 'pending', grant: false, environment, verifiedBy, contents: product };
  }
  if (!fault && state === 1) fault = 'canceled';
  if (!fault && google?.orderId && bought.orderId && google.orderId !== bought.orderId) fault = 'order_mismatch';
  if (!fault && environment === 'test' && !sfPlay.allowTest) fault = 'test_purchase_not_allowed';

  const orderId = google?.orderId ?? bought.orderId;
  const when = bought.purchaseTime ?? (Number(google?.purchaseTimeMillis) || null);
  const record = {
    tokenHash,
    playerId,
    owners: [playerId],
    productId: product.id,
    orderId,
    status: fault ? 'rejected' : 'granted',
    reason: fault,
    once: product.once,
    environment,
    verifiedBy,
    google,
    contents: fault ? null : product,
    purchasedAt: when ? Timestamp.fromMillis(when) : null,
    createdAt: Timestamp.now(),
    appVersion: currentContext()?.appVersion ?? null,
    requestId: currentContext()?.requestId ?? null,
  };
  const raced = await writeOnce(ref, record, playerId, fault ? null : product);
  if (raced) return fromRecord(raced, playerId, product, base);

  if (fault) {
    sfLog('purchase_rejected', playerId, { ...base, reason: fault, verifiedBy }, 'warn');
    return { ...no(fault), environment, verifiedBy };
  }
  sfLog('purchase_granted', playerId, { ...base, orderId, environment, verifiedBy });
  mailSale({
    game: 'Smash Festival', platform: 'Android', playerId, playersCollection: sf.players().path, productId: product.id, contents: product,
    price: input.price ?? null, currency: input.currency ?? null, listPrice: SF_LIST_PRICES[product.id] ?? null,
    country: google?.regionCode ?? null, environment, orderId,
  });
  return { ...base, orderId, status: 'granted', grant: true, environment, verifiedBy, contents: product };
}

/** The purchase's one document, and the buyer's count when it was given; what was already there when another was faster. */
export function writeOnce(ref: FirebaseFirestore.DocumentReference, record: Record<string, unknown>, playerId: string, given: SfProduct | null) {
  return db.runTransaction(async (tx) => {
    const again = await tx.get(ref);
    if (again.exists) return again;
    tx.create(ref, record);
    if (given)
      tx.update(sf.players().doc(playerId), {
        purchaseCount: FieldValue.increment(1),
        lastPurchaseAt: FieldValue.serverTimestamp(),
        lastPurchaseProduct: given.id,
        ...(given.noAds ? { noAds: true } : {}),
      });
    return null;
  });
}

/** Asked about before: answered from what was written then. */
export async function fromRecord(
  snap: FirebaseFirestore.DocumentSnapshot,
  playerId: string,
  product: SfProduct,
  base: { productId: string; orderId: string | null; tokenHash: string },
): Promise<SfPurchaseAnswer> {
  const rec = snap.data()!;
  const common = { ...base, orderId: rec.orderId as string | null, environment: rec.environment as string, verifiedBy: 'record' };
  if (rec.status !== 'granted') return { ...common, status: 'rejected', grant: false, reason: rec.reason ?? 'rejected', contents: null };
  const mine = (rec.owners as string[]).includes(playerId);
  if (!mine && !rec.once) {
    sfLog('purchase_rejected', playerId, { ...base, reason: 'already_used', owner: rec.playerId }, 'warn');
    return { ...common, status: 'rejected', grant: false, reason: 'already_used', contents: null };
  }
  if (!mine) {
    // Remove Ads after a new install: the same store account owns it, so it comes along to the new player.
    await snap.ref.update({ owners: FieldValue.arrayUnion(playerId), playerId, movedAt: FieldValue.serverTimestamp() });
    if (product.noAds) await sf.players().doc(playerId).update({ noAds: true });
    sfLog('purchase_moved', playerId, { ...base, from: rec.playerId });
  }
  return { ...common, status: 'already_granted', grant: true, contents: product };
}
