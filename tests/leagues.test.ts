/**
 * The league rules and replies on the game's side: join codes and links,
 * the server's replies checked before use, the end-screen standings, and
 * the client sending the right calls (and never throwing).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isJoinCode,
  joinCodeFromSearch,
  joinLink,
  leagueNameProblem,
  leagueProblemMessage,
  normaliseJoinCode,
  normaliseLeagueName,
  parseLeagueAction,
  parseLeagueBoard,
  parseLeagueMembers,
  parseLeaguePreview,
  parseMyLeagues,
  parseStandings,
  standingLines,
  standingText,
  MAX_LEAGUES_PER_PLAYER,
  MAX_LEAGUE_MEMBERS,
  type Standing,
} from '../src/game/leagues.ts';
import { createLeagueService, GONE, NOT_FOUND } from '../src/game/leagueApi.ts';

const ID = '3f2b8c4e-1a2b-4c3d-8e9f-0a1b2c3d4e5f';
const summary = (extra: Record<string, unknown> = {}) => ({ id: ID, name: 'Office League', code: 'AB12CD', owner: false, ownerName: 'Ada', members: 9, ...extra });

test('join codes: forgiving to type, strict to accept', () => {
  assert.equal(normaliseJoinCode('ab-12 cd'), 'AB12CD');
  assert.equal(normaliseJoinCode('o0iIlL'), '001111');
  assert.ok(isJoinCode('AB12CD'));
  for (const bad of ['AB12C', 'AB12CDE', 'AB12CU', 'AB12CI', 'ab12cd', '']) assert.ok(!isJoinCode(bad), bad);
  assert.equal(joinCodeFromSearch('?join=ab-12cd'), 'AB12CD');
  assert.equal(joinCodeFromSearch('?day=2026-11-01&join=xyz'), 'XYZ', 'kept even if malformed: the invitation says so');
  assert.equal(joinCodeFromSearch('?day=2026-11-01'), null);
  assert.equal(joinCodeFromSearch(`?join=${'A'.repeat(100)}`)?.length, 32, 'bounded');
});

test('the invite link opens this page with ?join=CODE and nothing else', () => {
  assert.equal(joinLink('AB12CD', 'https://maps.example/chronomap/?day=2026-11-01&mode=review#x'), 'https://maps.example/chronomap/?join=AB12CD');
  assert.equal(joinLink('AB12CD', 'https://maps.example/'), 'https://maps.example/?join=AB12CD');
});

test('league names are normalised, then checked', () => {
  assert.equal(normaliseLeagueName('  The   Office\tLeague  '), 'The Office League');
  assert.equal(leagueNameProblem('The Office League'), null);
  assert.equal(leagueNameProblem('Ox'), 'length');
  assert.equal(leagueNameProblem('A'.repeat(31)), 'length');
  assert.equal(leagueNameProblem('Bad <b>tags</b>'), 'characters');
  assert.equal(leagueNameProblem('2024 & 2025'), 'letter');
  assert.equal(leagueNameProblem('W A N K E R S'), 'unsuitable');
  assert.equal(leagueNameProblem('Swan Kings'), null);
});

test('replies are checked: anything malformed is “unavailable”', () => {
  assert.deepEqual(parseMyLeagues({ leagues: [summary()], max: 5, maxMembers: 50 }), { leagues: [summary()], max: 5, maxMembers: 50 });
  assert.equal(parseMyLeagues({ leagues: [summary({ code: 'lower1' })], max: 5, maxMembers: 50 }), null);
  assert.equal(parseMyLeagues({ leagues: [summary({ id: 'not-a-uuid' })], max: 5, maxMembers: 50 }), null);
  assert.equal(parseMyLeagues({ leagues: [summary({ ownerName: 'bad name' })], max: 5, maxMembers: 50 }), null);
  assert.equal(parseMyLeagues(null), null);

  assert.deepEqual(parseLeagueAction({ ok: true, league: summary(), already: true }), { ok: true, league: summary(), already: true });
  assert.deepEqual(parseLeagueAction({ ok: true }), { ok: true, league: null, already: false });
  assert.deepEqual(parseLeagueAction({ ok: true, league: { id: 'x' } }), { ok: false, reason: 'unavailable' });
  assert.deepEqual(parseLeagueAction({ ok: false, reason: 'full' }), { ok: false, reason: 'full' });
  assert.deepEqual(parseLeagueAction({ ok: false, reason: 'whatever' }), { ok: false, reason: 'unavailable' });
  assert.deepEqual(parseLeagueAction('nonsense'), { ok: false, reason: 'unavailable' });

  assert.deepEqual(parseLeaguePreview({ name: 'Pub Quiz', members: 3, full: false }), { name: 'Pub Quiz', members: 3, full: false });
  assert.equal(parseLeaguePreview(null), null, 'no such league');
  assert.equal(parseLeaguePreview({ name: 'Pub Quiz' }), undefined, 'nonsense');

  assert.equal(parseLeagueMembers(null), null);
  assert.deepEqual(parseLeagueMembers({ league: summary(), members: [{ username: 'Ada', owner: true, you: false }] })?.members, [
    { username: 'Ada', owner: true, you: false },
  ]);
  assert.equal(parseLeagueMembers({ league: summary(), members: [{ username: 'Ada' }] }), undefined);

  const board = { board: 'today', date: '2026-11-25', minGames: 5, league: summary(), rows: [{ rank: 1, username: 'Ada', value: 5000, games: null, date: null }], you: null };
  assert.equal(parseLeagueBoard(board)?.league.name, 'Office League');
  assert.equal(parseLeagueBoard({ ...board, league: null }), undefined);
  assert.equal(parseLeagueBoard(null), null, 'not a member');

  assert.deepEqual(parseStandings([{ id: ID, name: 'Office League', rank: 2, tied: false, players: 9, members: 12 }]), [
    { id: ID, name: 'Office League', rank: 2, tied: false, players: 9, members: 12 },
  ]);
  assert.equal(parseStandings([{ id: ID, name: 'Office League', rank: 0, tied: false, players: 9, members: 12 }]), null);
  assert.equal(parseStandings({}), null);
});

test('the end-screen line: “Office League: 2nd of 9 today”', () => {
  const s = (rank: number | null, players: number, tied = false): Standing => ({ id: ID, name: 'Office League', rank, tied, players, members: 12 });
  assert.equal(standingText(s(2, 9)), 'Office League: 2nd of 9 today');
  assert.equal(standingText(s(1, 1)), 'Office League: 1st of 1 today');
  assert.equal(standingText(s(3, 9, true)), 'Office League: joint 3rd of 9 today');
  assert.equal(standingText(s(null, 9)), null, 'no result today: no line');
  assert.deepEqual(
    standingLines([s(2, 9), { ...s(null, 4), id: 'x', name: 'Home' }]).map((l) => l.text),
    ['Office League: 2nd of 9 today'],
  );
});

test('every problem has words for the player', () => {
  for (const p of ['length', 'characters', 'letter', 'unsuitable', 'no-name', 'not-found', 'full', 'limit', 'not-member', 'owner', 'not-owner', 'unavailable'] as const) {
    assert.ok(leagueProblemMessage(p).length > 10, p);
  }
  assert.match(leagueProblemMessage('limit'), new RegExp(String(MAX_LEAGUES_PER_PLAYER)));
  assert.match(leagueProblemMessage('full'), new RegExp(String(MAX_LEAGUE_MEMBERS)));
});

test('the client: the right calls, the replies checked, and never a throw', async () => {
  const sent: { url: string; body: unknown }[] = [];
  let reply: unknown = null;
  let status = 200;
  const fetchImpl = (async (url: string, init: RequestInit) => {
    sent.push({ url, body: JSON.parse(String(init.body)) });
    return new Response(JSON.stringify(reply), { status });
  }) as unknown as typeof fetch;
  const svc = createLeagueService({ url: 'https://x.supabase.co', key: 'sb_publishable_k' }, fetchImpl, 1000);

  reply = { ok: true, league: summary({ owner: true }), already: false };
  assert.deepEqual(await svc.join('me', 'AB12CD'), { ok: true, league: summary({ owner: true }), already: false });
  assert.deepEqual(sent.at(-1), { url: 'https://x.supabase.co/rest/v1/rpc/join_league', body: { p_player_id: 'me', p_code: 'AB12CD' } });

  reply = null;
  assert.equal(await svc.preview('ZZZZZZ'), NOT_FOUND);
  assert.equal(await svc.board(ID, 'today', 'me'), GONE);
  assert.equal(await svc.members('me', ID), GONE);
  assert.deepEqual(sent.at(-2), { url: 'https://x.supabase.co/rest/v1/rpc/league_leaderboard', body: { p_league_id: ID, p_board: 'today', p_player_id: 'me' } });

  // A board for another board or league than asked is not used.
  reply = { board: 'total', date: '2026-11-25', minGames: 5, league: summary(), rows: [], you: null };
  assert.equal(await svc.board(ID, 'today', 'me'), null);
  assert.equal((await svc.board(ID, 'total', 'me')) && 'ok', 'ok');

  status = 500;
  assert.deepEqual(await svc.create('me', 'Office'), { ok: false, reason: 'unavailable' });
  assert.equal(await svc.mine('me'), null);
  assert.equal(await svc.standings('me'), null);

  const broken = createLeagueService({ url: 'https://x.supabase.co', key: 'k' }, (async () => {
    throw new Error('offline');
  }) as unknown as typeof fetch);
  assert.deepEqual(await broken.leave('me', ID), { ok: false, reason: 'unavailable' });
  assert.equal(await broken.preview('AB12CD'), null);
});
