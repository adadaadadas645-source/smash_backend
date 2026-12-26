import { db, FieldValue, Timestamp } from '../firebase';
import { LevelResult, nextSkill, planOf, Skill, SKILL_START, spareOf } from './skillRules';
import { currentContext } from '../utils/context';
import { sf, sfLog } from './store';

export { levelResultSchema } from './skillRules';
export type { LevelResult, Skill } from './skillRules';

const round2 = (v: number) => Math.round(v * 100) / 100;
const DAY = 86_400_000;
const KEEP_DAYS = 120;

export const skill = {
  async result(playerId: string, r: LevelResult) {
    const ref = sf.players().doc(playerId);
    const ctx = currentContext();
    const row = {
      ...r,
      playerId,
      spare: round2(spareOf(r)),
      platform: ctx?.platform ?? null,
      appVersion: ctx?.appVersion ?? null,
      at: FieldValue.serverTimestamp(),
      expireAt: Timestamp.fromMillis(Date.now() + KEEP_DAYS * DAY),
    };
    if (r.quit || r.fixed) {
      const [p] = await Promise.all([ref.get(), sf.levelResults().doc().create(row)]);
      return { plan: planOf({ ...SKILL_START, ...((p.get('skill') as Skill | undefined) ?? {}) }) };
    }
    const s = await db.runTransaction(async (tx) => {
      const p = await tx.get(ref);
      const now = { ...SKILL_START, ...((p.get('skill') as Skill | undefined) ?? {}) };
      const next = nextSkill(now, r);
      tx.update(ref, { skill: next });
      tx.create(sf.levelResults().doc(), row);
      return next;
    });
    if (s.n % 25 === 0) sfLog('skill', playerId, { ...s });
    return { plan: planOf(s) };
  },
};

/** Level results past their days, a few hundred at a time. */
export async function dropOldResults(): Promise<void> {
  const old = await sf.levelResults().where('expireAt', '<', Timestamp.now()).limit(400).get();
  if (old.empty) return;
  const batch = db.batch();
  old.docs.forEach((d) => batch.delete(d.ref));
  await batch.commit();
}
