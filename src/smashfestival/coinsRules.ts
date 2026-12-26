import { z } from 'zod';

/** The coins' ledger's events, as the game sends them (coins.ts, Scripts/BSCoinLog.cs). */
export const coinEvent = z.object({
  i: z.number().int().min(1).max(2_000_000_000),
  t: z.number().int().min(0),
  d: z.number().int().min(-10_000_000).max(10_000_000).refine((d) => d !== 0),
  b: z.number().int().min(0).max(1_000_000_000),
  l: z.number().int().min(0).max(1_000_000).default(0),
  s: z.string().max(60).default('other'),
});
export const coinBatch = z.object({ events: z.array(coinEvent).min(1).max(200) });
export type CoinEvent = z.infer<typeof coinEvent>;

const KEEP = 200;
/** A source as a field name: letters, digits and _ only. */
export const sourceKey = (s: string) => (s.toLowerCase().replace(/[^a-z0-9_]/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'other');
export const dayOf = (t: number, now = Date.now()) => {
  const ms = t * 1000 > now - 60 * 86_400_000 && t * 1000 < now + 86_400_000 ? t * 1000 : now;
  return new Date(ms).toISOString().slice(0, 10);
};

/** What a batch adds, per day: coins in and out by source, times by source. */
export function sumByDay(events: CoinEvent[], now = Date.now()) {
  const days = new Map<string, { in: Record<string, number>; out: Record<string, number>; n: Record<string, number> }>();
  for (const e of events) {
    const day = dayOf(e.t, now);
    const k = sourceKey(e.s);
    const d = days.get(day) ?? { in: {}, out: {}, n: {} };
    if (e.d > 0) d.in[k] = (d.in[k] ?? 0) + e.d;
    else d.out[k] = (d.out[k] ?? 0) - e.d;
    d.n[k] = (d.n[k] ?? 0) + 1;
    days.set(day, d);
  }
  return days;
}

