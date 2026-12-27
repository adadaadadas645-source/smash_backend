import { z } from 'zod';

/**
 * Pushes to Smash Festival players while the game is closed (push.ts): one player, a list of up to MAX_LIST, or everyone
 * with a token. A player is named by their id (p_…) or their account's username.
 */
export const MAX_LIST = 100;

export const pushTokenSchema = z.object({
  token: z.string().min(32).max(4096).regex(/^[A-Za-z0-9:_\-]+$/),
  env: z.enum(['sandbox', 'production', 'fcm']),
});

const text = (max: number) => z.string().trim().min(1).max(max);

export const pushSendSchema = z.object({
  /** "all": everyone with a token; "players": those in `players`. */
  to: z.enum(['all', 'players']),
  players: z.preprocess(
    (v) => (typeof v === 'string' ? v.split(/[\s,;]+/) : v),
    z.array(z.string().trim()).transform((a) => [...new Set(a.filter(Boolean))]).pipe(z.array(z.string().min(1).max(64)).max(MAX_LIST)),
  ).optional(),
  /** Only the phones of one store: "android" (Google's FCM) or "ios" (Apple's APNs); "all" both. */
  platform: z.enum(['all', 'android', 'ios']).default('all'),
  title: text(80),
  body: text(240),
  /** Count who would get it, send nothing. */
  dry: z.preprocess((v) => v === true || v === 'true' || v === 'on' || v === '1', z.boolean()).default(false),
}).refine((v) => v.to === 'all' || (v.players?.length ?? 0) > 0, { message: 'players needed', path: ['players'] });
export type PushSend = z.infer<typeof pushSendSchema>;

export interface PushTarget { playerId: string; token: string; env: 'sandbox' | 'production' | 'fcm' }

/** A player document's push token, or null when it has none that can be used. */
export function targetOf(playerId: string, push: unknown): PushTarget | null {
  const p = push as { token?: unknown; env?: unknown } | undefined;
  const parsed = pushTokenSchema.safeParse({ token: p?.token, env: p?.env });
  return parsed.success ? { playerId, ...parsed.data } : null;
}

/** Ids as given (p_…), and the rest as usernames to look up. */
export function splitNames(names: string[]): { ids: string[]; usernames: string[] } {
  const ids: string[] = [], usernames: string[] = [];
  for (const n of names) (/^p_[A-Za-z0-9_-]{10,40}$/.test(n) ? ids : usernames).push(n);
  return { ids, usernames };
}

export interface PushReport { asked: number; withToken: number; sent: number; failed: number; removed: number; notFound: string[]; dry: boolean }
