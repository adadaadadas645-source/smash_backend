import { FieldValue } from 'firebase-admin/firestore';
import { db } from '../firebase';
import { sf, sfLog } from './store';
import { sourceKey, sumByDay, type CoinEvent } from './coinsRules';
export { coinBatch } from './coinsRules';

/**
 * Every coin a player gets or spends, as the game writes it down (Scripts/BSCoinLog.cs) and sends in batches
 * (POST /me/coins). Each event is numbered by the phone: one sent twice is counted once.
 *
 *   smash_festival_coin_players/{playerId}  { seq, balance, level, lastAt, in: {source: coins}, out: {source: coins}, events: [last 200] }
 *   smash_festival_coin_days/{YYYY-MM-DD}   { in: {source: coins}, out: {source: coins}, n: {source: times}, players }
 */
const KEEP = 200;

export async function saveCoinEvents(playerId: string, events: CoinEvent[]): Promise<{ taken: number; seq: number }> {
  const ref = sf.coinPlayers().doc(playerId);
  const now = Date.now();
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const seq = (snap.get('seq') as number | undefined) ?? 0;
    const fresh = events.filter((e) => e.i > seq).sort((a, b) => a.i - b.i);
    if (!fresh.length) return { taken: 0, seq };
    const days = sumByDay(fresh, now);
    const seenDays = new Set<string>((snap.get('days') as string[] | undefined) ?? []);
    const totalIn: Record<string, FieldValue> = {}, totalOut: Record<string, FieldValue> = {};
    for (const [day, d] of days) {
      const inc = (o: Record<string, number>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, FieldValue.increment(v)]));
      // A map left empty is left out: with merge, an empty map would replace the totals already there.
      const some = (k: string, o: Record<string, number>) => (Object.keys(o).length ? { [k]: inc(o) } : {});
      tx.set(sf.coinDays().doc(day), { day, ...some('in', d.in), ...some('out', d.out), ...some('n', d.n), ...(seenDays.has(day) ? {} : { players: FieldValue.increment(1) }) }, { merge: true });
      for (const [k, v] of Object.entries(d.in)) totalIn[k] = FieldValue.increment(v);
      for (const [k, v] of Object.entries(d.out)) totalOut[k] = FieldValue.increment(v);
      seenDays.add(day);
    }
    const last = fresh[fresh.length - 1];
    const kept = [...((snap.get('events') as CoinEvent[] | undefined) ?? []), ...fresh.map((e) => ({ ...e, s: sourceKey(e.s) }))].slice(-KEEP);
    tx.set(ref, {
      playerId, seq: last.i, balance: last.b, level: last.l, lastAt: now, events: kept,
      days: [...seenDays].sort().slice(-60),
      ...(Object.keys(totalIn).length ? { in: totalIn } : {}), ...(Object.keys(totalOut).length ? { out: totalOut } : {}),
    }, { merge: true });
    return { taken: fresh.length, seq: last.i };
  }).then((r) => {
    if (r.taken) sfLog('coins_logged', playerId, { taken: r.taken });
    return r;
  });
}

// ---------------------------------------------------------------- the owner's view

export async function coinDays(count: number) {
  const snap = await sf.coinDays().orderBy('day', 'desc').limit(count).get();
  return snap.docs.map((d) => d.data() as { day: string; in?: Record<string, number>; out?: Record<string, number>; n?: Record<string, number>; players?: number });
}

/** The coins players hold now (as their last event said), at most 5000 players. */
export async function coinBalances() {
  const snap = await sf.coinPlayers().select('balance', 'lastAt').limit(5000).get();
  const all = snap.docs.map((d) => (d.get('balance') as number) ?? 0).sort((a, b) => a - b);
  const at = (q: number) => (all.length ? all[Math.min(all.length - 1, Math.floor(q * all.length))] : 0);
  const buckets = [0, 500, 1000, 2000, 5000, 10000, 25000, 50000, Infinity];
  const counts = buckets.slice(0, -1).map((lo, i) => ({ from: lo, to: buckets[i + 1], players: all.filter((v) => v >= lo && v < buckets[i + 1]).length }));
  return {
    players: all.length,
    average: all.length ? Math.round(all.reduce((s, v) => s + v, 0) / all.length) : 0,
    median: at(0.5), p90: at(0.9), max: all.at(-1) ?? 0, buckets: counts,
  };
}

export async function coinPlayer(playerId: string) {
  const d = await sf.coinPlayers().doc(playerId).get();
  return d.exists ? d.data() : null;
}
