import { db } from '../firebase';
import { config } from '../config';
import { mailOwner } from './mailer';

/**
 * A mail for every purchase of both games (Kingdom Smash and Smash Festival), with all there is to know: who, what,
 * what it gave, the price, where, when, the store's numbers. Called after a purchase is granted, never awaited.
 */
export interface Sale {
  game: 'Kingdom Smash' | 'Smash Festival';
  platform: 'iOS' | 'Android';
  playerId: string;
  /** The players' collection, to read their name, username, country and level. */
  playersCollection: string;
  productId: string;
  contents?: object | null;
  /** What the store charged, when known (Apple says it; the game tells it on Android from 1.12 on). */
  price?: number | null;
  currency?: string | null;
  /** The shop's own price in the game, when the store's is not known. */
  listPrice?: string | null;
  country?: string | null;
  environment?: string | null;
  orderId?: string | null;
  transactionId?: string | null;
  at?: number;
}

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
const NAMES: Record<string, string> = {
  coins: 'Altın', lifeMinutes: 'Sınırsız can (dk)', heartsMin: 'Sınırsız can (dk)', balls: 'Top', rocket: 'Roket', bombs: 'Bomba',
  wand: 'Sihirli değnek', giant: 'Dev top', unlimited: 'Sınırsız güç', noAds: 'Reklamsız', noAdsMin: 'Reklamsız (dk, -1 süresiz)',
};

export function saleText(s: Sale, player: Record<string, unknown> | undefined) {
  // Only what the store calls a test (sandbox, license tester, Xcode) is one; unknown counts as real.
  const test = !!s.environment && /sandbox|test|xcode/i.test(s.environment);
  const price = s.price != null && s.currency ? `${s.price.toLocaleString('tr-TR', { maximumFractionDigits: 2 })} ${s.currency}` : s.listPrice ? `${s.listPrice} (oyundaki liste fiyatı)` : 'bilinmiyor';
  const who = String(player?.username ?? player?.name ?? s.playerId);
  const gave = Object.entries((s.contents ?? {}) as Record<string, unknown>)
    .filter(([k, v]) => k !== 'id' && k !== 'once' && v !== 0 && v !== false && v != null && typeof v !== 'object')
    .map(([k, v]) => `${NAMES[k] ?? k}: ${v === true ? 'evet' : v}`);
  const rows: [string, unknown][] = [
    ['Oyun', `${s.game} (${s.platform})`],
    ['Ürün', s.productId],
    ['Fiyat', price],
    ['Verilen', gave.join(', ') || '—'],
    ['Oyuncu', `${who} (${s.playerId})`],
    ['Oyundaki isim', player?.name ?? '—'],
    ['Kullanıcı adı', player?.username ?? '—'],
    ['Ülke', s.country ?? player?.country ?? '—'],
    ['Geçtiği bölüm', player?.passed ?? player?.level ?? '—'],
    ['Daha önceki satın alma', player?.purchaseCount ?? '—'],
    ['Ortam', test ? `TEST (${s.environment})` : s.environment ?? 'production'],
    ['Sipariş', s.orderId ?? s.transactionId ?? '—'],
    ['Zaman', new Date(s.at ?? Date.now()).toLocaleString('tr-TR', { timeZone: 'Europe/Istanbul' })],
  ];
  const subject = `${test ? '[TEST] ' : ''}💰 ${s.game} ${s.platform}: ${who} ${s.productId} aldı — ${price}`;
  const html = `<h2 style="font-family:sans-serif">${esc(subject)}</h2><table style="font-family:sans-serif;border-collapse:collapse">${rows
    .map(([k, v]) => `<tr><td style="padding:6px 14px 6px 0;color:#667"><b>${esc(k)}</b></td><td style="padding:6px 0">${esc(v)}</td></tr>`).join('')}</table>`;
  const text = rows.map(([k, v]) => `${k}: ${v}`).join('\n');
  return { subject, html, text, test: !!test };
}

export function mailSale(s: Sale): void {
  void (async () => {
    const player = (await db.collection(s.playersCollection).doc(s.playerId).get().catch(() => null))?.data();
    const m = saleText(s, player);
    if (m.test && !config.mail.testSales) return;
    await mailOwner(m.subject, m.html, m.text);
  })().catch(() => undefined);
}
