import { randomBytes } from 'crypto';
import { z } from 'zod';
import { db, FieldValue, Timestamp } from '../firebase';
import { AppError } from '../middleware/errorHandler';
// Only what knows no collection is shared with the other game: how names and passwords are checked and hashed.
import { hashPassword, passwordMatches, passwordSchema, usernameKey, usernameSchema } from '../services/accountService';
import { nameIsRude } from '../services/chatFilter';
import { hashDeviceSecret } from '../services/tokenService';
import { forgetKnown } from './auth';
import { forgetBoards, Player, publicPlayer, rowOf, service } from './service';
import { periodOf, raceOf } from './rules';
import { sf, sfLog } from './store';

/**
 * Smash Festival's accounts, the way Kingdom Smash keeps its own, in this game's collections: a username taken once for
 * good (it is the name on the boards from then on) and a password, kept only as a salted scrypt hash. With both, the
 * player opens on another phone: that phone's secret takes the old one's place, `gen` goes up so the old phone's tokens
 * stop working, and the save comes back.
 *
 * The save is what the phone keeps under its own keys ("bs_coins": "1200", …), sent whole some seconds after a change.
 * `rev` only goes up, so an older copy never takes a newer one's place. Level, coins and boosters are copied out of it
 * to plain fields, for support.
 */
export const saveSchema = z.object({
  rev: z.number().int().min(1).max(1e12),
  keys: z.record(z.string().regex(/^bs_[a-z0-9_]{1,48}$/i), z.string().max(8 * 1024)).refine((k) => Object.keys(k).length <= 120),
});

const MAX_SAVE = 48 * 1024;
const ODD_COINS = 1_000_000;
const MAX_FAILS = 5;
const LOCK_MS = 15 * 60_000;
const BOOSTERS = { rocket: 'bs_rockets', wand: 'bs_power_wand', giant: 'bs_power_giant', unlimited: 'bs_power_unlimited' };

/** Compared with when there is no such username, so both answers take as long. */
let dummy: Promise<string> | null = null;

const playerRef = (id: string) => sf.players().doc(id);

export const account = {
  async create(playerId: string, rawUsername: string, password: string) {
    const username = usernameSchema.parse(rawUsername);
    passwordSchema.parse(password);
    if (nameIsRude(username)) throw new AppError(400, 'name_rude');
    const key = usernameKey(username);
    const passwordHash = await hashPassword(password);
    const nameRef = sf.usernames().doc(key);
    const player = await db.runTransaction(async (tx) => {
      const [p, taken] = await tx.getAll(playerRef(playerId), nameRef);
      if (!p.exists) throw new AppError(401, 'player_not_found');
      if (p.get('username')) throw new AppError(409, 'account_exists');
      if (taken.exists) throw new AppError(409, 'username_taken');
      tx.create(nameRef, { playerId, username, createdAt: FieldValue.serverTimestamp() });
      tx.update(p.ref, { username, usernameKey: key, name: username, passwordHash, gen: p.get('gen') ?? 0, accountAt: FieldValue.serverTimestamp() });
      return { ...(p.data() as Player), username, name: username };
    });
    await service.rewriteRows(player);
    sfLog('account_created', playerId, { username });
    return publicPlayer(player);
  },

  /** Whose account it is, or 401 (the same for a wrong name and a wrong password); five wrong ones in a row close it for 15 minutes. */
  async withPassword(rawUsername: string, password: string, what: 'recover' | 'delete'): Promise<Player> {
    const name = usernameSchema.safeParse(rawUsername);
    const owner = name.success ? await sf.usernames().doc(usernameKey(name.data)).get() : null;
    const snap = owner?.exists ? await playerRef(owner.get('playerId')).get() : null;
    const p = snap?.data() as Player | undefined;
    if (!p?.passwordHash) {
      dummy ??= hashPassword(randomBytes(12).toString('hex'));
      await passwordMatches(password, await dummy);
      sfLog(`${what}_rejected`, undefined, { found: false }, 'warn');
      throw new AppError(401, 'invalid_credentials');
    }
    if (p.lockedUntil && p.lockedUntil.toMillis() > Date.now()) throw new AppError(429, 'account_locked');
    if (!(await passwordMatches(password, p.passwordHash))) {
      const locked = (p.failedLogins ?? 0) + 1 >= MAX_FAILS;
      await playerRef(p.playerId).update(locked ? { failedLogins: 0, lockedUntil: Timestamp.fromMillis(Date.now() + LOCK_MS) } : { failedLogins: FieldValue.increment(1) });
      sfLog(`${what}_rejected`, p.playerId, { found: true, locked }, 'warn');
      throw new AppError(401, 'invalid_credentials');
    }
    return p;
  },

  async recover(username: string, password: string, deviceSecret: string) {
    const p = await this.withPassword(username, password, 'recover');
    if (p.banned) throw new AppError(403, 'player_banned');
    const gen = await db.runTransaction(async (tx) => {
      const snap = await tx.get(playerRef(p.playerId));
      if (!snap.exists) throw new AppError(401, 'invalid_credentials');
      const next = ((snap.get('gen') as number | undefined) ?? 0) + 1;
      tx.update(snap.ref, { deviceSecretHash: hashDeviceSecret(deviceSecret), gen: next, failedLogins: 0, lockedUntil: null, recoveredAt: FieldValue.serverTimestamp() });
      return next;
    });
    forgetKnown(p.playerId);
    sfLog('account_recovered', p.playerId, { gen });
    return { player: publicPlayer(p), gen, save: await this.save(p.playerId) };
  },

  async save(playerId: string): Promise<{ rev: number; keys: Record<string, string> } | null> {
    const snap = await sf.saves().doc(playerId).get();
    return snap.exists ? { rev: snap.get('rev'), keys: snap.get('keys') } : null;
  },

  async keep(playerId: string, tokenGen: number, input: z.infer<typeof saveSchema>): Promise<number> {
    const { rev, keys } = input;
    if (Object.entries(keys).reduce((n, [k, v]) => n + k.length + v.length, 0) > MAX_SAVE) throw new AppError(413, 'save_too_large');
    const number = (key: string) => Math.floor(Number(keys[key])) || 0;
    const ref = sf.saves().doc(playerId);
    await db.runTransaction(async (tx) => {
      const [p, was] = await tx.getAll(playerRef(playerId), ref);
      if (!p.exists) throw new AppError(401, 'player_not_found');
      if ((p.get('gen') ?? 0) !== tokenGen) throw new AppError(401, 'session_replaced');
      const before = was.exists ? (was.get('rev') as number) : 0;
      if (rev <= before) throw new AppError(409, 'stale_save', undefined, { rev: before });
      const boosters = Object.fromEntries(Object.entries(BOOSTERS).map(([name, key]) => [name, number(key)]));
      tx.set(ref, { playerId, rev, keys, level: number('bs_level'), coins: number('bs_coins'), boosters, updatedAt: FieldValue.serverTimestamp() });
    });
    if (number('bs_coins') > ODD_COINS) sfLog('save_coins_suspicious', playerId, { coins: number('bs_coins'), level: number('bs_level') }, 'warn');
    return rev;
  },

  /**
   * The owner sets one player's level (a test account): the save's bs_level, the levels passed (level - 1) and the
   * all-time row follow, and the running week's, month's and Duck Race's points start again from nothing (they were won
   * above the new level). The phone keeps its own copy until the account is opened on it again (Restore Account).
   */
  async setLevel(playerId: string, level: number): Promise<{ level: number; passed: number; was: number }> {
    const passed = level - 1;
    const ref = sf.saves().doc(playerId);
    const was = await db.runTransaction(async (tx) => {
      const [p, save] = await tx.getAll(playerRef(playerId), ref);
      if (!p.exists) throw new AppError(404, 'player_not_found');
      const now = Date.now();
      const before = save.exists ? ((save.get('rev') as number) ?? 0) : 0;
      const keys = { ...((save.exists ? save.get('keys') : null) ?? {}), bs_level: String(level) } as Record<string, string>;
      tx.set(ref, { playerId, rev: before + 1, keys, level, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      tx.update(p.ref, { passed, passedAt: Timestamp.fromMillis(now), duckStep: 0 });
      tx.delete(sf.weekly().doc(`${periodOf('week', now).id}_${playerId}`));
      tx.delete(sf.monthly().doc(`${periodOf('month', now).id}_${playerId}`));
      tx.delete(sf.duckEntries().doc(`${raceOf(now).id}_${playerId}`));
      const player = p.data() as Player;
      if (!player.hidden) {
        if (passed > 0) tx.set(sf.leaderboard().doc(playerId), rowOf(player, null, passed, now));
        else tx.delete(sf.leaderboard().doc(playerId));
      }
      return (p.get('passed') as number) ?? 0;
    });
    forgetBoards();
    sfLog('admin_set_level', playerId, { level, was: was + 1 });
    return { level, passed, was: was + 1 };
  },

  /** The player, the username, the save, every list's row and every prize. Purchases stay (refunds, fraud), the logs go by themselves. */
  async remove(playerId: string, how: 'game' | 'web'): Promise<void> {
    const snap = await playerRef(playerId).get();
    if (!snap.exists) throw new AppError(401, 'player_not_found');
    const own = await Promise.all([sf.weekly(), sf.monthly(), sf.duckEntries(), sf.prizes(), sf.levelResults()].map((from) => from.where('playerId', '==', playerId).select().get()));
    const refs = [sf.leaderboard().doc(playerId), sf.saves().doc(playerId), ...own.flatMap((s) => s.docs.map((d) => d.ref))];
    const key = snap.get('usernameKey') as string | undefined;
    if (key) refs.push(sf.usernames().doc(key));
    refs.push(playerRef(playerId)); // the last: cut off in between, it can be asked for again
    for (let i = 0; i < refs.length; i += 400) {
      const batch = db.batch();
      refs.slice(i, i + 400).forEach((r) => batch.delete(r));
      await batch.commit();
    }
    forgetKnown(playerId);
    forgetBoards();
    sfLog('account_deleted', playerId, { how, hadUsername: !!key });
  },

  async removeWithPassword(username: string, password: string): Promise<void> {
    await this.remove((await this.withPassword(username, password, 'delete')).playerId, 'web');
  },
};

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The web page for deleting an account: a plain form, no script. */
export function deletePage(state?: 'done' | 'wrong' | 'locked', username = ''): string {
  const wrap = (body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Smash Festival - Delete your account</title>
<style>
body{margin:0;font-family:-apple-system,Segoe UI,Roboto,sans-serif;background:#0a3fa8;color:#fff}
main{max-width:460px;margin:0 auto;padding:32px 20px}h1{font-size:24px;color:#ffd43a}p,li{line-height:1.5;color:#e4efff}
form{background:#0b2d7c;border:2px solid #f2b630;border-radius:14px;padding:18px;margin-top:18px}
label{display:block;margin:10px 0 4px;font-weight:600}input{width:100%;box-sizing:border-box;padding:12px;border-radius:8px;border:0;font-size:16px}
button{margin-top:16px;width:100%;padding:14px;border:0;border-radius:10px;background:#d6283a;color:#fff;font-size:17px;font-weight:700}
.err{padding:12px;border-radius:8px;margin-top:14px;background:#8a1020}
</style></head><body><main>${body}</main></body></html>`;
  if (state === 'done') return wrap(`<h1>Your account is deleted</h1><p>The account <b>${esc(username)}</b> and its saved game are gone for good. If the game is still on a phone, it starts as a new player there.</p>`);
  const wrong = state === 'locked' ? 'Too many wrong passwords. Please try again in 15 minutes.' : state ? 'The username or password is wrong.' : '';
  return wrap(`<h1>Delete your Smash Festival account</h1>
<p>Enter the username and password of your account. Deleting it removes for good:</p>
<ul><li>your username and password</li><li>your saved game (levels, coins, boosters and everything else)</li><li>your places on the leaderboards and in the Duck Race</li></ul>
<p>Records of purchases are kept for the store's refunds and fraud checks. Server logs are erased after 30 days.</p>
<p>Playing without an account? Delete your data in the game: <b>Settings &gt; Remove Account</b>.</p>
${wrong ? `<div class="err">${wrong}</div>` : ''}
<form method="post" action="delete">
<label for="u">Username</label><input id="u" name="username" autocomplete="username" maxlength="64" required value="${esc(username)}">
<label for="p">Password</label><input id="p" name="password" type="password" autocomplete="current-password" maxlength="64" required>
<button type="submit">Delete my account</button>
</form>`);
}
