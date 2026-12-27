import { getMessaging } from 'firebase-admin/messaging';
import { config } from '../config';
import { FieldValue } from '../firebase';
import { usernameKey } from '../services/accountService';
import { apnsSend } from '../services/pushService';
import { logger } from '../utils/logger';
import { errorInfo } from '../utils/safeLog';
import { PushReport, PushSend, PushTarget, splitNames, targetOf } from './pushRules';
import { sf, sfLog } from './store';

/**
 * Smash Festival's pushes. A phone's token is kept on its player: smash_festival_players/{id}.push = { token, env }
 * (iPhone: APNs, env sandbox | production, topic com.blocks.boom; Android: FCM of this Firebase project, env fcm). A token
 * Apple or Google says is gone is taken away. Nothing of Kingdom Smash's players is read or written.
 */
const PAGE = 500;
const APNS_AT_ONCE = 20;

export async function saveSfPushToken(playerId: string, token: string, env: PushTarget['env']): Promise<void> {
  await sf.players().doc(playerId).set({ push: { token: env === 'fcm' ? token : token.toLowerCase(), env, at: FieldValue.serverTimestamp() } }, { merge: true });
}

async function everyone(): Promise<PushTarget[]> {
  const out: PushTarget[] = [];
  let last: FirebaseFirestore.QueryDocumentSnapshot | undefined;
  for (;;) {
    let q = sf.players().orderBy('__name__').select('push').limit(PAGE);
    if (last) q = q.startAfter(last);
    const snap = await q.get();
    for (const d of snap.docs) {
      const t = targetOf(d.id, d.get('push'));
      if (t) out.push(t);
    }
    if (snap.size < PAGE) return out;
    last = snap.docs[snap.docs.length - 1];
  }
}

async function named(names: string[]): Promise<{ targets: PushTarget[]; notFound: string[]; asked: number }> {
  const { ids, usernames } = splitNames(names);
  const notFound: string[] = [];
  const owners = await Promise.all(usernames.map((u) => sf.usernames().doc(usernameKey(u)).get()));
  owners.forEach((o, i) => (o.exists && o.get('playerId') ? ids.push(o.get('playerId') as string) : notFound.push(usernames[i])));
  const unique = [...new Set(ids)];
  const docs = unique.length ? await sf.players().firestore.getAll(...unique.map((id) => sf.players().doc(id))) : [];
  const targets: PushTarget[] = [];
  docs.forEach((d, i) => {
    if (!d.exists) { notFound.push(unique[i]); return; }
    const t = targetOf(d.id, d.get('push'));
    if (t) targets.push(t);
  });
  return { targets, notFound, asked: names.length };
}

async function forget(playerId: string): Promise<void> {
  await sf.players().doc(playerId).update({ push: FieldValue.delete() }).catch(() => undefined);
}

/** To one player, a list, or everyone. Never throws for one bad token: the report counts it. */
export async function sendSfPush(req: PushSend): Promise<PushReport> {
  const found = req.to === 'all' ? { targets: await everyone(), notFound: [] as string[], asked: 0 } : await named(req.players ?? []);
  if (req.platform === 'android') found.targets = found.targets.filter((t) => t.env === 'fcm');
  if (req.platform === 'ios') found.targets = found.targets.filter((t) => t.env !== 'fcm');
  const report: PushReport = { asked: req.to === 'all' ? found.targets.length : found.asked, withToken: found.targets.length, sent: 0, failed: 0, removed: 0, notFound: found.notFound, dry: req.dry };
  if (req.dry || !found.targets.length) return report;

  // Android: Firebase Cloud Messaging, up to 500 a call.
  const fcm = found.targets.filter((t) => t.env === 'fcm');
  for (let i = 0; i < fcm.length; i += 500) {
    const part = fcm.slice(i, i + 500);
    try {
      const r = await getMessaging().sendEach(part.map((t) => ({
        token: t.token,
        notification: { title: req.title, body: req.body },
        data: { kind: 'owner' },
        android: { priority: 'high' as const, notification: { channelId: 'sf_reminders', sound: 'default', icon: 'icon_small', color: '#F2B630' } },
      })));
      for (let k = 0; k < r.responses.length; k++) {
        const x = r.responses[k];
        if (x.success) { report.sent++; continue; }
        report.failed++;
        const code = x.error?.code ?? '';
        if (code.includes('registration-token-not-registered') || code.includes('invalid-registration-token') || code.includes('invalid-argument')) {
          report.removed++;
          await forget(part[k].playerId);
        }
      }
    } catch (err) {
      report.failed += part.length;
      logger.warn({ err: errorInfo(err) }, 'smash-festival push: fcm not sent');
    }
  }

  // iPhone: Apple, a few at a time.
  const apple = found.targets.filter((t) => t.env !== 'fcm');
  if (apple.length && !config.apns) report.failed += apple.length;
  else {
    for (let i = 0; i < apple.length; i += APNS_AT_ONCE) {
      await Promise.all(apple.slice(i, i + APNS_AT_ONCE).map(async (t) => {
        const status = await apnsSend(t.token, t.env, { aps: { alert: { title: req.title, body: req.body }, sound: 'default' }, kind: 'owner' }, config.smashFestivalApnsTopic);
        if (status === 200) { report.sent++; return; }
        report.failed++;
        if (status === 410 || status === 400) { report.removed++; await forget(t.playerId); }
      }));
    }
  }
  sfLog('push_sent', undefined, { to: req.to, title: req.title, ...report, notFound: report.notFound.slice(0, 20) });
  return report;
}
