import { usernameKey } from '../services/accountService';
import { sf } from './store';

/** Players by id (p_…), username, or the name the game shows (that one may be several, at most 5). */
export async function findPlayers(names: string[]): Promise<{ ids: string[]; notFound: string[] }> {
  const ids = new Set<string>();
  const notFound: string[] = [];
  for (const raw of names.map((n) => n.trim()).filter(Boolean).slice(0, 200)) {
    if (raw.startsWith('p_')) { ids.add(raw); continue; }
    const u = await sf.usernames().doc(usernameKey(raw)).get();
    if (u.exists && u.get('playerId')) { ids.add(u.get('playerId') as string); continue; }
    const byName = await sf.players().where('name', '==', raw).limit(5).get();
    if (byName.empty) notFound.push(raw);
    else byName.docs.forEach((d) => ids.add(d.id));
  }
  return { ids: [...ids], notFound };
}

export const splitList = (s: unknown): string[] =>
  Array.isArray(s) ? s.map(String) : typeof s === 'string' ? s.split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean) : [];
