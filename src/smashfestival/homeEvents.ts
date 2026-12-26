import { FieldValue } from 'firebase-admin/firestore';
import { TtlCache } from '../utils/ttlCache';
import { dueFor, type HomeEvent } from './homeEventsRules';
import { sf, sfLog } from './store';

/** The owner's home page events (homeEventsRules.ts): smash_festival_home_events, and who saw which in smash_festival_home_seen. */
let cache: { at: number; list: HomeEvent[] } | null = null;
const buyers = new TtlCache<boolean>(10 * 60_000, 20_000);

export async function allHomeEvents(): Promise<HomeEvent[]> {
  if (cache && Date.now() - cache.at < 15_000) return cache.list;
  const snap = await sf.homeEvents().orderBy('createdAt', 'desc').limit(300).get();
  cache = { at: Date.now(), list: snap.docs.map((d) => ({ ...(d.data() as Omit<HomeEvent, 'id'>), id: d.id })) };
  return cache.list;
}
export const forgetHomeEvents = () => { cache = null; };

async function isBuyer(playerId: string) {
  return buyers.getOrLoad(playerId, async () => {
    const [a, i] = await Promise.all([
      sf.purchases().where('playerId', '==', playerId).where('status', '==', 'granted').limit(1).get(),
      sf.purchasesIos().where('playerId', '==', playerId).where('status', '==', 'granted').limit(1).get(),
    ]);
    return !a.empty || !i.empty;
  });
}

/** What this player is to see now, oldest first, those they saw left out. `level`: the game's own word. */
export async function homeEventsFor(playerId: string, level: number) {
  const list = (await allHomeEvents()).filter((e) => e.active);
  if (!list.length) return [];
  const [seen, buyer] = await Promise.all([sf.homeSeen().doc(playerId).get(), isBuyer(playerId)]);
  const had = new Set<string>((seen.get('ids') as string[] | undefined) ?? []);
  return list
    .filter((e) => !had.has(e.id) && dueFor(e, { id: playerId, level, buyer }))
    .sort((a, b) => a.start - b.start)
    .map((e) => ({ id: e.id, kind: e.kind, deal: e.deal ?? '', hours: e.hours, page: e.page ?? '', end: e.end }));
}

export async function sawHomeEvent(playerId: string, id: string) {
  await sf.homeSeen().doc(playerId).set({ ids: FieldValue.arrayUnion(id), at: Date.now() }, { merge: true });
  await sf.homeEvents().doc(id).set({ shown: FieldValue.increment(1) }, { merge: true }).catch(() => undefined);
}

export async function saveHomeEvent(id: string | null, e: Omit<HomeEvent, 'id' | 'createdAt'>) {
  const ref = id ? sf.homeEvents().doc(id) : sf.homeEvents().doc();
  await ref.set({ ...e, createdAt: id ? (await ref.get()).get('createdAt') ?? Date.now() : Date.now() }, { merge: true });
  forgetHomeEvents();
  sfLog('admin_home_event', undefined, { id: ref.id, kind: e.kind, deal: e.deal, page: e.page, to: e.to, players: e.players.length });
  return ref.id;
}

export async function removeHomeEvent(id: string) {
  await sf.homeEvents().doc(id).delete();
  forgetHomeEvents();
}
