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

const PRIZES: Record<Kind | 'duck', [Prize, Prize, Prize, Prize]> = {
  month: [prize(300, 2, 60, true), prize(200, 1, 30, true), prize(150, 1, 15, true), prize(0, 0, 0)],
  week: [prize(100, 1, 30), prize(75, 1, 15), prize(50, 0, 15), prize(0, 0, 0)],
  duck: [prize(2000, 0, 0), prize(1000, 0, 0), prize(500, 0, 0), prize(100, 0, 0)],
};

/**
 * What a race's coin prize is multiplied by, from the coins the player held when they joined it: a player short of
 * coins gets more, one with plenty a little less (as the levels' own prizes follow how the player is doing). The game
 * has the same table (BSPrizeScale.cs) and shows the prizes with it. No coins known (an entry from before): x1.
 */
export const COIN_STEPS: Array<[below: number, factor: number]> = [[1000, 1.25], [3000, 1], [8000, 0.9], [Infinity, 0.75]];
export const coinFactor = (coins?: number | null): number =>
  coins == null || !Number.isFinite(coins) ? 1 : COIN_STEPS.find(([below]) => coins < below)![1];
/** A prize times the factor, to the nearest 5 coins. */
export const scaled = (coins: number, held?: number | null): number => Math.round((coins * coinFactor(held)) / 5) * 5;

/** The week's and the month's first three have one; the Duck Race's first ten (the 4th to the 10th alike), by the coins held when it was joined. */
export function prizeOf(kind: Kind | 'duck', place: number, held?: number | null): Prize | null {
  // The week and the month: only the first three. The Duck Race: the first ten, from the 4th on the same.
  if (kind !== 'duck') return place < 1 || place > 3 ? null : PRIZES[kind][place - 1];
  if (place < 1 || place > 10) return null;
  const p = PRIZES[kind][Math.min(place, 4) - 1];
  return held == null ? p : { ...p, coins: scaled(p.coins, held) };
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

/** Who runs in a place nobody has taken: the same one, at the same points, for everyone who looks. */
export function botAt(race: Period, group: number, place: number, now: number): Racer {
  const h = (k: string) => hash(`${race.id}|${group}|${place}|${k}`);
  const part = (k: string) => (h(k) % 10_000) / 10_000;
  // Most win a few levels, a few win many.
  const last = 1 + Math.floor(34 * part('last') ** 2.4);
  const gone = Math.min(1, Math.max(0, (now - race.startsAt) / (race.endsAt - race.startsAt)));
  // It begins some time after the start and goes at its own pace.
  const from = part('from') * 0.35;
  const won = Math.floor(last * Math.min(1, Math.max(0, (gone - from) / (0.97 - from))));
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
// A group is run for its best real player, the leader, so that the list stays believable and the race always close:
// - Free bots never run away: they stay under a ceiling, the larger of 72% of the leader's ducks and FLOOR ducks grown
//   over the race, the best of them still apart. A leader who wins levels is soon above all of them; one who hardly plays
//   is not (first place has to be earned).
// - Followers (CHASERS) trail the leader, at least four within a quarter of their ducks. After each win of the leader
//   they fall back a little and creep up again over about three hours; and closer as the race goes on. None ever passes
//   the leader, and none ever loses ducks: no one drops all of a sudden, no gap opens at once.
// - Short of coins (under TOP_BELOW when joining), nothing more: the leader who keeps winning finishes first.
//   With plenty, the first follower becomes a pacer, a little ahead of the leader (1% to 6%), so they finish second.
// Still the same for everyone who looks: only the race, the group, the place, the time and the group's players count.

/** Below this many coins when joining, the leader can finish first; from it on, second. */
export const TOP_BELOW = 3000;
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

/**
 * A free bot under its ceiling, softly: up to half of it a bot keeps its own ducks, above that more and more of them are
 * left out, so the best bots still lie apart (no crowd just under the ceiling), and none passes it. Never fewer ducks
 * later: the ceiling only grows, and more ducks of its own never give a bot fewer.
 */
function underCeiling(bot: Racer, race: Period, now: number, leader: number): Racer {
  const roof = Math.max(FREE_SHARE * leader, FLOOR * gonePart(race, now));
  if (bot.points <= roof / 2) return bot;
  // Smoothly bent from half the ceiling on (no knee where bots would bunch up): twice the ceiling of its own ducks
  // gives three quarters of it, eight times about nine tenths.
  const soft = Math.min(0.99, 0.5 + 0.09 * Math.log(1 + (bot.points / roof - 0.5) / 0.09));
  return { ...bot, points: Math.floor(roof * soft) };
}

/** The `chase`th follower (0 = the first): its own part of the leader's ducks as seen; the first one a pacer when `pace`. */
function trailOf(bot: Racer, race: Period, group: number, place: number, now: number, lead: Racer, seen: number, chase: number, pace: boolean): Racer {
  const part = (k: string) => (hash(`${race.id}|${group}|${place}|${k}`) % 10_000) / 10_000;
  const gone = gonePart(race, now);
  const jitter = 0.015 * (part('trail') - 0.5);
  let follow: number;
  if (pace && chase === 0) {
    // A little ahead whatever happens: of the leader's ducks as seen, and never under 1% more than all of them.
    follow = Math.max(Math.ceil(seen * (1.035 + 0.025 * gone)), Math.ceil(lead.points * 1.01) + 1);
  } else {
    const share = Math.min(0.985, TRAIL_FROM[chase] + (TRAIL_TO[chase] - TRAIL_FROM[chase]) * gone + jitter);
    follow = Math.min(Math.floor(seen * share), lead.points - 1);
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
  for (let place = first; place < RACERS; place++) bots.push(botAt(race, group, place, now));
  if (leader && leader.coins != null) {
    const at = Math.min(now, race.endsAt);
    // The leader's ducks as seen: the most of any player's, so it never goes down when another player takes the lead.
    const seen = Math.max(...rows.filter((p) => !p.bot).map((p) => seenOf(p, at)));
    const pace = leader.coins >= TOP_BELOW;
    for (let i = 0; i < bots.length; i++) bots[i] = underCeiling(bots[i], race, now, leader.points);
    for (let i = 0; i < Math.min(CHASERS, bots.length); i++) bots[i] = trailOf(bots[i], race, group, first + i, now, leader, seen, i, pace);
  } else if (lead) {
    const strong = bots.every((b) => lead!.points > b.points);
    for (let i = 0; i < Math.min(CHASERS, bots.length); i++) bots[i] = chaseOf(bots[i], race, group, first + i, now, lead, i, strong);
  }
  rows.push(...bots);
  rows.sort((a, b) => orderKey(b.points, b.reachedAt) - orderKey(a.points, a.reachedAt));
  return rows.map((r, i) => ({ ...r, rank: i + 1 }));
}
