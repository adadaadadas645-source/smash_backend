/**
 * Where the players get stuck, level by level, from what the game already sends: the players (levels passed, when they
 * came and were last seen) and the results of their levels (skillRules.ts). Shown by levelReport.ts.
 */
export interface ReportPlayer {
  id: string;
  passed: number;
  createdAt: number;
  /** The last sign of life: opened the game, passed a level, sent a result. */
  seenAt: number;
}

export interface ReportResult {
  playerId: string;
  level: number;
  won: boolean;
  /** Left in the middle, or the game closed: from 1.10 on. */
  quit: boolean;
  tryNo: number;
  ballsLeft: number;
  extraBalls: number;
  continues: number;
  seconds: number;
  at: number;
}

export interface LevelRow {
  level: number;
  /** Of the new players: how many came to this level, passed it, and stopped here (not seen for STOPPED_MS). */
  reached: number;
  passed: number;
  stopped: number;
  /** Of every player's results: tries, how they ended, wins on the first try. */
  tries: number;
  wins: number;
  losses: number;
  quits: number;
  players: number;
  firstTries: number;
  firstWins: number;
  /** At a win, on average: which try it was, and the balls left (those added taken off). Null without a win. */
  winTry: number | null;
  spareBalls: number | null;
  continues: number;
  seconds: number | null;
}

export interface LevelReport {
  newPlayers: number;
  activeToday: number;
  /** The new players' middle one: levels passed. */
  median: number;
  results: number;
  rows: LevelRow[];
}

/** Not seen for so long: stopped. Before that the player may only be away for the day. */
export const STOPPED_MS = 2 * 86_400_000;
/** Fewer players than this say little about a level. */
export const ENOUGH = 5;

export const share = (part: number, of: number): number | null => (of > 0 ? part / of : null);
const mean = (sum: number, n: number): number | null => (n > 0 ? sum / n : null);

/** `players`: those who came in the time looked at. `results`: everyone's in that time. `active`: seen in the last day. */
export function levelReport(players: ReportPlayer[], results: ReportResult[], activeToday: number, now: number): LevelReport {
  let last = 0;
  for (const p of players) last = Math.max(last, p.passed + 1);
  for (const r of results) last = Math.max(last, r.level);

  // How many of the new ones stand at each number of levels passed.
  const at = new Map<number, number>();
  const stoppedAt = new Map<number, number>();
  const add = (m: Map<number, number>, k: number) => m.set(k, (m.get(k) ?? 0) + 1);
  for (const p of players) {
    add(at, p.passed);
    if (now - p.seenAt > STOPPED_MS) add(stoppedAt, p.passed);
  }

  const byLevel = new Map<number, ReportResult[]>();
  for (const r of results) {
    const list = byLevel.get(r.level);
    if (list) list.push(r);
    else byLevel.set(r.level, [r]);
  }

  const rows: LevelRow[] = [];
  let reached = players.length;
  for (let level = 1; level <= last; level++) {
    const here = at.get(level - 1) ?? 0;
    const list = byLevel.get(level) ?? [];
    const passed = reached - here;
    if (reached > 0 || list.length > 0) {
      const wins = list.filter((r) => r.won);
      const quits = list.filter((r) => !r.won && r.quit);
      const first = list.filter((r) => r.tryNo === 1);
      const sum = (rs: ReportResult[], of: (r: ReportResult) => number) => rs.reduce((n, r) => n + of(r), 0);
      rows.push({
        level,
        reached,
        passed,
        stopped: stoppedAt.get(level - 1) ?? 0,
        tries: list.length,
        wins: wins.length,
        losses: list.length - wins.length - quits.length,
        quits: quits.length,
        players: new Set(list.map((r) => r.playerId)).size,
        firstTries: first.length,
        firstWins: first.filter((r) => r.won).length,
        winTry: mean(sum(wins, (r) => r.tryNo), wins.length),
        spareBalls: mean(sum(wins, (r) => Math.max(0, r.ballsLeft - r.extraBalls)), wins.length),
        continues: sum(list, (r) => r.continues),
        seconds: mean(sum(list, (r) => r.seconds), list.length),
      });
    }
    reached = passed;
  }

  const sorted = players.map((p) => p.passed).sort((a, b) => a - b);
  return { newPlayers: players.length, activeToday, median: sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)] : 0, results: results.length, rows };
}

/** Where most of the new players stopped. */
export const mostLeft = (r: LevelReport, n = 10): LevelRow[] =>
  r.rows.filter((x) => x.stopped > 0).sort((a, b) => b.stopped - a.stopped || a.level - b.level).slice(0, n);

/** Where a try is most often not won, among the levels enough players tried. */
export const hardest = (r: LevelReport, n = 10): LevelRow[] =>
  r.rows.filter((x) => x.players >= ENOUGH && x.wins < x.tries).sort((a, b) => a.wins / a.tries - b.wins / b.tries || b.tries - a.tries).slice(0, n);
