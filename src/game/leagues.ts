/**
 * Private leagues: the rules for names and join codes, the limits, the
 * server's replies checked before use, and the end-screen standings line.
 * No DOM here.
 *
 * The database is the authority (supabase/leagues.sql): it enforces every
 * rule and limit below again, and tests/leaguesSql.test.ts checks the two
 * agree. A league is reached only by its join code; the game refers to a
 * league it belongs to by the league's id, which grants nothing by itself.
 */
import { parseLeaderboard, ordinal, type Leaderboard } from './leaderboard';
import { INNOCENT, RUDE_ANYWHERE, RUDE_WORDS } from './username';

/** Leagues a player may belong to, those they founded included (league_max_per_player()). */
export const MAX_LEAGUES_PER_PLAYER = 5;
/** Members a league may have, its owner included (league_max_members()). */
export const MAX_LEAGUE_MEMBERS = 50;
/** Daily games a member needs for a league's Best average (league_min_average_games()). */
export const LEAGUE_MIN_AVERAGE_GAMES = 5;

export const LEAGUE_NAME_MIN = 3;
export const LEAGUE_NAME_MAX = 30;
export const JOIN_CODE_LENGTH = 6;

// ---------------------------------------------------------------- names ---

export type LeagueNameProblem = 'length' | 'characters' | 'letter' | 'unsuitable';

/** The name as it is kept: runs of spaces become one, none at either end. Mirrors league_name_normalise(). */
export const normaliseLeagueName = (name: string) => name.replace(/[ \t\r\n]+/g, ' ').trim();

const LEET_FROM = '01345789';
const LEET_TO = 'oieastbg';
const deLeet = (s: string) => s.replace(/[0-9]/g, (d) => (LEET_FROM.includes(d) ? LEET_TO[LEET_FROM.indexOf(d)] : d));

/** Words, with runs of single letters joined ("f u c k" is one word). */
function words(parts: string[]): string[] {
  const out: string[] = [];
  let run = '';
  for (const w of parts) {
    if (w.length === 1) {
      run += w;
      continue;
    }
    if (run) out.push(run);
    run = '';
    if (w) out.push(w);
  }
  if (run) out.push(run);
  return out;
}

/**
 * The problem with a normalised league name, or null if it will do. Mirrors
 * league_name_problem() in SQL: 3–30 letters, numbers, spaces and simple
 * punctuation, with at least one letter, and none of the username
 * blocklist's words. Each word is checked on its own, so two innocent words
 * never make a rude one between them ("Swan Kings").
 */
export function leagueNameProblem(name: string): LeagueNameProblem | null {
  if (name.length < LEAGUE_NAME_MIN || name.length > LEAGUE_NAME_MAX) return 'length';
  if (!/^[A-Za-z0-9 '’&.,!?()-]+$/.test(name)) return 'characters';
  if (!/[A-Za-z]/.test(name)) return 'letter';
  const lowered = name.toLowerCase();
  const tokens = [...words(lowered.split(/[^a-z]+/)), ...words(deLeet(lowered).split(/[^a-z0-9]+/))];
  for (let t of tokens) {
    if (RUDE_WORDS.includes(t)) return 'unsuitable';
    for (const w of INNOCENT) t = t.split(w).join('');
    if (RUDE_ANYWHERE.some((w) => t.includes(w))) return 'unsuitable';
  }
  return null;
}

// ---------------------------------------------------------------- codes ---

/** Crockford's base32, as in recovery codes: no I, L, O or U. */
const CODE = /^[0-9A-HJKMNP-TV-Z]{6}$/;

/** A typed or pasted code as stored: upper case, no spaces or dashes, O read as 0 and I or L as 1. Mirrors league_code_normalise(). */
export const normaliseJoinCode = (code: string) =>
  code
    .replace(/[\s–—-]+/g, '')
    .toUpperCase()
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');

export const isJoinCode = (code: string) => CODE.test(code);

/** The share link for a code: this page, opened with ?join=CODE. */
export function joinLink(code: string, page: string): string {
  const url = new URL(page);
  url.search = '';
  url.hash = '';
  url.searchParams.set('join', code);
  return url.href;
}

/** The code a link was opened with (normalised; maybe not a valid one), or null without ?join=. */
export function joinCodeFromSearch(search: string): string | null {
  const raw = new URLSearchParams(search).get('join');
  if (raw == null) return null;
  return normaliseJoinCode(raw).slice(0, 32);
}

// ---------------------------------------------------------- the replies ---

/** A league as its members see it. */
export interface LeagueSummary {
  id: string;
  name: string;
  /** The join code: members can invite others with it. */
  code: string;
  /** The player asking owns it. */
  owner: boolean;
  /** The owner's username. */
  ownerName: string;
  members: number;
}

export interface MyLeagues {
  leagues: LeagueSummary[];
  /** Leagues a player may belong to. */
  max: number;
  /** Members a league may have. */
  maxMembers: number;
}

/** What a join link leads to, before joining. */
export interface LeaguePreview {
  name: string;
  members: number;
  full: boolean;
}

export interface LeagueMember {
  username: string;
  owner: boolean;
  you: boolean;
}

export interface LeagueMembers {
  league: LeagueSummary;
  members: LeagueMember[];
}

/** A league's board: one of the four, among its members. */
export interface LeagueBoard extends Leaderboard {
  league: LeagueSummary;
}

/** Where the player stands today in one of their leagues. */
export interface Standing {
  id: string;
  name: string;
  /** Null without a result today. */
  rank: number | null;
  tied: boolean;
  /** Members with a result today. */
  players: number;
  members: number;
}

/** Why the server said no. */
export type LeagueProblem =
  | LeagueNameProblem
  /** The player has no username. */
  | 'no-name'
  /** No league has that code. */
  | 'not-found'
  /** The league has MAX_LEAGUE_MEMBERS members. */
  | 'full'
  /** The player is in MAX_LEAGUES_PER_PLAYER leagues. */
  | 'limit'
  /** Not a member (any more), or no such member. */
  | 'not-member'
  /** The owner can't leave (or remove themselves); they delete the league instead. */
  | 'owner'
  /** Only the owner may do that (or the league is gone). */
  | 'not-owner'
  /** The server couldn't be reached, or answered nonsense. */
  | 'unavailable';

export type LeagueAction = { ok: true; league: LeagueSummary | null; already: boolean } | { ok: false; reason: LeagueProblem };

const PROBLEMS: readonly string[] = ['length', 'characters', 'letter', 'unsuitable', 'no-name', 'not-found', 'full', 'limit', 'not-member', 'owner', 'not-owner'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const isName = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_]{1,20}$/.test(v);
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;
const isLeagueName = (v: unknown): v is string => typeof v === 'string' && v.length >= 1 && v.length <= 60;
const obj = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

export function parseLeagueSummary(raw: unknown): LeagueSummary | null {
  const r = obj(raw);
  if (!r || typeof r.id !== 'string' || !UUID.test(r.id) || !isLeagueName(r.name)) return null;
  if (typeof r.code !== 'string' || !CODE.test(r.code) || typeof r.owner !== 'boolean' || !isName(r.ownerName) || !isCount(r.members)) return null;
  return { id: r.id, name: r.name, code: r.code, owner: r.owner, ownerName: r.ownerName, members: r.members };
}

export function parseMyLeagues(raw: unknown): MyLeagues | null {
  const r = obj(raw);
  if (!r || !Array.isArray(r.leagues) || !isCount(r.max) || !isCount(r.maxMembers)) return null;
  const leagues = r.leagues.map(parseLeagueSummary);
  if (leagues.some((l) => l == null)) return null;
  return { leagues: leagues as LeagueSummary[], max: r.max, maxMembers: r.maxMembers };
}

/** null for a code no league has; undefined for a reply that makes no sense. */
export function parseLeaguePreview(raw: unknown): LeaguePreview | null | undefined {
  if (raw === null) return null;
  const r = obj(raw);
  if (!r || !isLeagueName(r.name) || !isCount(r.members) || typeof r.full !== 'boolean') return undefined;
  return { name: r.name, members: r.members, full: r.full };
}

export function parseLeagueAction(raw: unknown): LeagueAction {
  const r = obj(raw);
  if (r?.ok === true) {
    const league = r.league === undefined ? null : parseLeagueSummary(r.league);
    if (r.league !== undefined && !league) return { ok: false, reason: 'unavailable' };
    return { ok: true, league, already: r.already === true };
  }
  if (r?.ok === false && typeof r.reason === 'string' && PROBLEMS.includes(r.reason)) return { ok: false, reason: r.reason as LeagueProblem };
  return { ok: false, reason: 'unavailable' };
}

/** null when the player isn't a member (any more); undefined for nonsense. */
export function parseLeagueMembers(raw: unknown): LeagueMembers | null | undefined {
  if (raw === null) return null;
  const r = obj(raw);
  const league = parseLeagueSummary(r?.league);
  if (!r || !league || !Array.isArray(r.members)) return undefined;
  const members: LeagueMember[] = [];
  for (const m of r.members) {
    const x = obj(m);
    if (!x || !isName(x.username) || typeof x.owner !== 'boolean' || typeof x.you !== 'boolean') return undefined;
    members.push({ username: x.username, owner: x.owner, you: x.you });
  }
  return { league, members };
}

/** null when the player isn't a member (any more); undefined for nonsense. */
export function parseLeagueBoard(raw: unknown): LeagueBoard | null | undefined {
  if (raw === null) return null;
  const lb = parseLeaderboard(raw);
  const league = parseLeagueSummary(obj(raw)?.league);
  if (!lb || !league) return undefined;
  return { ...lb, league };
}

export function parseStandings(raw: unknown): Standing[] | null {
  if (!Array.isArray(raw)) return null;
  const out: Standing[] = [];
  for (const v of raw) {
    const r = obj(v);
    if (!r || typeof r.id !== 'string' || !UUID.test(r.id) || !isLeagueName(r.name)) return null;
    if (!(r.rank === null || (isCount(r.rank) && r.rank >= 1)) || typeof r.tied !== 'boolean' || !isCount(r.players) || !isCount(r.members)) return null;
    out.push({ id: r.id, name: r.name, rank: r.rank, tied: r.tied, players: r.players, members: r.members });
  }
  return out;
}

// ------------------------------------------------------------- wording ---

/** "Office League: 2nd of 9 today", or null without a result today. */
export function standingText(s: Standing): string | null {
  if (s.rank == null || s.players < 1) return null;
  return `${s.name}: ${s.tied ? 'joint ' : ''}${ordinal(s.rank)} of ${s.players} today`;
}

/** The end screen's lines: one per league the player has a result in today. */
export const standingLines = (standings: Standing[]) =>
  standings.flatMap((s) => {
    const text = standingText(s);
    return text ? [{ id: s.id, text }] : [];
  });

export function leagueProblemMessage(problem: LeagueProblem): string {
  switch (problem) {
    case 'length':
      return `League names are ${LEAGUE_NAME_MIN} to ${LEAGUE_NAME_MAX} characters long.`;
    case 'characters':
      return 'Use letters, numbers, spaces and simple punctuation only.';
    case 'letter':
      return 'League names need at least one letter.';
    case 'unsuitable':
      return 'That name isn’t suitable. Please choose another.';
    case 'no-name':
      return 'Leagues are for names on the roll. Claim a username first.';
    case 'not-found':
      return 'No league has that code. Check it, or ask for a new link.';
    case 'full':
      return `That league is full: it has ${MAX_LEAGUE_MEMBERS} members already.`;
    case 'limit':
      return `You’re in ${MAX_LEAGUES_PER_PLAYER} leagues already, the most anyone can be in. Leave one to join another.`;
    case 'not-member':
      return 'You’re no longer in that league.';
    case 'owner':
      return 'You founded this league, so you can’t leave it. You can delete it instead.';
    case 'not-owner':
      return 'Only the league’s founder can do that.';
    case 'unavailable':
      return 'The roll can’t be reached just now. Please try again later.';
  }
}

/** "1 member", "9 members". */
export const memberCount = (n: number) => `${n} ${n === 1 ? 'member' : 'members'}`;
