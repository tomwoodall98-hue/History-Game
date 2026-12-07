/**
 * Talks to Supabase for the anonymous daily stats and the Roll of Honour,
 * with plain fetch.
 *
 * Only a handful of calls are needed (insert a result, and a few RPCs), so this
 * avoids @supabase/supabase-js, which would add ~59 KB gzipped to a game
 * whose own code is ~95 KB. Every call has a short timeout and never throws:
 * the game must play exactly the same when Supabase is down or slow.
 *
 * The SQL is in supabase/daily-stats.sql (results and stats),
 * supabase/profiles-leaderboards.sql (usernames and leaderboards) and
 * supabase/almanac.sql (a player's own results, for the Almanac). Private
 * leagues (supabase/leagues.sql) have a client of their own, leagueApi.ts,
 * sharing the same caller.
 */
import { parseStats, type DayStats } from './stats';
import { parseLeaderboard, type Board, type Leaderboard } from './leaderboard';
import { isClaimProblem, type ClaimProblem } from './username';
import { MAX_ROUND_SCORE, MAX_SCORE, ROUNDS } from './scoring';
import { isHintLevel, HINTS_PER_GAME } from './hints';
import { allowedInPreview } from './site';

export interface StatsConfig {
  /** https://<project>.supabase.co */
  url: string;
  /** The publishable (anon) key. Never a secret or service-role key. */
  key: string;
}

/** A finished daily game, as submitted. No personal data. */
export interface Submission {
  playerId: string;
  date: string;
  total: number;
  rounds: number[];
  /** Hints taken in each round, Q1 … Q7 (0–2 each); the round scores already have them taken off. */
  hints?: number[];
}

/** A player's entry on the roll, as my_profile() returns it. */
export interface Profile {
  username: string | null;
  /** Daily games recorded for the player id. */
  games: number;
}

/** One of the player's own daily results, as my_results() returns it. */
export interface ServerResult {
  /** The puzzle's date key. */
  date: string;
  total: number;
  /** Round scores, Q1 … Q7. */
  rounds: number[];
  /** Hints taken in each round (parseResults fills in 0s for results sent before hints, or a server without them). */
  hints?: number[];
  /** Players that day, the player included. */
  players: number;
  /** Share of that day's players (0–100) who scored less. */
  percentile: number;
}

export type ClaimResult = { ok: true; username: string } | { ok: false; reason: ClaimProblem | 'unavailable' };

export interface StatsService {
  /** True once the result is stored (or was stored before); false on any failure. */
  submit(s: Submission): Promise<boolean>;
  /** A day's aggregates, with the percentile for `score`; null on any failure. */
  stats(date: string, score: number | null): Promise<DayStats | null>;
  /** The name (if any) on a player id; null on any failure. */
  profile(playerId: string): Promise<Profile | null>;
  /** Claims or changes the player's name. */
  claim(playerId: string, username: string): Promise<ClaimResult>;
  /** One leaderboard, with the player's own row; null on any failure. */
  leaderboard(board: Board, playerId: string | null): Promise<Leaderboard | null>;
  /** Every daily result recorded for a player id, oldest first; null on any failure. */
  myResults(playerId: string): Promise<ServerResult[] | null>;
}

const isScore = (v: unknown, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max;

/** Seven rounds' hints, 0–2 each, within the game's budget. */
export const isHintArray = (v: unknown): v is number[] =>
  Array.isArray(v) && v.length === ROUNDS && v.every(isHintLevel) && v.reduce((a: number, b: number) => a + b, 0) <= HINTS_PER_GAME;

/** Checks my_results()'s reply. A malformed row spoils the lot: better none than wrong ones. */
export function parseResults(raw: unknown): ServerResult[] | null {
  if (!Array.isArray(raw)) return null;
  const out: ServerResult[] = [];
  const seen = new Set<string>();
  for (const v of raw) {
    const r = v as Record<string, unknown> | null;
    if (!r || typeof r !== 'object') return null;
    if (typeof r.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(r.date) || seen.has(r.date)) return null;
    if (!isScore(r.total, MAX_SCORE)) return null;
    if (!Array.isArray(r.rounds) || r.rounds.length !== ROUNDS || !r.rounds.every((x) => isScore(x, MAX_ROUND_SCORE))) return null;
    if (r.rounds.reduce((a: number, b: number) => a + b, 0) !== r.total) return null;
    // Hints are optional: older rows, and servers not yet migrated, have none.
    const hints = r.hints == null ? Array.from({ length: ROUNDS }, () => 0) : r.hints;
    if (!isHintArray(hints)) return null;
    if (typeof r.players !== 'number' || !Number.isInteger(r.players) || r.players < 1) return null;
    if (typeof r.percentile !== 'number' || !Number.isFinite(r.percentile) || r.percentile < 0 || r.percentile > 100) return null;
    seen.add(r.date);
    out.push({ date: r.date, total: r.total, rounds: [...r.rounds], hints: [...hints], players: r.players, percentile: r.percentile });
  }
  return out;
}

export function parseProfile(raw: unknown): Profile | null {
  const r = raw as Record<string, unknown> | null;
  if (!r || typeof r !== 'object') return null;
  if (!(r.username === null || (typeof r.username === 'string' && /^[A-Za-z0-9_]{1,20}$/.test(r.username)))) return null;
  if (typeof r.games !== 'number' || !Number.isInteger(r.games) || r.games < 0) return null;
  return { username: r.username, games: r.games };
}

export function parseClaim(raw: unknown): ClaimResult {
  const r = raw as Record<string, unknown> | null;
  if (r?.ok === true && typeof r.username === 'string' && /^[A-Za-z0-9_]{3,20}$/.test(r.username)) return { ok: true, username: r.username };
  if (r?.ok === false && isClaimProblem(r.reason)) return { ok: false, reason: r.reason };
  return { ok: false, reason: 'unavailable' };
}

export const TIMEOUT_MS = 3000;

/** Reads the Vite env vars; null (stats switched off) if either is missing or unsafe. */
export function statsConfig(env: { VITE_SUPABASE_URL?: string; VITE_SUPABASE_PUBLISHABLE_KEY?: string }): StatsConfig | null {
  const url = env.VITE_SUPABASE_URL?.trim().replace(/\/+$/, '') ?? '';
  const key = env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim() ?? '';
  // https, or http on this machine (a local Supabase: `supabase start`).
  if (!/^(https:\/\/[^/\s]+|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?)$/.test(url) || !key) return null;
  if (isPrivilegedKey(key)) {
    console.error('Chronomap: a secret or service-role key was configured for the browser; stats are disabled. Use the publishable key.');
    return null;
  }
  return { url, key };
}

/** Secret keys (sb_secret_…) and legacy service-role JWTs must never ship to browsers. */
export function isPrivilegedKey(key: string): boolean {
  if (key.startsWith('sb_secret_')) return true;
  const parts = key.split('.');
  if (parts.length !== 3) return false;
  try {
    const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/'))) as { role?: string };
    return payload.role === 'service_role';
  } catch {
    return false;
  }
}

/** One POST to the REST API: `read` turns the response into a value, and any failure gives `fallback`. */
export type Caller = <T>(path: string, body: unknown, read: (res: Response) => Promise<T>, fallback: T, headers?: Record<string, string>) => Promise<T>;

export interface CallerOptions {
  /**
   * A preview (not the production site, see site.ts): only read-only
   * functions are called; every write gets its fallback without a request.
   */
  readOnly?: boolean;
}

/** POSTs with a timeout covering the whole exchange, body included. Never throws. */
export function createCaller(config: StatsConfig, fetchImpl: typeof fetch = (...a) => fetch(...a), timeoutMs = TIMEOUT_MS, options: CallerOptions = {}): Caller {
  return async (path, body, read, fallback, headers = {}) => {
    if (options.readOnly && !allowedInPreview(path)) return fallback;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetchImpl(`${config.url}/rest/v1/${path}`, {
        method: 'POST',
        headers: { apikey: config.key, 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      return await read(res);
    } catch {
      return fallback; // offline, blocked, timed out, or not JSON
    } finally {
      clearTimeout(timer);
    }
  };
}

export function createStatsService(
  config: StatsConfig,
  fetchImpl: typeof fetch = (...a) => fetch(...a),
  timeoutMs = TIMEOUT_MS,
  options: CallerOptions = {},
): StatsService {
  const call = createCaller(config, fetchImpl, timeoutMs, options);
  const insert = (row: Record<string, unknown>) =>
    call(
      'daily_results',
      row,
      // 409: this player's result for the day is already in. 400 is kept apart:
      // it is what a server without the hints column says (see below).
      async (res) => (res.ok || res.status === 409 ? 'ok' : res.status === 400 ? 'bad-request' : 'failed'),
      'failed' as 'ok' | 'bad-request' | 'failed',
      // Nothing comes back: anon may insert but never read.
      { Prefer: 'return=minimal' },
    );

  return {
    submit: async ({ playerId, date, total, rounds, hints }) => {
      const row = { player_id: playerId, puzzle_date: date, total, rounds };
      if (!hints) return (await insert(row)) === 'ok';
      const first = await insert({ ...row, hints });
      // A database not yet given the hints column (supabase/migrations/2026-12-hints.sql)
      // refuses the unknown column with a 400: the result still counts without them.
      if (first === 'bad-request') return (await insert(row)) === 'ok';
      return first === 'ok';
    },
    stats: (date, score) =>
      call('rpc/daily_stats', { p_date: date, p_score: score }, async (res) => (res.ok ? parseStats(await res.json()) : null), null),
    profile: (playerId) =>
      call('rpc/my_profile', { p_player_id: playerId }, async (res) => (res.ok ? parseProfile(await res.json()) : null), null),
    claim: (playerId, username) =>
      call(
        'rpc/claim_username',
        { p_player_id: playerId, p_username: username },
        async (res): Promise<ClaimResult> => (res.ok ? parseClaim(await res.json()) : { ok: false, reason: 'unavailable' }),
        { ok: false, reason: 'unavailable' } as ClaimResult,
      ),
    leaderboard: (board, playerId) =>
      call(
        'rpc/leaderboard',
        { p_board: board, p_player_id: playerId },
        async (res) => {
          const lb = res.ok ? parseLeaderboard(await res.json()) : null;
          return lb && lb.board === board ? lb : null;
        },
        null,
      ),
    myResults: (playerId) =>
      call('rpc/my_results', { p_player_id: playerId }, async (res) => (res.ok ? parseResults(await res.json()) : null), null),
  };
}
