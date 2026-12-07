import { config } from '../config';
import { col, db, Timestamp } from '../firebase';
import { logger } from '../utils/logger';

/**
 * Old chat messages taken away so the database does not keep growing and the chats stay quick:
 * one-to-one (kingdom_dm_threads/{pair}/messages, `at`) and team (kingdom_teams/{id}/messages,
 * `createdAt`). The rule, per conversation:
 *   - a message older than retentionDays goes,
 *   - but the conversation's newest keepLast always stay (a quiet chat never empties),
 *   - and a team join request still waiting (status "pending") always stays (its Accept / Decline).
 * Nothing else is touched: the threads and teams themselves, what waits to be taken (lives and
 * coins are counted on the thread / kingdom_life_inbox, not on the messages), the ask cooldowns
 * (on the thread / the member) and the reports (they keep their own copy of the words).
 *
 * Runs by itself every everyMs (startMessageCleanup) and on POST /admin/cleanup/messages. Only one
 * run at a time, across server instances too (a lease on kingdom_config/message_cleanup). A run
 * stops after MAX_DELETES (or MAX_RUN_MS) and the next one goes on where the old ones still are.
 */
const prefix = config.collections.players.replace(/players$/, '');
const threads = () => db.collection(`${prefix}dm_threads`);
const stateDoc = () => col.appConfig().doc('message_cleanup');

const PAGE = 200;
const OLD_PER_CHAT = 400;
const MAX_DELETES = 20_000;
const MAX_RUN_MS = 10 * 60_000;
const LEASE_MS = 15 * 60_000;

export interface CleanupRule {
  retentionDays: number;
  keepLast: number;
}

export interface CleanupResult {
  ok: boolean;
  skipped?: 'running';
  dryRun: boolean;
  rule: CleanupRule;
  dm: { chats: number; deleted: number };
  team: { chats: number; deleted: number };
  stoppedEarly: boolean;
  ms: number;
}

/** A message as the rule sees it. */
export interface MessageInfo {
  id: string;
  atMs: number;
  pending?: boolean;
}

/**
 * Which of a conversation's old messages go (pure: unit-tested). `old`: its messages older than
 * the cutoff; `newestIds`: the ids of its newest keepLast. A message goes when it is old, not one
 * of the newest, and not a waiting join request.
 */
export function pickDeletions(old: MessageInfo[], newestIds: Set<string>, cutoffMs: number): string[] {
  return old.filter((m) => m.atMs < cutoffMs && !newestIds.has(m.id) && !m.pending).map((m) => m.id);
}

const ms = (v: unknown): number => (v as FirebaseFirestore.Timestamp | undefined)?.toMillis?.() ?? (typeof v === 'number' ? v : 0);

/** One conversation's messages subcollection: what the rule takes away (or would, dryRun). */
async function cleanChat(
  msgs: FirebaseFirestore.CollectionReference,
  field: 'at' | 'createdAt',
  cutoff: FirebaseFirestore.Timestamp,
  rule: CleanupRule,
  dryRun: boolean,
  budget: number,
): Promise<number> {
  const old = await msgs.where(field, '<', cutoff).orderBy(field, 'asc').limit(Math.min(OLD_PER_CHAT, budget)).get();
  if (old.empty) return 0;
  const newest = await msgs.orderBy(field, 'desc').limit(rule.keepLast).select().get();
  const keep = new Set(newest.docs.map((d) => d.id));
  const info: MessageInfo[] = old.docs.map((d) => ({
    id: d.id,
    atMs: ms(d.get(field)),
    pending: d.get('kind') === 'joinRequest' && d.get('status') === 'pending',
  }));
  const ids = pickDeletions(info, keep, cutoff.toMillis());
  if (dryRun || ids.length === 0) return ids.length;
  for (let i = 0; i < ids.length; i += 400) {
    const batch = db.batch();
    for (const id of ids.slice(i, i + 400)) batch.delete(msgs.doc(id));
    await batch.commit();
  }
  return ids.length;
}

/** Every doc of a collection, page by page (by id), each handed to `each` until it says stop. */
async function eachDoc(
  collection: FirebaseFirestore.CollectionReference,
  each: (ref: FirebaseFirestore.DocumentReference) => Promise<boolean>,
): Promise<void> {
  let last: string | null = null;
  for (;;) {
    let q = collection.orderBy('__name__').select().limit(PAGE);
    if (last) q = q.startAfter(last);
    const page = await q.get();
    for (const d of page.docs) if (!(await each(d.ref))) return;
    if (page.size < PAGE) return;
    last = page.docs[page.docs.length - 1].id;
  }
}

/** Takes the lease (false: another run holds it). */
async function lease(now: number): Promise<boolean> {
  return db.runTransaction(async (tx) => {
    const s = await tx.get(stateDoc());
    if ((s.get('runningUntil') as number | undefined ?? 0) > now) return false;
    tx.set(stateDoc(), { runningUntil: now + LEASE_MS }, { merge: true });
    return true;
  });
}

export const messageCleanupService = {
  rule(): CleanupRule {
    return { retentionDays: config.messageCleanup.retentionDays, keepLast: config.messageCleanup.keepLast };
  },

  /** One run over every conversation. dryRun: counts what would go, deletes nothing (and takes no lease). */
  async run(dryRun = false): Promise<CleanupResult> {
    const started = Date.now();
    const rule = this.rule();
    const result: CleanupResult = { ok: true, dryRun, rule, dm: { chats: 0, deleted: 0 }, team: { chats: 0, deleted: 0 }, stoppedEarly: false, ms: 0 };
    if (!dryRun && !(await lease(started))) return { ...result, skipped: 'running' };
    const cutoff = Timestamp.fromMillis(started - rule.retentionDays * 86_400_000);
    const left = () => MAX_DELETES - result.dm.deleted - result.team.deleted;
    const goOn = () => {
      if (left() > 0 && Date.now() - started < MAX_RUN_MS) return true;
      result.stoppedEarly = true;
      return false;
    };
    try {
      await eachDoc(threads(), async (ref) => {
        if (!goOn()) return false;
        const n = await cleanChat(ref.collection('messages'), 'at', cutoff, rule, dryRun, left());
        if (n > 0) result.dm.chats++;
        result.dm.deleted += n;
        return true;
      });
      await eachDoc(col.teams(), async (ref) => {
        if (!goOn()) return false;
        const n = await cleanChat(ref.collection('messages'), 'createdAt', cutoff, rule, dryRun, left());
        if (n > 0) result.team.chats++;
        result.team.deleted += n;
        return true;
      });
    } finally {
      result.ms = Date.now() - started;
      if (!dryRun)
        await stateDoc()
          .set({ runningUntil: 0, lastRunAt: started, lastResult: result }, { merge: true })
          .catch((err) => logger.warn({ err }, 'messageCleanup: could not write its state'));
    }
    logger.info(result, 'messageCleanup: run done');
    return result;
  },

  /** When it last ran and what it did. */
  async status() {
    const s = await stateDoc().get();
    return {
      enabled: config.messageCleanup.enabled,
      everyHours: config.messageCleanup.everyMs / 3_600_000,
      rule: this.rule(),
      running: ((s.get('runningUntil') as number | undefined) ?? 0) > Date.now(),
      lastRunAt: (s.get('lastRunAt') as number | undefined) ?? null,
      lastResult: s.get('lastResult') ?? null,
    };
  },
};

let timer: NodeJS.Timeout | null = null;
let first: NodeJS.Timeout | null = null;

/** The automatic runs: the first a while after start (not on top of the start's own work), then every everyMs. */
export function startMessageCleanup(): void {
  if (!config.messageCleanup.enabled || config.env === 'test' || timer) return;
  const tick = () => void messageCleanupService.run().catch((err) => logger.warn({ err }, 'messageCleanup: run failed'));
  first = setTimeout(tick, 10 * 60_000);
  first.unref();
  timer = setInterval(tick, config.messageCleanup.everyMs);
  timer.unref();
  logger.info({ ...messageCleanupService.rule(), everyHours: config.messageCleanup.everyMs / 3_600_000 }, 'messageCleanup started');
}

export function stopMessageCleanup(): void {
  if (first) clearTimeout(first);
  if (timer) clearInterval(timer);
  first = timer = null;
}
