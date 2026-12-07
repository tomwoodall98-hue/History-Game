/**
 * "Your Almanac": the player's own record, gathered and summed up. No DOM
 * here, so it is easy to test; src/ui/almanac.ts draws it.
 *
 * The games are the player's original results only: daily games, and the
 * first attempt at a past day from the archive. Practice replays are never
 * results, so they never get here (Persistence.playedGames leaves them out).
 *
 * With stats on, the server's copy of the player's daily results is merged
 * in (supabase/almanac.sql), so a player who restored their recovery code on
 * a new device sees the same record there. Games are keyed by their puzzle
 * date, one per day, so nothing is counted twice:
 *
 *   - a day in both places is one game; the device's copy keeps its guesses
 *     if its scores agree with the server's, and the server's scores win if
 *     they don't (the server's is the result that counted);
 *   - a day the server has as a daily game but this device has from the
 *     archive is the daily game (the day was played on the day, elsewhere);
 *   - a day only the server knows has scores but no guesses, and its
 *     questions come from the schedule.
 *
 * Games saved before guesses were kept have scores but no positions: they
 * count everywhere except on the map of guesses.
 */
import type { LngLat, PlayedGame, Question, Tier } from './types';
import { TIERS } from './types';
import type { ServerResult } from './statsApi';
import { computeStats, type HistoryEntry } from './storage';
import { BANDS, bandOf, type Rect } from './stats';
import { MAX_ROUND_SCORE, MAX_SCORE } from './scoring';
import { ERAS, REGIONS, eraOf, type Era, type Region } from './regions';
import type { HintLevel } from './hints';

/** A breakdown group needs this many rounds to be called strongest or weakest. */
export const MIN_CALLOUT_ROUNDS = 5;
/** Games in the rolling average. */
export const ROLLING_GAMES = 7;
/** A day's percentile counts towards the average only with someone else to compare with. */
export const MIN_PERCENTILE_PLAYERS = 2;

export interface AlmanacRound {
  /** Null when the question can't be known (a day outside the schedule). */
  questionId: string | null;
  score: number;
  /** Null when no position was kept (older games, and games known only to the server). */
  guess: LngLat | null;
  distanceKm: number | null;
  /** Hints taken (0 for every game from before hints, which had none to take). */
  hints: HintLevel;
}

export interface AlmanacGame {
  dateKey: string;
  /** Played on the day itself, or later from the archive. */
  via: 'daily' | 'archive';
  total: number;
  rounds: AlmanacRound[];
  /** Players that day, from the server; null when unknown. */
  players: number | null;
  /** Share of that day's players (0–100) who scored less; null when unknown. */
  percentile: number | null;
  /** Where the game came from: this device, the server, or both. */
  source: 'device' | 'server' | 'both';
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const hintLevel = (n: number | undefined): HintLevel => (n === 1 || n === 2 ? n : 0);
const sameScores = (a: number[], b: number[]) => a.length === b.length && a.every((v, i) => v === b[i]);

function fromDevice(g: PlayedGame, ids: string[] | null): AlmanacGame {
  const rounds = g.scores.map((score, i): AlmanacRound => {
    const r = g.rounds?.[i];
    const known = r && r.guess && Number.isFinite(r.distanceKm);
    return {
      questionId: r?.questionId || ids?.[i] || null,
      score,
      guess: known ? r.guess : null,
      distanceKm: known ? r.distanceKm : null,
      hints: hintLevel(r?.hints),
    };
  });
  return { dateKey: g.dateKey, via: g.via, total: sum(g.scores), rounds, players: null, percentile: null, source: 'device' };
}

function fromServer(r: ServerResult, ids: string[] | null): AlmanacGame {
  return {
    dateKey: r.date,
    via: 'daily',
    total: r.total,
    rounds: r.rounds.map((score, i) => ({ questionId: ids?.[i] ?? null, score, guess: null, distanceKm: null, hints: hintLevel(r.hints?.[i]) })),
    players: r.players,
    percentile: r.percentile,
    source: 'server',
  };
}

/**
 * The player's games from this device and (if it could be reached) the
 * server, one per day, oldest first. `scheduledIds` gives a day's question
 * ids, for games that didn't keep them.
 */
export function mergeGames(local: PlayedGame[], server: ServerResult[] | null, scheduledIds: (dateKey: string) => string[] | null): AlmanacGame[] {
  const byDay = new Map<string, AlmanacGame>();
  for (const g of local) byDay.set(g.dateKey, fromDevice(g, scheduledIds(g.dateKey)));
  for (const r of server ?? []) {
    const mine = byDay.get(r.date);
    if (mine && mine.via === 'daily' && sameScores(mine.rounds.map((x) => x.score), r.rounds)) {
      byDay.set(r.date, { ...mine, players: r.players, percentile: r.percentile, source: 'both' });
    } else {
      // Only the server has it, or the server's daily result outranks what is here.
      const ids = scheduledIds(r.date) ?? (mine ? mine.rounds.map((x) => x.questionId ?? '') : null);
      byDay.set(r.date, fromServer(r, ids?.every(Boolean) ? ids : null));
    }
  }
  return [...byDay.values()].sort((a, b) => (a.dateKey < b.dateKey ? -1 : a.dateKey > b.dateKey ? 1 : 0));
}

/** The games the Almanac shows: daily games only, or archive games too. */
export const selectGames = (games: AlmanacGame[], includeArchive: boolean) => (includeArchive ? games : games.filter((g) => g.via === 'daily'));

export interface Breakdown<K extends string | number> {
  key: K;
  /** Rounds played in this group. */
  rounds: number;
  /** Points scored in them. */
  points: number;
  /** Average points per round, unrounded; null with no rounds. */
  average: number | null;
}

export interface Callouts<K extends string | number> {
  strongest: Breakdown<K>;
  weakest: Breakdown<K>;
}

export interface TrendPoint {
  dateKey: string;
  total: number;
  /** Average of this game and up to ROLLING_GAMES − 1 before it. */
  rolling: number;
}

export interface GuessDot {
  dateKey: string;
  /** The round in its day, 0 … 6. */
  index: number;
  questionId: string;
  guess: LngLat;
  score: number;
  distanceKm: number;
}

/** How the player has used hints, over the games counted. */
export interface HintSummary {
  /** Hints taken. */
  used: number;
  /** Games with at least one hint: how many, and their average total (null with none). */
  withHints: { games: number; average: number | null };
  /** Games with none. */
  withoutHints: { games: number; average: number | null };
  /** Average points a round by hints taken in it: none, the continent, the continent and region. */
  byHints: Breakdown<HintLevel>[];
}

export interface AlmanacSummary {
  played: number;
  /** Average total; null with no games. */
  average: number | null;
  /** The best total, and the first day it was scored. */
  best: { total: number; dateKey: string } | null;
  /** Streaks of daily games played on the day (archive games never count). */
  currentStreak: number;
  longestStreak: number;
  /** Average percentile over the daily games the server could compare. */
  percentile: { average: number; days: number } | null;
  /** Games per band of 500 points. */
  histogram: number[];
  trend: TrendPoint[];
  byTier: Breakdown<Tier>[];
  byEra: Breakdown<Era>[];
  /** Only regions with rounds played, in REGIONS order. */
  byRegion: Breakdown<Region>[];
  regionCallouts: Callouts<Region> | null;
  eraCallouts: Callouts<Era> | null;
  /** Rounds with a known position, for the map. */
  guesses: GuessDot[];
  /** Rounds with no position kept. */
  unplaced: number;
  /** Rounds whose question isn't known (left out of the era and region breakdowns). */
  unknown: number;
  hints: HintSummary;
}

class Tally<K extends string | number> {
  private readonly totals = new Map<K, { rounds: number; points: number }>();
  constructor(private readonly keys: readonly K[]) {
    for (const k of keys) this.totals.set(k, { rounds: 0, points: 0 });
  }
  add(key: K, score: number): void {
    const t = this.totals.get(key);
    if (!t) return;
    t.rounds++;
    t.points += score;
  }
  rows(): Breakdown<K>[] {
    return this.keys.map((key) => {
      const { rounds, points } = this.totals.get(key)!;
      return { key, rounds, points, average: rounds ? points / rounds : null };
    });
  }
}

/**
 * The strongest and weakest of the groups with at least MIN_CALLOUT_ROUNDS
 * rounds; null unless two or more qualify and they differ.
 */
export function callouts<K extends string | number>(rows: Breakdown<K>[], minRounds = MIN_CALLOUT_ROUNDS): Callouts<K> | null {
  const ok = rows.filter((r): r is Breakdown<K> & { average: number } => r.rounds >= minRounds && r.average != null);
  if (ok.length < 2) return null;
  // Highest average first; on a tie, the group with more rounds is the surer call.
  const ranked = [...ok].sort((a, b) => b.average - a.average || b.rounds - a.rounds);
  const strongest = ranked[0];
  const weakest = [...ok].sort((a, b) => a.average - b.average || b.rounds - a.rounds)[0];
  if (strongest.average === weakest.average) return null;
  return { strongest, weakest };
}

/** The rolling average of each game's total over the last ROLLING_GAMES games. */
export function rollingTrend(games: { dateKey: string; total: number }[], window = ROLLING_GAMES): TrendPoint[] {
  return games.map((g, i) => {
    const span = games.slice(Math.max(0, i - window + 1), i + 1);
    return { dateKey: g.dateKey, total: g.total, rolling: sum(span.map((x) => x.total)) / span.length };
  });
}

/**
 * Everything the Almanac shows, from the games selected (see selectGames).
 * Streaks always come from `all` daily games, whatever is selected.
 */
export function summarise(games: AlmanacGame[], questions: ReadonlyMap<string, Question>, todayKey: string, all: AlmanacGame[] = games): AlmanacSummary {
  const totals = games.map((g) => g.total);
  let best: AlmanacSummary['best'] = null;
  for (const g of games) if (!best || g.total > best.total) best = { total: g.total, dateKey: g.dateKey };

  const daily: Record<string, HistoryEntry> = {};
  for (const g of all) if (g.via === 'daily') daily[g.dateKey] = { p: 0, s: g.rounds.map((r) => r.score) };
  const streaks = computeStats(daily, todayKey);

  const compared = games.filter((g) => g.via === 'daily' && g.percentile != null && g.players != null && g.players >= MIN_PERCENTILE_PLAYERS);
  const percentile = compared.length ? { average: sum(compared.map((g) => g.percentile!)) / compared.length, days: compared.length } : null;

  const histogram = Array.from({ length: BANDS }, () => 0);
  for (const t of totals) histogram[bandOf(t)]++;

  const tiers = new Tally<Tier>(TIERS);
  const eras = new Tally<Era>(ERAS);
  const regions = new Tally<Region>(REGIONS);
  const byHints = new Tally<HintLevel>([0, 1, 2]);
  const guesses: GuessDot[] = [];
  let unplaced = 0;
  let unknown = 0;
  for (const g of games) {
    g.rounds.forEach((r, i) => {
      const q = r.questionId ? questions.get(r.questionId) : undefined;
      // Q1 … Q7 are tiers 1 … 7, so the tier is known even without the question.
      tiers.add(q?.tier ?? TIERS[i], r.score);
      byHints.add(r.hints, r.score);
      if (q) {
        eras.add(eraOf(q.year), r.score);
        if (q.region) regions.add(q.region, r.score);
      } else unknown++;
      if (q && r.guess && r.distanceKm != null) {
        guesses.push({ dateKey: g.dateKey, index: i, questionId: q.id, guess: r.guess, score: r.score, distanceKm: r.distanceKm });
      } else unplaced++;
    });
  }
  const byEra = eras.rows();
  const hinted = games.filter((g) => g.rounds.some((r) => r.hints > 0));
  const unhinted = games.filter((g) => g.rounds.every((r) => r.hints === 0));
  const group = (gs: AlmanacGame[]) => ({ games: gs.length, average: gs.length ? sum(gs.map((g) => g.total)) / gs.length : null });
  const byRegion = regions.rows().filter((r) => r.rounds > 0);

  return {
    played: games.length,
    average: games.length ? sum(totals) / games.length : null,
    best,
    currentStreak: streaks.currentStreak,
    longestStreak: streaks.maxStreak,
    percentile,
    histogram,
    trend: rollingTrend(games),
    byTier: tiers.rows(),
    byEra,
    byRegion,
    regionCallouts: callouts(byRegion),
    eraCallouts: callouts(byEra),
    guesses,
    unplaced,
    unknown,
    hints: {
      used: sum(games.flatMap((g) => g.rounds.map((r) => r.hints))),
      withHints: group(hinted),
      withoutHints: group(unhinted),
      byHints: byHints.rows(),
    },
  };
}

// --------------------------------------------------------- chart maths ---

/** Where each point of the trend sits in `plot`: games spaced evenly, 0 … MAX_SCORE up the side. */
export function trendGeometry(trend: TrendPoint[], plot: Rect): { games: [number, number][]; rolling: [number, number][] } {
  const n = trend.length;
  const x = (i: number) => (n === 1 ? plot.x + plot.w / 2 : plot.x + (i / (n - 1)) * plot.w);
  const y = (v: number) => plot.y + plot.h - (Math.max(0, Math.min(MAX_SCORE, v)) / MAX_SCORE) * plot.h;
  return {
    games: trend.map((p, i) => [x(i), y(p.total)]),
    rolling: trend.map((p, i) => [x(i), y(p.rolling)]),
  };
}

/** An SVG path through points. */
export const linePath = (pts: [number, number][]) => pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join('');

/** A round average as a share of full marks, for the breakdown bars. */
export const barShare = (average: number | null) => (average == null ? 0 : Math.max(0, Math.min(1, average / MAX_ROUND_SCORE)));
