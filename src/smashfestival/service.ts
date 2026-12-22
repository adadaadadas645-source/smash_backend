import { db, FieldValue, Timestamp } from '../firebase';
import { AppError } from '../middleware/errorHandler';
import { deviceSecretMatches, hashDeviceSecret, newPlayerId } from '../services/tokenService';
import { TtlCache } from '../utils/ttlCache';
import { FieldPath } from 'firebase-admin/firestore';
import { pointsOf } from './levels';
import {
  allowedPassed, DUCK_FROM, ducksOf, FIRST_MAX, HIDE_AFTER, Kind, MAX_STEP, orderKey, periodBefore, periodOf,
  Prize, prizeOf, raceOf, raceOfId, RACERS, Racer, raceRows, SUSPECT_MARGIN,
} from './rules';
import { sf, sfLog } from './store';

type Ts = FirebaseFirestore.Timestamp;
export type Scope = 'world' | 'country';

export interface Player {
  playerId: string;
  deviceSecretHash: string;
  name: string;
  avatar: string;
  /** Where they play from. `countryFrom` "ip": fixed for good; "phone": only until an address is known. */
  country: string | null;
  countryFrom: 'ip' | 'phone' | null;
  /** Levels passed, and when the last was. */
  passed: number;
  passedAt: Ts;
  /** Claims no one could have played; at HIDE_AFTER the player is left out of every board. */
  strikes: number;
  hidden: boolean;
  banned?: boolean;
  /** The Duck Race joined last, and an earlier one whose result was not seen yet. */
  duckRace?: string | null;
  duckWaiting?: string | null;
  /** The multiplier's step (rules.ts, MULTIPLIERS) the next level of the race joined last is played at. */
  duckStep?: number;
  /** Monthly Champion's Cups: { first, second, third }. */
  cups?: { first: number; second: number; third: number };
  /** How well they play, and the balls they are dealt (skill.ts). */
  skill?: import('./skill').Skill;
  /** The account (account.ts): the name from then on, and how many times it moved to another phone. */
  username?: string;
  usernameKey?: string;
  passwordHash?: string;
  gen?: number;
  failedLogins?: number;
  lockedUntil?: Ts | null;
}

/**
 * A row of a board. `order` holds the one number each list is sorted by, under the list's name
 * ("world", "TR"; with the period in front on the weekly and monthly ones). One number in one
 * field needs no composite index.
 */
interface Row {
  playerId: string;
  name: string;
  avatar: string;
  country: string | null;
  points: number;
  reachedAt: Ts;
  order: Record<string, number>;
}

export type RowOut = { rank: number; name: string; avatar: string; points: number; country?: string; me?: boolean };

const TOP = 50;
/** The lasting board shows far more. It changes slowly, so it is read again only every few minutes. */
const TOP_ALL = 1000;
/** How many ended weeks and months back a prize not taken still waits (the boards' rows are kept longer than this). */
const PRIZE_KEPT: Record<Kind, number> = { week: 8, month: 3 };

/** A country's list gives prizes only once this many play in it (else anyone alone would be its champion). */
const COUNTRY_PRIZE_FROM = 20;

type Listed = RowOut & { playerId: string };
const topCache = new TtlCache<Listed[]>(10_000, 600);
const longCache = new TtlCache<Listed[]>(5 * 60_000, 60);
const rankCache = new TtlCache<{ rank: number; points: number } | null>(10_000, 50_000);
const championCache = new TtlCache<unknown>(10 * 60_000, 300);
const groupCache = new TtlCache<Racer[]>(5_000, 3000);

const table = (kind: Kind) => (kind === 'week' ? sf.weekly() : sf.monthly());
const listName = (period: string | null, where: string) => (period ? `${period}_${where}` : where);

function rowOf(p: Pick<Player, 'playerId' | 'name' | 'avatar' | 'country'>, period: string | null, points: number, at: number) {
  const key = orderKey(points, at);
  const order: Record<string, number> = { [listName(period, 'world')]: key };
  if (p.country) order[listName(period, p.country)] = key;
  return { playerId: p.playerId, name: p.name, avatar: p.avatar, country: p.country ?? null, points, reachedAt: Timestamp.fromMillis(at), order, ...(period ? { period } : {}) };
}

/** The places of one list, the first TOP. */
function top(from: FirebaseFirestore.CollectionReference, list: string, limit = TOP) {
  return (limit > TOP ? longCache : topCache).getOrLoad(`${from.id}|${list}|${limit}`, async () => {
    const snap = await from.orderBy(new FieldPath('order', list), 'desc').limit(limit).get();
    return snap.docs.map((d, i) => {
      const r = d.data() as Row;
      return { rank: i + 1, playerId: r.playerId, name: r.name, avatar: r.avatar, points: r.points, ...(r.country ? { country: r.country } : {}) };
    });
  });
}

async function rankIn(from: FirebaseFirestore.CollectionReference, list: string, docId: string): Promise<{ rank: number; points: number } | null> {
  return rankCache.getOrLoad(`${from.id}|${list}|${docId}`, async () => {
    const snap = await from.doc(docId).get();
    const key = (snap.data() as Row | undefined)?.order?.[list];
    if (key === undefined) return null;
    const above = await from.where(new FieldPath('order', list), '>', key).count().get();
    return { rank: above.data().count + 1, points: snap.get('points') as number };
  });
}

/** The long list may be minutes old: the player's own row is put where they are now. */
function withMe(rows: Listed[], p: Player, mine: { rank: number; points: number } | null): Listed[] {
  const others = rows.filter((r) => r.playerId !== p.playerId);
  if (mine) {
    const from = (test: (r: Listed) => boolean) => ((i) => (i < 0 ? others.length : i))(others.findIndex(test));
    const at = Math.min(Math.max(mine.rank - 1, from((r) => r.points <= mine.points)), from((r) => r.points < mine.points));
    others.splice(at, 0, { rank: 0, playerId: p.playerId, name: p.name, avatar: p.avatar, points: mine.points, ...(p.country ? { country: p.country } : {}) });
  }
  return others.slice(0, TOP_ALL).map((r, i) => ({ ...r, rank: i + 1 }));
}

/** Every list is read again: someone is gone from them. */
export function forgetBoards(): void {
  topCache.clear();
  longCache.clear();
  groupCache.clear();
}

export const publicPlayer = (p: Player) => ({ playerId: p.playerId, username: p.username ?? '', name: p.name, avatar: p.avatar, country: p.country, passed: p.passed, cups: p.cups ?? { first: 0, second: 0, third: 0 } });

async function load(playerId: string): Promise<Player> {
  const snap = await sf.players().doc(playerId).get();
  if (!snap.exists) throw new AppError(401, 'player_not_found');
  return snap.data() as Player;
}

export const service = {
  async register(input: { deviceSecret: string; name: string; avatar: string; passed: number; ipCountry: string | null; phoneCountry: string | null }) {
    const now = Date.now();
    const country = input.ipCountry ?? input.phoneCountry;
    const hidden = input.passed > FIRST_MAX;
    const p: Player = {
      playerId: newPlayerId(),
      deviceSecretHash: hashDeviceSecret(input.deviceSecret),
      name: input.name,
      avatar: input.avatar,
      country,
      countryFrom: input.ipCountry ? 'ip' : country ? 'phone' : null,
      passed: input.passed,
      passedAt: Timestamp.fromMillis(now),
      strikes: 0,
      hidden,
      duckRace: null,
      duckWaiting: null,
    };
    const batch = db.batch();
    batch.create(sf.players().doc(p.playerId), { ...p, createdAt: FieldValue.serverTimestamp(), lastSeenAt: FieldValue.serverTimestamp() });
    if (!hidden && p.passed > 0) batch.set(sf.leaderboard().doc(p.playerId), rowOf(p, null, p.passed, now));
    await batch.commit();
    sfLog('registered', p.playerId, { country, from: p.countryFrom, passed: p.passed, hidden }, hidden ? 'warn' : 'info');
    return publicPlayer(p);
  },

  async signIn(playerId: string, secret: string) {
    const snap = await sf.players().doc(playerId).get();
    if (!snap.exists || !deviceSecretMatches(secret, snap.get('deviceSecretHash'))) {
      // Only opening the account on another phone changes the secret: this one is told so, not made a new player with the same coins.
      throw new AppError(401, (snap.get('gen') ?? 0) > 0 ? 'session_replaced' : 'invalid_credentials');
    }
    if (snap.get('banned')) throw new AppError(403, 'player_banned');
    return { player: publicPlayer(snap.data() as Player), gen: (snap.get('gen') as number | undefined) ?? 0 };
  },

  /** The player, once a launch: the country fixed if it was not yet, and the prizes waiting. */
  async me(playerId: string, ipCountry: string | null) {
    let p = await load(playerId);
    const update: Record<string, unknown> = { lastSeenAt: FieldValue.serverTimestamp() };
    if (p.countryFrom !== 'ip' && ipCountry) {
      update.country = ipCountry;
      update.countryFrom = 'ip';
      p = { ...p, country: ipCountry, countryFrom: 'ip' };
    }
    await sf.players().doc(playerId).update(update);
    if (update.country) await this.rewriteRows(p);
    const waiting = (await Promise.all([this.waitingAll(p, 'week'), this.waitingAll(p, 'month')])).flat();
    return { player: publicPlayer(p), prizes: waiting };
  },

  async profile(playerId: string, input: { name?: string; avatar?: string }) {
    const p = await load(playerId);
    // With an account the name is the username, for good.
    const next = { ...p, name: p.username ?? input.name ?? p.name, avatar: input.avatar ?? p.avatar };
    if (next.name === p.name && next.avatar === p.avatar) return publicPlayer(p);
    await sf.players().doc(playerId).update({ name: next.name, avatar: next.avatar });
    await this.rewriteRows(next);
    return publicPlayer(next);
  },

  /** The player's name, picture and country as they are now, on the rows of the lists still running. */
  async rewriteRows(p: Player) {
    const now = Date.now();
    const week = periodOf('week', now).id;
    const month = periodOf('month', now).id;
    const refs: Array<[FirebaseFirestore.DocumentReference, string | null]> = [
      [sf.leaderboard().doc(p.playerId), null],
      [sf.weekly().doc(`${week}_${p.playerId}`), week],
      [sf.monthly().doc(`${month}_${p.playerId}`), month],
    ];
    await db.runTransaction(async (tx) => {
      const snaps = await tx.getAll(...refs.map(([ref]) => ref));
      snaps.forEach((s, i) => {
        if (s.exists) tx.set(refs[i][0], rowOf(p, refs[i][1], s.get('points'), (s.get('reachedAt') as Ts).toMillis()));
      });
    });
    if (p.duckRace) await sf.duckEntries().doc(`${p.duckRace}_${p.playerId}`).update({ name: p.name, avatar: p.avatar }).catch(() => undefined);
    topCache.clear();
  },

  /**
   * "I have passed `passed` levels, those of `firstTry` at the first try." The points are counted
   * here, for each level since the last claim: in the week, in the month and in the Duck Race.
   * More levels than could have been played are not taken yet: the game sends them again.
   */
  async wins(playerId: string, claimed: number, firstTry: number[]) {
    const now = Date.now();
    const week = periodOf('week', now);
    const month = periodOf('month', now);
    const race = raceOf(now);
    const first = new Set(firstTry);
    const refs = {
      player: sf.players().doc(playerId),
      week: sf.weekly().doc(`${week.id}_${playerId}`),
      month: sf.monthly().doc(`${month.id}_${playerId}`),
      duck: sf.duckEntries().doc(`${race.id}_${playerId}`),
      race: sf.duckRaces().doc(race.id),
      board: sf.leaderboard().doc(playerId),
      save: sf.saves().doc(playerId),
    };
    const done = await db.runTransaction(async (tx) => {
      const [ps, ws, ms, ds] = await tx.getAll(refs.player, refs.week, refs.month, refs.duck);
      // Read only by who joins: everyone's wins would otherwise wait for one another on it. The save, for the coins held
      // on joining: the race's prize and how it is run go by them (rules.ts, coinFactor and TOP_BELOW).
      const [rs, save] = ds.exists ? [null, null] : await tx.getAll(refs.race, refs.save);
      if (!ps.exists) throw new AppError(401, 'player_not_found');
      const p = ps.data() as Player;
      const passed = allowedPassed(p.passed, p.passedAt.toMillis(), claimed, now);
      const strike = claimed - passed > SUSPECT_MARGIN && claimed - p.passed > MAX_STEP;
      const strikes = p.strikes + (strike ? 1 : 0);
      const hides = !p.hidden && strikes >= HIDE_AFTER;
      const hidden = p.hidden || hides;
      let points = 0;
      let ducks = 0;
      // A new race begins at x1.
      let step = ds.exists ? (p.duckStep ?? 0) : 0;
      for (let n = p.passed + 1; n <= passed; n++) {
        points += pointsOf(n);
        if (n < DUCK_FROM) continue;
        const got = ducksOf(pointsOf(n), first.has(n), step);
        ducks += got.ducks;
        step = got.step;
      }
      const was = (s: FirebaseFirestore.DocumentSnapshot) => (s.exists ? (s.get('points') as number) : 0);
      const result = { passed, added: passed - p.passed, week: was(ws) + points, month: was(ms) + points, duck: was(ds) + ducks, strike, hides, country: p.country };
      if (points === 0 && !strike) return result;

      const player: Record<string, unknown> = { passed, strikes, hidden };
      if (points > 0) {
        player.passedAt = Timestamp.fromMillis(now);
        player.duckStep = step;
      }
      if (hides) [refs.board, refs.week, refs.month].forEach((r) => tx.delete(r));
      else if (!hidden && points > 0) {
        tx.set(refs.board, rowOf(p, null, passed, now));
        tx.set(refs.week, rowOf(p, week.id, result.week, now));
        tx.set(refs.month, rowOf(p, month.id, result.month, now));
      }
      if (ducks > 0) {
        if (ds.exists) tx.update(refs.duck, { points: result.duck, before: was(ds), reachedAt: Timestamp.fromMillis(now), name: p.name, avatar: p.avatar });
        else {
          // The first win in a race joins it: places are handed out in order, fifty to a group. One hidden runs alone.
          const place = rs?.exists ? (rs.get('joined') as number) : 0;
          const group = hidden ? `${race.id}_alone_${playerId}` : `${race.id}_${Math.floor(place / RACERS)}`;
          const coins = save?.exists ? Number(save.get('coins')) : NaN;
          tx.set(refs.duck, { race: race.id, playerId, group, points: ducks, before: 0, coins: Number.isFinite(coins) ? Math.max(0, coins) : 0, reachedAt: Timestamp.fromMillis(now), name: p.name, avatar: p.avatar });
          if (!hidden) tx.set(refs.race, { joined: place + 1, startsAt: Timestamp.fromMillis(race.startsAt), endsAt: Timestamp.fromMillis(race.endsAt) });
          if (p.duckRace && p.duckRace !== race.id) player.duckWaiting = p.duckRace;
          player.duckRace = race.id;
        }
      }
      tx.update(refs.player, player);
      return result;
    });
    if (done.added > 0) {
      for (const where of ['world', done.country ?? 'world'])
        for (const [from, period, id] of [[sf.leaderboard(), null, playerId], [sf.weekly(), week.id, refs.week.id], [sf.monthly(), month.id, refs.month.id]] as const) rankCache.delete(`${from.id}|${listName(period, where)}|${id}`);
      sfLog('levels_won', playerId, { passed: done.passed, added: done.added, week: done.week, month: done.month, duck: done.duck });
    }
    if (done.strike) sfLog(done.hides ? 'player_hidden' : 'suspect_claim', playerId, { claimed, taken: done.passed }, 'warn');
    if (done.hides) forgetBoards();
    return { passed: done.passed, week: done.week, month: done.month, duck: done.duck };
  },

  /** One list as the player sees it: "all" (levels passed), "week" or "month" (points), the world's or their country's. */
  async board(playerId: string, kind: 'all' | Kind, scope: Scope) {
    const now = Date.now();
    const p = await load(playerId);
    if (scope === 'country' && !p.country) throw new AppError(409, 'country_unknown');
    const period = kind === 'all' ? null : periodOf(kind, now);
    const from = kind === 'all' ? sf.leaderboard() : table(kind);
    const list = listName(period?.id ?? null, scope === 'world' ? 'world' : p.country!);
    const [listed, mine] = await Promise.all([top(from, list, period ? TOP : TOP_ALL), rankIn(from, list, period ? `${period.id}_${playerId}` : playerId)]);
    const rows = period ? listed : withMe(listed, p, mine);
    const inTop = rows.find((r) => r.playerId === playerId);
    return {
      rows: rows.map(({ playerId: id, ...r }) => (id === playerId ? { ...r, me: true } : r)),
      me: inTop ? { rank: inTop.rank, points: inTop.points } : mine,
      country: p.country,
      endsInMs: period ? period.endsAt - now : null,
    };
  },

  /** The first three of each of the last six months that had any. */
  async champions(playerId: string, scope: Scope) {
    const p = await load(playerId);
    if (scope === 'country' && !p.country) throw new AppError(409, 'country_unknown');
    const where = scope === 'world' ? 'world' : p.country!;
    const now = Date.now();
    const months = await championCache.getOrLoad(`${periodOf('month', now).id}|${where}`, async () => {
      const out: Array<{ month: string; rows: RowOut[] }> = [];
      let m = periodBefore('month', now);
      for (let i = 0; i < 6; i++, m = periodBefore('month', m.startsAt)) {
        const rows = await top(sf.monthly(), `${m.id}_${where}`, 3);
        if (rows.length) out.push({ month: m.id, rows: rows.map(({ playerId: _id, ...r }) => r) });
      }
      return out;
    });
    return { country: p.country, months };
  },

  /** The ended weeks or months whose prize can still be taken: a player back after a while still gets theirs. */
  periodsBack(kind: Kind, now: number): string[] {
    const out: string[] = [];
    let at = periodBefore(kind, now);
    for (let i = 0; i < PRIZE_KEPT[kind]; i++, at = periodBefore(kind, at.startsAt)) out.push(at.id);
    return out;
  },

  /** Every prize of those not taken yet, the oldest first. */
  async waitingAll(p: Player, kind: Kind) {
    const all = await Promise.all(this.periodsBack(kind, Date.now()).map((period) => this.waiting(p, kind, period)));
    return all.filter((x) => x !== null).reverse();
  },

  /** The prize of one ended week or month, when there is one and it was not taken: for the better of the two places. */
  async waiting(p: Player, kind: Kind, period: string): Promise<{ kind: Kind; period: string; place: number; scope: Scope; points: number; prize: Prize } | null> {
    const id = `${period}_${p.playerId}`;
    const [row, taken] = await db.getAll(table(kind).doc(id), sf.prizes().doc(`${kind}_${id}`));
    if (!row.exists || taken.exists) return null;
    const r = row.data() as Row;
    const placeIn = async (where: string) => {
      const key = r.order[`${period}_${where}`];
      return key === undefined ? 0 : (await table(kind).where(new FieldPath('order', `${period}_${where}`), '>', key).count().get()).data().count + 1;
    };
    const world = await placeIn('world');
    let country = 0;
    if (r.country) {
      const list = new FieldPath('order', `${period}_${r.country}`);
      const size = (await table(kind).where(list, '>', 0).count().get()).data().count;
      if (size >= COUNTRY_PRIZE_FROM) country = await placeIn(r.country);
    }
    const scope: Scope = country > 0 && country < world ? 'country' : 'world';
    const place = scope === 'country' ? country : world;
    const prize = prizeOf(kind, place);
    return prize ? { kind, period, place, scope, points: r.points, prize } : null;
  },

  async claim(playerId: string, kind: Kind, period: string) {
    const p = await load(playerId);
    const w = this.periodsBack(kind, Date.now()).includes(period) ? await this.waiting(p, kind, period) : null;
    if (w?.period !== period) throw new AppError(409, 'nothing_to_claim');
    const ref = sf.prizes().doc(`${kind}_${w.period}_${playerId}`);
    await db.runTransaction(async (tx) => {
      if ((await tx.get(ref)).exists) throw new AppError(409, 'already_claimed');
      tx.create(ref, { ...w, playerId, at: FieldValue.serverTimestamp() });
      if (w.prize.cup) tx.update(sf.players().doc(playerId), { [`cups.${['first', 'second', 'third'][w.place - 1]}`]: FieldValue.increment(1) });
    });
    sfLog('prize_taken', playerId, { kind, period: w.period, place: w.place, scope: w.scope });
    return w;
  },

  // ── The Duck Race ──────────────────────────────────────────────────────

  async group(race: ReturnType<typeof raceOf>, group: string, playerId: string, now: number) {
    const players = await groupCache.getOrLoad(group, async () => {
      const snap = await sf.duckEntries().where('group', '==', group).limit(RACERS).get();
      return snap.docs.map((d) => ({
        id: d.get('playerId'), name: d.get('name'), avatar: d.get('avatar'), points: d.get('points'), reachedAt: (d.get('reachedAt') as Ts).toMillis(), bot: false,
        // Entries from before these were kept go on as before (rules.ts, raceRows).
        ...(typeof d.get('coins') === 'number' ? { coins: d.get('coins') as number } : {}),
        ...(typeof d.get('before') === 'number' ? { before: d.get('before') as number } : {}),
      }) as Racer);
    });
    const number = Number(group.split('_')[1]) || 0;
    return raceRows(race, number, players, now).map((r) => ({ rank: r.rank, name: r.name, avatar: r.avatar, points: r.points, ...(r.id === playerId ? { me: true } : {}) }));
  },

  /** The race now: the player's group, or the one they would join, and whether an earlier result waits. */
  async duck(playerId: string) {
    const now = Date.now();
    const race = raceOf(now);
    const p = await load(playerId);
    const entry = p.duckRace === race.id ? await sf.duckEntries().doc(`${race.id}_${playerId}`).get() : null;
    let group = entry?.get('group') as string | undefined;
    if (!group) {
      const joined = ((await sf.duckRaces().doc(race.id).get()).get('joined') as number) ?? 0;
      group = `${race.id}_${Math.floor(joined / RACERS)}`;
    }
    if (entry) groupCache.delete(group);
    let rows = await this.group(race, group, playerId, now);
    // Not in it until the first win: shown last, with nothing yet, in the place they would take.
    if (!entry) rows = [...rows.slice(0, RACERS - 1), { rank: RACERS, name: p.name, avatar: p.avatar, points: 0, me: true }];
    return { race: race.id, endsInMs: race.endsAt - now, rows, result: await this.duckResult(p, now) };
  },

  /** The race that ended and was not seen yet: how it finished, and the prize. */
  async duckResult(p: Player, now: number) {
    const current = raceOf(now).id;
    const id = p.duckWaiting ?? (p.duckRace && p.duckRace !== current ? p.duckRace : null);
    if (!id) return null;
    const entry = await sf.duckEntries().doc(`${id}_${p.playerId}`).get();
    if (!entry.exists) return null;
    const race = raceOfId(Number(id));
    const rows = await this.group(race, entry.get('group'), p.playerId, race.endsAt);
    const place = rows.find((r) => r.me)?.rank ?? 0;
    const held = entry.get('coins');
    return { race: id, place, points: entry.get('points') as number, prize: prizeOf('duck', place, typeof held === 'number' ? held : null), rows };
  },

  /** The result of that race seen, its prize (if any) taken: once. */
  async claimDuck(playerId: string, race: string) {
    const p = await load(playerId);
    const r = await this.duckResult(p, Date.now());
    if (r?.race !== race) throw new AppError(409, 'nothing_to_claim');
    const ref = sf.prizes().doc(`duck_${r.race}_${playerId}`);
    await db.runTransaction(async (tx) => {
      if ((await tx.get(ref)).exists) throw new AppError(409, 'already_claimed');
      tx.create(ref, { kind: 'duck', period: r.race, place: r.place, points: r.points, prize: r.prize, playerId, at: FieldValue.serverTimestamp() });
      tx.update(sf.players().doc(playerId), p.duckWaiting === r.race ? { duckWaiting: null } : { duckRace: null });
    });
    sfLog('duck_prize_taken', playerId, { race: r.race, place: r.place });
    return { race: r.race, place: r.place, prize: r.prize };
  },
};
