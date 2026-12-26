import { hash } from '../services/tournamentRules';

/** Smash Festival's rules, apart from the database so they can be tested on their own. */

export const AVATARS = [
  'starfish', 'seagull', 'flamingo', 'coconut', 'beach_ball', 'bucket', 'crab', 'sandcastle', 'lifebuoy',
  'parrot', 'turtle', 'octopus', 'dolphin', 'pineapple', 'penguin', 'seal', 'ice_cream', 'pelican',
] as const;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

// ── Periods ────────────────────────────────────────────────────────────────

export type Kind = 'week' | 'month';
export type Period = { id: string; startsAt: number; endsAt: number };

const dayId = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** The week from Monday 00:00 UTC ("2026-12-14") or the month from its 1st ("2026-12"). */
export function periodOf(kind: Kind, ms: number): Period {
  const d = new Date(ms);
  if (kind === 'month') {
    const startsAt = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
    return { id: dayId(startsAt).slice(0, 7), startsAt, endsAt: Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) };
  }
  const midnight = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const startsAt = midnight - ((d.getUTCDay() + 6) % 7) * DAY;
  return { id: dayId(startsAt), startsAt, endsAt: startsAt + 7 * DAY };
}

export const periodBefore = (kind: Kind, ms: number): Period => periodOf(kind, periodOf(kind, ms).startsAt - 1);

// ── The order of a board ───────────────────────────────────────────────────

const KEY_FROM = Date.UTC(2026, 0, 1);
const KEY_SPAN = 20 * 366 * DAY;

/**
 * One number that puts a board in order: more points first, and on the same points whoever got
 * there first. (The points, plus a part under 1 that is larger the earlier it was.)
 */
export function orderKey(points: number, reachedAt: number): number {
  const t = Math.min(1, Math.max(0, (reachedAt - KEY_FROM) / KEY_SPAN));
  return points + (1 - t) * 0.999;
}

// ── How fast levels can be won ─────────────────────────────────────────────

export const SECONDS_PER_LEVEL = 15;
const FREE = 3;
/** The most levels taken at once (a long time offline). */
export const MAX_STEP = 200;
/** A new player who says they are past this many levels is not put on the boards. */
export const FIRST_MAX = 250;
export const SUSPECT_MARGIN = 25;
export const HIDE_AFTER = 3;

/** Up to which level a claim is taken now: what could have been played since the last one. */
export function allowedPassed(before: number, beforeAt: number, claimed: number, now: number): number {
  if (claimed <= before) return before;
  const played = FREE + Math.floor(Math.max(0, now - beforeAt) / 1000 / SECONDS_PER_LEVEL);
  return Math.min(claimed, before + Math.min(MAX_STEP, played));
}

// ── Prizes ─────────────────────────────────────────────────────────────────

export type Prize = { coins: number; rockets: number; lifeMinutes: number; cup?: boolean };
const prize = (coins: number, rockets: number, lifeMinutes: number, cup = false): Prize => ({ coins, rockets, lifeMinutes, ...(cup ? { cup } : {}) });

export type PrizeTable = Record<Kind | 'duck', [Prize, Prize, Prize, Prize]>;

/** The game's own; the owner's (economy.ts, smash_festival_config/economy) are given to prizeOf in their place. */
export const PRIZES: PrizeTable = {
  month: [prize(300, 2, 60, true), prize(200, 1, 30, true), prize(150, 1, 15, true), prize(0, 0, 0)],
  week: [prize(100, 1, 30), prize(75, 1, 15), prize(50, 0, 15), prize(0, 0, 0)],
  duck: [prize(2000, 0, 0), prize(1000, 0, 0), prize(500, 0, 0), prize(100, 0, 0)],
};

/** The week's and the month's first three have one; the Duck Race's first ten (the 4th to the 10th alike), the same for everyone. */
export function prizeOf(kind: Kind | 'duck', place: number, table: PrizeTable = PRIZES): Prize | null {
  // The week and the month: only the first three. The Duck Race: the first ten, from the 4th on the same.
  if (kind !== 'duck') return place < 1 || place > 3 ? null : table[kind][place - 1];
  return place < 1 || place > 10 ? null : table[kind][Math.min(place, 4) - 1];
}

// ── The Duck Race ──────────────────────────────────────────────────────────

export const RACE_HOURS = 48;
/** The Duck Race opens at this level: the levels before it bring no ducks (the game shows it locked till then). */
export const DUCK_FROM = 36;
export const RACERS = 50;
/** What a level's ducks are multiplied by: one step up with every level won, back to the first when one is lost. */
export const MULTIPLIERS = [1, 10, 50, 100];

/** The ducks of one level won: its points times the multiplier of that moment, nothing more; and the step the next one is played at. A level not won at the first try was lost before. */
export function ducksOf(points: number, firstTry: boolean, step: number): { ducks: number; step: number } {
  const at = firstTry ? Math.min(Math.max(0, step), MULTIPLIERS.length - 1) : 0;
  return { ducks: points * MULTIPLIERS[at], step: Math.min(at + 1, MULTIPLIERS.length - 1) };
}

/** Races follow one another, 48 hours each, the same for everyone; the first began on 1 January 2026. */
export function raceOf(ms: number): Period {
  return raceOfId(Math.floor((ms - KEY_FROM) / (RACE_HOURS * HOUR)));
}

export function raceOfId(n: number): Period {
  const startsAt = KEY_FROM + n * RACE_HOURS * HOUR;
  return { id: String(n), startsAt, endsAt: startsAt + RACE_HOURS * HOUR };
}

const NAMES = [
  'Mia', 'Lucas', 'Sofia', 'Noah', 'Yuki', 'Emma', 'Deniz', 'Leo', 'Chloe', 'Mateo', 'Hana', 'Oscar', 'Elif', 'Nina', 'Diego', 'Ivy', 'Marco', 'Lena', 'Sam', 'Aria',
  'Kaan', 'Ella', 'Hugo', 'Zoe', 'Ayla', 'Max', 'Ruby', 'Emre', 'Lily', 'Theo', 'Selin', 'Ben', 'Nora', 'Can', 'Alice', 'Finn', 'Ada', 'Luca', 'Maya', 'Tom',
];

/**
 * `coins`: what a player held when they joined the race (unknown for entries from before it was kept); `before`: their
 * ducks before their last win (as `points` when unknown). Both only on players.
 */
export type Racer = { id: string; name: string; avatar: string; points: number; reachedAt: number; bot: boolean; coins?: number; before?: number };

/**
 * Who runs in a place nobody has taken: the same one, at the same points, for everyone who looks. `smooth`: the level it
 * is playing counts in part, so its ducks grow a little at a time instead of a whole level at once (groups run for a
 * leader by their coins: bots then pass one another, and the leader, gradually).
 */
export function botAt(race: Period, group: number, place: number, now: number, smooth = false): Racer {
  const h = (k: string) => hash(`${race.id}|${group}|${place}|${k}`);
  const part = (k: string) => (h(k) % 10_000) / 10_000;
  // Most win a few levels, a few win many.
  const last = 1 + Math.floor(34 * part('last') ** 2.4);
  const gone = Math.min(1, Math.max(0, (now - race.startsAt) / (race.endsAt - race.startsAt)));
  // It begins some time after the start and goes at its own pace.
  const from = part('from') * 0.35;
  const played = last * Math.min(1, Math.max(0, (gone - from) / (0.97 - from)));
  const won = Math.floor(played);
  // Level by level, with the multiplier a player would have: some lose often, some hardly ever.
  const loses = 0.08 + 0.4 * part('loses');
  let points = 0;
  let step = 0;
  for (let i = 0; i < won; i++) {
    const d = h(`level${i}`) % 10;
    const got = ducksOf(d === 0 ? 3 : d <= 2 ? 2 : 1, part(`lost${i}`) >= loses, step);
    points += got.ducks;
    step = got.step;
  }
  if (smooth && won < last) {
    const d = h(`level${won}`) % 10;
    points += Math.floor((played - won) * ducksOf(d === 0 ? 3 : d <= 2 ? 2 : 1, part(`lost${won}`) >= loses, step).ducks);
  }
  const n = h('number') % 3 === 0 ? '' : String(1 + (h('digits') % 98));
  return {
    id: `bot_${h('id').toString(36)}`,
    name: NAMES[h('name') % NAMES.length] + n,
    avatar: AVATARS[h('avatar') % AVATARS.length],
    points,
    reachedAt: race.startsAt + Math.floor((race.endsAt - race.startsAt) * part('reached')),
    bot: true,
  };
}

// ── Bots that keep up with the players ──
// The first bots of a group follow its best real player: each sits at its own share of the leader's ducks (78% to 97%),
// a little further back just after the leader wins a level and creeping closer the longer the leader waits (about three
// hours), so the list stays close and first place is always within reach of someone. A leader ahead of every bot of the
// group on their own plays very well: no follower ever passes them. Otherwise the first follower may pass by up to 2%,
// so first place has to be earned. The other bots keep their own ducks. Still the same for everyone who looks: it
// depends only on the race, the group, the place, the time and the group's leader.

/** Bots that follow the leader. */
export const CHASERS = 6;
/** Their shares of the leader's ducks, from the first follower down. */
const CHASE_SHARE = [0.97, 0.94, 0.9, 0.86, 0.82, 0.78];
/** How long the followers take to creep back up after the leader's last win. */
const CREEP_MS = 3 * HOUR;

type Lead = { points: number; reachedAt: number };

/** `bot` as the `chase`th follower of `lead` (0 = the first); `strong`: the leader is ahead of every bot on their own. */
export function chaseOf(bot: Racer, race: Period, group: number, place: number, now: number, lead: Lead, chase: number, strong: boolean): Racer {
  if (chase < 0 || chase >= CHASERS || lead.points <= 0) return bot;
  const part = (k: string) => (hash(`${race.id}|${group}|${place}|${k}`) % 10_000) / 10_000;
  const at = Math.min(now, race.endsAt);
  // 0 just after the leader's last win, 1 after CREEP_MS without one; each follower at its own speed.
  const creep = Math.min(1, Math.max(0, (at - lead.reachedAt) / (CREEP_MS * (0.7 + 0.6 * part('creep')))));
  const base = CHASE_SHARE[chase] - 0.02 + 0.04 * part('share');
  const roof = strong ? 0.985 : chase === 0 ? 1.02 : 0.995;
  const share = Math.min(roof, base - 0.05 + 0.09 * creep);
  const follow = Math.floor(lead.points * share);
  if (follow <= bot.points) return bot;
  // Reached a little after the leader reached theirs, so a tie goes to the leader.
  return { ...bot, points: follow, reachedAt: Math.min(race.endsAt, Math.max(lead.reachedAt + 60_000, bot.reachedAt)) };
}

// ── Placed by the coins held (players who joined with their coins known) ──
// The prizes are the same for everyone; the coins a player held on joining decide where a leader who keeps winning
// finishes. A group is run for its best real player, the leader, so that the list stays believable and the race close:
// - Free bots never run away: each has its own ceiling, a step (3.5%) under the next one's, below the larger of 72% of
//   the leader's ducks and FLOOR ducks grown over the race; the best of them stand on theirs (a ladder). A leader who
//   wins levels is soon above all of them; one who hardly plays is passed by them one at a time, never by a crowd.
// - Followers (CHASERS) trail the leader, at least four within a quarter of their ducks. After each win of the leader
//   they fall back a little and creep up again over about three hours; and closer as the race goes on. They never pass
//   the leader, and no bot ever loses ducks.
// - Short of coins (under TOP_BELOW when joining), nothing more: the leader who keeps winning finishes first.
//   With plenty (from TOP_BELOW), second; with a great deal (from SECOND_BELOW), third. One follower, or two, trail like
//   the others until PACE_FROM of the race (the leader still believes they will win), then close in. The first passes,
//   a win of the leader takes the lead back for a while, and from PACE_SURE on it stays just ahead; the second passes
//   only at PACE_THIRD, the first ahead for good by then: a place lost at a time.
// Still the same for everyone who looks: only the race, the group, the place, the time and the group's players count.

/** Below this many coins when joining, the leader can finish first; from it on, second (or third: SECOND_BELOW). */
export const TOP_BELOW = 3000;
/** From this many coins on joining, a leader who keeps winning finishes third (Dec 23 2026, on the owner's word). */
export const SECOND_BELOW = 8000;
/** How many pacers a leader with these coins gets: the place they finish, less one. */
export const pacersFor = (coins: number) => (coins < TOP_BELOW ? 0 : coins < SECOND_BELOW ? 1 : 2);
/** Parts of the race: the pacer closes in from the first, and stays ahead from the second (about 41 and 46.5 hours). */
const PACE_FROM = 0.85;
const PACE_SURE = 0.97;
/** With a great deal of coins, the second pacer passes here (about 47.3 hours), the first already ahead for good. */
const PACE_THIRD = 0.985;
/** The ducks free bots may reach by the end of the race, whatever the leader has. */
const FLOOR = 1000;
/** Free bots stay under this part of the leader's ducks. */
const FREE_SHARE = 0.72;
/** The followers' parts of the leader's ducks at the start and at the end of the race, from the first follower down. */
const TRAIL_FROM = [0.86, 0.82, 0.77, 0.72, 0.67, 0.62];
const TRAIL_TO = [0.975, 0.95, 0.92, 0.88, 0.84, 0.8];

const gonePart = (race: Period, now: number) => Math.min(1, Math.max(0, (Math.min(now, race.endsAt) - race.startsAt) / (race.endsAt - race.startsAt)));

/** A player's ducks as the followers see them: from those before their last win up to all of them, over CREEP_MS. Never goes down. */
export function seenOf(p: Racer, now: number): number {
  const before = Math.min(p.points, p.before ?? p.points);
  const creep = Math.min(1, Math.max(0, (now - p.reachedAt) / CREEP_MS));
  return before + (p.points - before) * creep;
}

/** The best free bots stand on a ladder: each a step under the one before, so they pass a leader one at a time. */
const LADDER = 12;

/**
 * A free bot under its own ceiling: the `tier`th best of the group's free bots stops 3.5% (less a little of its own)
 * under the one before. The first LADDER of them stand right on their ceilings, the others under them with their own
 * ducks: a leader near the top is passed only by the bot just behind, one at a time, never by a crowd at once. The
 * ceiling grows by steps of 2% (smaller than the ladder's) and never comes down, so neither does a bot.
 */
function underCeiling(bot: Racer, race: Period, group: number, place: number, now: number, leader: number, tier: number): Racer {
  const part = (hash(`${race.id}|${group}|${place}|ceiling`) % 10_000) / 10_000;
  // From a tenth of FLOOR at the start, so the ladder never climbs faster than 2% in about ten minutes.
  const raw = Math.max(FREE_SHARE * leader, FLOOR * (0.1 + 0.9 * gonePart(race, now)));
  const roof = raw < 1 ? 0 : 1.02 ** Math.floor(Math.log(raw) / Math.log(1.02));
  const cap = Math.floor(roof * 0.965 ** tier * (1 - 0.008 * part));
  return tier < LADDER || bot.points > cap ? { ...bot, points: cap } : bot;
}

/** The `chase`th follower (0 = the first): its own part of the leader's ducks as seen; the first `pacers` of them pacers. */
function trailOf(bot: Racer, race: Period, group: number, place: number, now: number, lead: Racer, seen: number, chase: number, pacers: number): Racer {
  const part = (k: string) => (hash(`${race.id}|${group}|${place}|${k}`) % 10_000) / 10_000;
  const gone = gonePart(race, now);
  const jitter = 0.015 * (part('trail') - 0.5);
  const trail = (g: number) => Math.min(0.985, TRAIL_FROM[chase] + (TRAIL_TO[chase] - TRAIL_FROM[chase]) * g + jitter);
  let follow: number;
  if (chase === 0 && pacers > 0 && gone >= PACE_FROM) {
    // Closing in: from its trailing part up to 5% ahead of the leader as seen, so it passes about two thirds of the way;
    // a win of the leader puts them ahead again for a while. From PACE_SURE on, always just ahead.
    const k = Math.min(1, (gone - PACE_FROM) / (PACE_SURE - PACE_FROM));
    follow = Math.floor(seen * (trail(PACE_FROM) + (1.05 - trail(PACE_FROM)) * k));
    if (gone >= PACE_SURE) follow = Math.max(follow, Math.ceil(lead.points * 1.01) + 1);
  } else if (chase === 1 && pacers > 1 && gone >= PACE_FROM) {
    // The second pacer closes in right behind the leader, and passes only at PACE_THIRD, when the first is already
    // ahead for good: a place lost at a time, never two in one look. From then on, always just ahead.
    const k = Math.min(1, (gone - PACE_FROM) / (PACE_THIRD - PACE_FROM));
    follow = Math.min(Math.floor(seen * (trail(PACE_FROM) + (1 - trail(PACE_FROM)) * k)), lead.points - 1);
    if (gone >= PACE_THIRD) follow = Math.ceil(lead.points * 1.005) + 1;
  } else {
    follow = Math.min(Math.floor(seen * trail(gone)), lead.points - 1);
  }
  if (follow <= bot.points) return bot;
  // Reached after the leader reached theirs, so a tie goes to the leader.
  return { ...bot, points: follow, reachedAt: Math.min(race.endsAt, Math.max(lead.reachedAt + 60_000, bot.reachedAt)) };
}

/** A group as it stands: its players, the empty places filled, in order. */
export function raceRows(race: Period, group: number, players: Racer[], now: number): Array<Racer & { rank: number }> {
  const rows = players.slice(0, RACERS);
  let lead: Lead | undefined;
  let leader: Racer | undefined;
  for (const p of rows) if (!p.bot && p.points > 0 && (!lead || p.points > lead.points)) {
    lead = { points: p.points, reachedAt: p.reachedAt };
    leader = p;
  }
  const first = rows.length;
  const bots: Racer[] = [];
  const byCoins = leader?.coins != null;
  for (let place = first; place < RACERS; place++) bots.push(botAt(race, group, place, now, byCoins));
  if (leader && byCoins) {
    const at = Math.min(now, race.endsAt);
    // The leader's ducks as seen: the most of any player's, so it never goes down when another player takes the lead.
    const seen = Math.max(...rows.filter((p) => !p.bot).map((p) => seenOf(p, at)));
    const pacers = pacersFor(leader.coins ?? 0); // known here: byCoins
    // Each free bot's tier: its own place in an order of the group's (the same every time it is looked at).
    const tiers = bots.map((_, i) => i).sort((x, y) => hash(`${race.id}|${group}|${first + x}|tier`) - hash(`${race.id}|${group}|${first + y}|tier`));
    const tierOf = new Map(tiers.map((i, t) => [i, t]));
    for (let i = 0; i < bots.length; i++) bots[i] = underCeiling(bots[i], race, group, first + i, now, leader.points, tierOf.get(i)!);
    for (let i = 0; i < Math.min(CHASERS, bots.length); i++) bots[i] = trailOf(bots[i], race, group, first + i, now, leader, seen, i, pacers);
  } else if (lead) {
    const strong = bots.every((b) => lead!.points > b.points);
    for (let i = 0; i < Math.min(CHASERS, bots.length); i++) bots[i] = chaseOf(bots[i], race, group, first + i, now, lead, i, strong);
  }
  rows.push(...bots);
  rows.sort((a, b) => orderKey(b.points, b.reachedAt) - orderKey(a.points, a.reachedAt));
  return rows.map((r, i) => ({ ...r, rank: i + 1 }));
}
