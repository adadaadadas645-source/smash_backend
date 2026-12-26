import { z } from 'zod';
import { DEAL_KEYS } from './economyRules';

/**
 * What the owner puts on players' home pages when they choose (homeEvents.ts, Scripts/BSHomeEvents.cs): a deal of the
 * campaign (as the Welcome Deal comes: its card opens by itself, its badge stays for `hours`), or a page opened by itself
 * (the shop, a list, the champions, the balloon, the Duck Race, the Jump Race, Remove Ads, lives). For everyone or for
 * listed players, between two times, from/to a level, for buyers or not; each player sees each one once, at a quiet moment.
 */
export const PAGES = ['shop', 'rank', 'champions', 'balloon', 'duck', 'jump', 'noads', 'lives'] as const;
export const homeEventInput = z.object({
  kind: z.enum(['deal', 'page']),
  deal: z.enum(DEAL_KEYS as [string, ...string[]]).optional(),
  hours: z.number().int().min(1).max(24 * 14).default(24),
  page: z.enum(PAGES).optional(),
  start: z.number().int().min(0),
  end: z.number().int().min(0),
  to: z.enum(['all', 'players']).default('all'),
  players: z.array(z.string().min(1).max(64)).max(1000).default([]),
  fromLevel: z.number().int().min(1).max(100_000).default(1),
  toLevel: z.number().int().min(1).max(100_000).default(100_000),
  buyers: z.enum(['any', 'yes', 'no']).default('any'),
  active: z.boolean().default(true),
  note: z.string().trim().max(300).default(''),
}).refine((e) => (e.kind === 'deal' ? !!e.deal : !!e.page), 'deal or page').refine((e) => e.end > e.start, 'end before start');
export type HomeEvent = z.infer<typeof homeEventInput> & { id: string; createdAt: number };

/** Whether this player should see it now (seen ones aside). */
export function dueFor(e: HomeEvent, p: { id: string; level: number; buyer: boolean }, now = Date.now()): boolean {
  if (!e.active || now < e.start || now >= e.end) return false;
  if (e.to === 'players' && !e.players.includes(p.id)) return false;
  if (p.level < e.fromLevel || p.level > e.toLevel) return false;
  if (e.buyers === 'yes' && !p.buyer) return false;
  if (e.buyers === 'no' && p.buyer) return false;
  return true;
}
