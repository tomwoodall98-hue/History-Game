/**
 * Talks to Supabase for private leagues (supabase/leagues.sql), through the
 * same short-timeout, never-throwing caller as the daily stats. Every call
 * that touches a player's leagues sends their player id, which is what
 * authorises it; nothing here ever receives another player's id.
 */
import { createCaller, TIMEOUT_MS, type CallerOptions, type StatsConfig } from './statsApi';
import type { Board } from './leaderboard';
import {
  parseLeagueAction,
  parseLeagueBoard,
  parseLeagueMembers,
  parseLeaguePreview,
  parseMyLeagues,
  parseStandings,
  type LeagueAction,
  type LeagueBoard,
  type LeagueMembers,
  type LeaguePreview,
  type MyLeagues,
  type Standing,
} from './leagues';

/** The league is gone for this player: left, removed, or deleted. */
export const GONE = 'gone';
/** No league has this code. */
export const NOT_FOUND = 'not-found';

export interface LeagueService {
  /** The player's leagues; null on any failure. */
  mine(playerId: string): Promise<MyLeagues | null>;
  /** What a code leads to, before joining; null on any failure. */
  preview(code: string): Promise<LeaguePreview | typeof NOT_FOUND | null>;
  create(playerId: string, name: string): Promise<LeagueAction>;
  join(playerId: string, code: string): Promise<LeagueAction>;
  leave(playerId: string, leagueId: string): Promise<LeagueAction>;
  /** A league's members, for a member; null on any failure. */
  members(playerId: string, leagueId: string): Promise<LeagueMembers | typeof GONE | null>;
  rename(playerId: string, leagueId: string, name: string): Promise<LeagueAction>;
  /** A new join code; the old one stops working. */
  newCode(playerId: string, leagueId: string): Promise<LeagueAction>;
  /** The owner takes a member out, by username. */
  remove(playerId: string, leagueId: string, username: string): Promise<LeagueAction>;
  delete(playerId: string, leagueId: string): Promise<LeagueAction>;
  /** One of a league's four boards; null on any failure. */
  board(leagueId: string, board: Board, playerId: string): Promise<LeagueBoard | typeof GONE | null>;
  /** Where the player stands today in each league; null on any failure. */
  standings(playerId: string): Promise<Standing[] | null>;
}

const UNAVAILABLE: LeagueAction = { ok: false, reason: 'unavailable' };

export function createLeagueService(
  config: StatsConfig,
  fetchImpl: typeof fetch = (...a) => fetch(...a),
  timeoutMs = TIMEOUT_MS,
  /** In a preview, only reads go through: founding, joining and managing leagues are refused (see site.ts). */
  options: CallerOptions = {},
): LeagueService {
  const call = createCaller(config, fetchImpl, timeoutMs, options);
  const action = (fn: string, body: Record<string, unknown>) =>
    call(`rpc/${fn}`, body, async (res) => (res.ok ? parseLeagueAction(await res.json()) : UNAVAILABLE), UNAVAILABLE);

  return {
    mine: (playerId) => call('rpc/my_leagues', { p_player_id: playerId }, async (res) => (res.ok ? parseMyLeagues(await res.json()) : null), null),
    preview: (code) =>
      call(
        'rpc/league_by_code',
        { p_code: code },
        async (res) => {
          if (!res.ok) return null;
          const p = parseLeaguePreview(await res.json());
          return p === null ? NOT_FOUND : (p ?? null);
        },
        null,
      ),
    create: (playerId, name) => action('create_league', { p_player_id: playerId, p_name: name }),
    join: (playerId, code) => action('join_league', { p_player_id: playerId, p_code: code }),
    leave: (playerId, leagueId) => action('leave_league', { p_player_id: playerId, p_league_id: leagueId }),
    members: (playerId, leagueId) =>
      call(
        'rpc/league_members_list',
        { p_player_id: playerId, p_league_id: leagueId },
        async (res) => {
          if (!res.ok) return null;
          const m = parseLeagueMembers(await res.json());
          return m === null ? GONE : (m ?? null);
        },
        null,
      ),
    rename: (playerId, leagueId, name) => action('rename_league', { p_player_id: playerId, p_league_id: leagueId, p_name: name }),
    newCode: (playerId, leagueId) => action('regenerate_league_code', { p_player_id: playerId, p_league_id: leagueId }),
    remove: (playerId, leagueId, username) => action('remove_league_member', { p_player_id: playerId, p_league_id: leagueId, p_username: username }),
    delete: (playerId, leagueId) => action('delete_league', { p_player_id: playerId, p_league_id: leagueId }),
    board: (leagueId, board, playerId) =>
      call(
        'rpc/league_leaderboard',
        { p_league_id: leagueId, p_board: board, p_player_id: playerId },
        async (res) => {
          if (!res.ok) return null;
          const lb = parseLeagueBoard(await res.json());
          if (lb === null) return GONE;
          return lb && lb.board === board && lb.league.id === leagueId ? lb : null;
        },
        null,
      ),
    standings: (playerId) =>
      call('rpc/my_league_standings', { p_player_id: playerId }, async (res) => (res.ok ? parseStandings(await res.json()) : null), null),
  };
}
