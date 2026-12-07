/**
 * Runs supabase/leagues.sql in PGlite (Postgres compiled to WebAssembly)
 * after the scripts it builds on, and checks the league functions as the
 * public (anon) role sees them: founding, joining and leaving, the limits,
 * the owner's powers, the league boards, the end-screen standings, the name
 * rules against the game's copy, and that no player id ever comes back.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { addDays } from '../src/game/daily.ts';
import { displayBoard, type Board } from '../src/game/leaderboard.ts';
import { INNOCENT, RUDE_ANYWHERE, RUDE_WORDS } from '../src/game/username.ts';
import {
  LEAGUE_MIN_AVERAGE_GAMES,
  MAX_LEAGUE_MEMBERS,
  MAX_LEAGUES_PER_PLAYER,
  isJoinCode,
  leagueNameProblem,
  normaliseJoinCode,
  normaliseLeagueName,
  parseLeagueAction,
  parseLeagueBoard,
  parseLeagueMembers,
  parseLeaguePreview,
  parseMyLeagues,
  parseStandings,
  standingLines,
  type LeagueAction,
  type LeagueBoard,
  type LeagueSummary,
} from '../src/game/leagues.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sql = (file: string) => readFileSync(resolve(ROOT, 'supabase', file), 'utf8');

let db: PGlite;
let today: string;
const ids: string[] = [];
let n = 0;
/** A fresh player id. */
const player = () => {
  n++;
  const id = `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  ids.push(id);
  return id;
};
/** Every reply seen, to check none holds a player id. */
const replies: string[] = [];

const roundsFor = (total: number) => {
  const r = Array(7).fill(Math.floor(total / 7));
  r[0] += total - r.reduce((a, b) => a + b, 0);
  return `{${r.join(',')}}`;
};

async function result(id: string, day: string, total: number, at?: string): Promise<void> {
  await db.query(`insert into public.daily_results (player_id, puzzle_date, total, rounds, created_at) values ($1, $2, $3, $4, coalesce($5::timestamptz, now()))`, [
    id,
    day,
    total,
    roundsFor(total),
    at ?? null,
  ]);
}

async function asAnon<T>(query: string, params: unknown[] = []): Promise<T[]> {
  await db.exec('set role anon');
  try {
    return (await db.query<T>(query, params)).rows;
  } finally {
    await db.exec('reset role');
  }
}

/** Calls a function as anon and returns its JSON reply. */
async function rpc(fn: string, ...args: unknown[]): Promise<unknown> {
  const params = args.map((_, i) => `$${i + 1}`).join(', ');
  const [{ r }] = await asAnon<{ r: unknown }>(`select public.${fn}(${params}) as r`, args);
  replies.push(JSON.stringify(r));
  return r;
}

const claim = (id: string, name: string) => rpc('claim_username', id, name);
const act = async (fn: string, ...args: unknown[]): Promise<LeagueAction> => parseLeagueAction(await rpc(fn, ...args));
/** Founds a league and returns it, failing the test if it can't. */
async function found(owner: string, name: string): Promise<LeagueSummary> {
  const r = await act('create_league', owner, name);
  assert.ok(r.ok && r.league, `create_league(${name}): ${JSON.stringify(r)}`);
  return r.league;
}
const join = (id: string, code: string) => act('join_league', id, code);
const mine = async (id: string) => parseMyLeagues(await rpc('my_leagues', id))!;
async function board(league: string, b: Board, id: string): Promise<LeagueBoard | null> {
  const raw = await rpc('league_leaderboard', league, b, id);
  const lb = parseLeagueBoard(raw);
  assert.notEqual(lb, undefined, `league_leaderboard parses: ${JSON.stringify(raw).slice(0, 300)}`);
  return lb ?? null;
}
const rows = (lb: LeagueBoard | null) => lb!.rows.map((r) => `${r.rank} ${r.username} ${r.value}`);

/** A named player. */
async function named(name: string): Promise<string> {
  const id = player();
  assert.deepEqual(await claim(id, name), { ok: true, username: name });
  return id;
}

before(async () => {
  db = new PGlite();
  await db.exec(`create role anon nologin; create role authenticated nologin;`);
  await db.exec(sql('daily-stats.sql'));
  await db.exec(sql('profiles-leaderboards.sql'));
  await db.exec(sql('leagues.sql'));
  // Twice: it must be safe to re-run.
  await db.exec(sql('leagues.sql'));
  today = (await db.query<{ d: string }>(`select ((now() at time zone 'Europe/London')::date)::text as d`)).rows[0].d;
});

after(async () => {
  await db?.close();
});

test('the limits in the database are the game’s', async () => {
  const { rows } = await db.query<{ per: number; members: number; avg: number }>(
    'select public.league_max_per_player() as per, public.league_max_members() as members, public.league_min_average_games() as avg',
  );
  assert.deepEqual(rows[0], { per: MAX_LEAGUES_PER_PLAYER, members: MAX_LEAGUE_MEMBERS, avg: LEAGUE_MIN_AVERAGE_GAMES });
  assert.deepEqual([MAX_LEAGUES_PER_PLAYER, MAX_LEAGUE_MEMBERS, LEAGUE_MIN_AVERAGE_GAMES], [5, 50, 5]);
});

test('the database and the game agree on every league-name rule', async () => {
  const samples = [
    'Office League', 'ab', 'abc', 'x'.repeat(30), 'x'.repeat(31), 'The Cartographers’ Club', "Mum's Lot", 'Q&A (Fridays)!', 'Team-7, Floor 2.',
    'Zoë’s Lot', 'Emoji 🗺', 'tab\there', '1234', '!!!', 'A1', 'Fuck Off', 'F U C K Club', 'F.U.C.K', 'Sh1t Squad', 'Big Ass League', 'Ass69',
    'Classic Maps', 'Swan Kings', 'Wash It Up', 'Pass Hitchhikers', 'Scunthorpe United', 'Penistone Pals', 'Dickens Fans', 'Sussex Squad',
    'Middlesex 1066', 'Nazi Hunters', 'Nazir’s Team', 'Cockburn Club', 'Titanic Trivia', 'Arsenal Fans', 'Shiitake Society', 'wank3rs',
    'Grapefruit', 'Essex', 'S E X Club', 'Tit for Tat', 'Twatt Orkney', 'Hitler Youth', 'Pornography Lovers', 'Sextant Society',
  ];
  for (const raw of samples) {
    const { name } = (await db.query<{ name: string }>('select public.league_name_normalise($1) as name', [raw])).rows[0];
    assert.equal(name, normaliseLeagueName(raw), `normalising "${raw}"`);
    const { p } = (await db.query<{ p: string | null }>('select public.league_name_problem($1) as p', [name])).rows[0];
    assert.equal(p, leagueNameProblem(name), `"${name}": database says ${p}, game says ${leagueNameProblem(name)}`);
  }
  // A few by hand, so the two can't agree on something wrong.
  assert.equal(leagueNameProblem('Office League'), null);
  assert.equal(leagueNameProblem('The Cartographers’ Club'), null);
  assert.equal(leagueNameProblem('Swan Kings'), null, 'no rude word made across two words');
  assert.equal(leagueNameProblem('Scunthorpe United'), null);
  assert.equal(leagueNameProblem('Sussex Squad'), null);
  assert.equal(leagueNameProblem('F U C K Club'), 'unsuitable', 'spelt out');
  assert.equal(leagueNameProblem('Sh1t Squad'), 'unsuitable');
  assert.equal(leagueNameProblem('Big Ass League'), 'unsuitable');
  assert.equal(leagueNameProblem('ab'), 'length');
  assert.equal(leagueNameProblem('Emoji 🗺'), 'characters');
  assert.equal(leagueNameProblem('1234'), 'letter');
  assert.equal(normaliseLeagueName('  Office \n  League '), 'Office League');
});

test('the league blocklist is the username blocklist, in the SQL and in the game', () => {
  const lists = (text: string, fn: string) => {
    const body = text.slice(text.indexOf(`function public.${fn}(`));
    const list = (name: string) => {
      const m = body.match(new RegExp(`${name} text\\[\\] := array\\[([^\\]]*)\\]`));
      assert.ok(m, `${fn}: ${name}`);
      return [...m[1].matchAll(/'([^']*)'/g)].map((x) => x[1]);
    };
    return { anywhere: list('rude_anywhere'), words: list('rude_words'), innocent: list('innocent') };
  };
  const game = { anywhere: RUDE_ANYWHERE, words: RUDE_WORDS, innocent: INNOCENT };
  assert.deepEqual(lists(sql('leagues.sql'), 'league_name_problem'), game);
  assert.deepEqual(lists(sql('profiles-leaderboards.sql'), 'username_problem'), game);
});

test('join codes: six Crockford characters, read forgivingly', async () => {
  assert.equal(normaliseJoinCode(' ab-c 0o1 '), 'ABC001');
  assert.equal(normaliseJoinCode('il1Lo0'), '111100');
  for (const raw of [' ab-c 0o1 ', 'il1Lo0', 'x—y–z', 'abcdef']) {
    const { c } = (await db.query<{ c: string }>('select public.league_code_normalise($1) as c', [raw])).rows[0];
    assert.equal(c, normaliseJoinCode(raw), raw);
  }
  const codes = new Set<string>();
  for (let i = 0; i < 200; i++) {
    const { c } = (await db.query<{ c: string }>('select public.league_new_code() as c')).rows[0];
    assert.ok(isJoinCode(c), c);
    codes.add(c);
  }
  assert.ok(codes.size > 195, 'random');
});

test('founding a league needs a username and a good name; the founder owns it', async () => {
  const nameless = player();
  assert.deepEqual(await act('create_league', nameless, 'Office League'), { ok: false, reason: 'no-name' });
  const ada = await named('Ada');
  assert.deepEqual(await act('create_league', ada, 'Fuck Off'), { ok: false, reason: 'unsuitable' });
  assert.deepEqual(await act('create_league', ada, 'ab'), { ok: false, reason: 'length' });
  assert.deepEqual(await act('create_league', ada, 'Emoji 🗺'), { ok: false, reason: 'characters' });

  const office = await found(ada, '  Office   League ');
  assert.equal(office.name, 'Office League', 'kept normalised');
  assert.ok(isJoinCode(office.code));
  assert.deepEqual({ ...office, id: '', code: '' }, { id: '', name: 'Office League', code: '', owner: true, ownerName: 'Ada', members: 1 });
  const m = await mine(ada);
  assert.deepEqual(m.leagues, [office]);
  assert.equal(m.max, 5);
  assert.equal(m.maxMembers, 50);
  assert.deepEqual((await mine(nameless)).leagues, []);
});

test('joining: by code only, forgivingly typed, once', async () => {
  const ada = await named('Ada_2');
  const bede = await named('Bede');
  const nameless = player();
  const league = await found(ada, 'Pub Quiz');

  // Before joining: what the link leads to.
  assert.deepEqual(parseLeaguePreview(await rpc('league_by_code', league.code.toLowerCase())), { name: 'Pub Quiz', members: 1, full: false });
  assert.equal(parseLeaguePreview(await rpc('league_by_code', 'ZZZZZZ')), null);

  assert.deepEqual(await join(nameless, league.code), { ok: false, reason: 'no-name' }, 'a username first');
  assert.deepEqual(await join(bede, 'ZZZZZZ'), { ok: false, reason: 'not-found' });
  const spaced = `${league.code.slice(0, 3).toLowerCase()} - ${league.code.slice(3)}`.replace(/0/g, 'o').replace(/1/g, 'l');
  const joined = await join(bede, spaced);
  assert.ok(joined.ok && joined.league && !joined.already, JSON.stringify(joined));
  assert.equal(joined.league.owner, false);
  assert.equal(joined.league.ownerName, 'Ada_2');
  assert.equal(joined.league.members, 2);
  const again = await join(bede, league.code);
  assert.ok(again.ok && again.already, 'joining twice is harmless');
  assert.equal(again.ok && again.league?.members, 2);

  // The newcomer sees the league, never anyone else's other leagues.
  await found(ada, 'Ada’s Other League');
  assert.deepEqual((await mine(bede)).leagues.map((l) => l.name), ['Pub Quiz']);
  assert.deepEqual((await mine(ada)).leagues.map((l) => l.name), ['Ada’s Other League', 'Pub Quiz']);

  const members = parseLeagueMembers(await rpc('league_members_list', bede, league.id));
  assert.deepEqual(members?.members, [
    { username: 'Ada_2', owner: true, you: false },
    { username: 'Bede', owner: false, you: true },
  ]);
  assert.equal(parseLeagueMembers(await rpc('league_members_list', nameless, league.id)), null, 'not for outsiders');
});

test('limits: five leagues a player, fifty members a league', async () => {
  const busy = await named('Busy');
  const others: LeagueSummary[] = [];
  for (let i = 1; i <= MAX_LEAGUES_PER_PLAYER; i++) others.push(await found(await named(`Host_${i}`), `League ${i}`));
  for (const l of others.slice(0, 4)) assert.ok((await join(busy, l.code)).ok);
  // Four joined; founding a fifth is fine, a sixth of any kind isn't.
  const own = await found(busy, 'Busy’s Own');
  assert.deepEqual(await join(busy, others[4].code), { ok: false, reason: 'limit' });
  assert.deepEqual(await act('create_league', busy, 'One Too Many'), { ok: false, reason: 'limit' });
  // Leaving one makes room.
  assert.deepEqual(await act('leave_league', busy, others[0].id), { ok: true, league: null, already: false });
  assert.ok((await join(busy, others[4].code)).ok);
  assert.equal((await mine(busy)).leagues.length, 5);
  void own;

  const host = await named('Crowded');
  const crowd = await found(host, 'Crowd');
  for (let i = 2; i <= MAX_LEAGUE_MEMBERS; i++) assert.ok((await join(await named(`Fan_${i}`), crowd.code)).ok, `member ${i}`);
  assert.deepEqual(parseLeaguePreview(await rpc('league_by_code', crowd.code)), { name: 'Crowd', members: 50, full: true });
  assert.deepEqual(await join(await named('Fan_51'), crowd.code), { ok: false, reason: 'full' });
  // Someone already in it can "join" again: they're in.
  assert.ok((await join(host, crowd.code)).ok);
});

test('leaving: members can, the owner can’t (they delete instead)', async () => {
  const owner = await named('Boss_1');
  const member = await named('Member_1');
  const l = await found(owner, 'Leavers');
  await join(member, l.code);
  assert.deepEqual(await act('leave_league', owner, l.id), { ok: false, reason: 'owner' });
  assert.deepEqual(await act('leave_league', member, l.id), { ok: true, league: null, already: false });
  assert.deepEqual(await act('leave_league', member, l.id), { ok: false, reason: 'not-member' });
  assert.equal(await board(l.id, 'today', member), null, 'the board closes to them');
  assert.ok((await join(member, l.code)).ok, 'they can come back with the code');
});

test('the owner renames, changes the code, removes members and deletes; nobody else can', async () => {
  const owner = await named('Founder');
  const member = await named('Fellow');
  const other = await named('Other');
  const l = await found(owner, 'Ledger Club');
  await join(member, l.code);
  await join(other, l.code);

  // Members can't.
  assert.deepEqual(await act('rename_league', member, l.id, 'Mine Now'), { ok: false, reason: 'not-owner' });
  assert.deepEqual(await act('regenerate_league_code', member, l.id), { ok: false, reason: 'not-owner' });
  assert.deepEqual(await act('remove_league_member', member, l.id, 'Other'), { ok: false, reason: 'not-owner' });
  assert.deepEqual(await act('delete_league', member, l.id), { ok: false, reason: 'not-owner' });

  // Rename, with the same rules as founding.
  assert.deepEqual(await act('rename_league', owner, l.id, 'Sh1t Club'), { ok: false, reason: 'unsuitable' });
  const renamed = await act('rename_league', owner, l.id, ' The  Ledger Club ');
  assert.ok(renamed.ok && renamed.league?.name === 'The Ledger Club');

  // A new code: the old stops working, everyone stays.
  const fresh = await act('regenerate_league_code', owner, l.id);
  assert.ok(fresh.ok && fresh.league && fresh.league.code !== l.code && isJoinCode(fresh.league.code));
  const latecomer = await named('Latecomer');
  assert.deepEqual(await join(latecomer, l.code), { ok: false, reason: 'not-found' });
  assert.equal(fresh.ok && fresh.league?.members, 3);
  assert.ok((await join(latecomer, fresh.ok ? fresh.league!.code : '')).ok);

  // Remove, by name, ignoring case.
  assert.deepEqual(await act('remove_league_member', owner, l.id, 'Founder'), { ok: false, reason: 'owner' });
  assert.deepEqual(await act('remove_league_member', owner, l.id, 'Nobody_Here'), { ok: false, reason: 'not-member' });
  const removed = await act('remove_league_member', owner, l.id, 'other');
  assert.ok(removed.ok && removed.league?.members === 3);
  assert.deepEqual((await mine(other)).leagues, []);
  assert.equal(await board(l.id, 'total', other), null);

  // Delete: gone for everyone.
  assert.deepEqual(await act('delete_league', owner, l.id), { ok: true, league: null, already: false });
  assert.deepEqual((await mine(member)).leagues, []);
  assert.equal(await board(l.id, 'today', member), null);
  assert.deepEqual(await act('delete_league', owner, l.id), { ok: false, reason: 'not-owner' });
  const { rows } = await db.query<{ n: number }>('select count(*)::int as n from public.league_members where league_id = $1', [l.id]);
  assert.equal(rows[0].n, 0);
});

test('league boards: the four views among members only, with a lower minimum for Best average', async () => {
  const [ada, bede, cnut, dido, outsider] = [await named('L_Ada'), await named('L_Bede'), await named('L_Cnut'), await named('L_Dido'), await named('L_Out')];
  const nameless = player();
  const l = await found(ada, 'Family');
  for (const id of [bede, cnut, dido]) await join(id, l.code);
  const d = (k: number) => addDays(today, -k);

  // Ada: 6 games averaging 5,000; Bede: 5 games averaging 5,200; Cnut: 4 big games; Dido: none.
  for (let k = 1; k <= 6; k++) await result(ada, d(k), k === 2 ? 6500 : k === 3 ? 3500 : 5000);
  for (let k = 1; k <= 5; k++) await result(bede, d(k), 5200, k === 2 ? `${d(2)}T07:00:00Z` : undefined);
  for (let k = 1; k <= 4; k++) await result(cnut, d(k), 6500, `${d(k)}T08:00:00Z`);
  // An outsider and an unnamed player outscore everyone; neither is in the league.
  for (let k = 0; k <= 6; k++) {
    await result(outsider, d(k), 7000);
    await result(nameless, d(k), 7000);
  }
  // Today: Bede and Cnut tie, Ada below.
  await result(bede, today, 6000);
  await result(cnut, today, 6000);
  await result(ada, today, 4000);

  const t = await board(l.id, 'today', ada);
  assert.deepEqual(rows(t), ['1 L_Bede 6000', '1 L_Cnut 6000', '3 L_Ada 4000']);
  assert.equal(t!.league.name, 'Family');
  assert.deepEqual(t!.you, { rank: 3, username: 'L_Ada', value: 4000, games: 7, date: null });
  assert.deepEqual(displayBoard(t!).rows.map((r) => (r.kind === 'row' ? `${r.rankLabel}${r.you ? '*' : ''}` : '…')), ['=1st', '=1st', '3rd*']);
  const notToday = await board(l.id, 'today', dido);
  assert.deepEqual(notToday!.you, { rank: null, username: 'L_Dido', value: null, games: 0, date: null });
  assert.deepEqual(displayBoard(notToday!).status, { kind: 'no-games' });

  const total = await board(l.id, 'total', bede);
  assert.deepEqual(rows(total), ['1 L_Ada 34000', '2 L_Bede 32000', '2 L_Cnut 32000'], 'equal totals share a rank');
  assert.deepEqual(total!.rows.map((r) => r.games), [7, 6, 5]);

  // Best: Ada's 6,500 (day -2), Cnut's 6,500 first made on day -4: Cnut first.
  const best = await board(l.id, 'best', cnut);
  assert.deepEqual(
    best!.rows.map((r) => [r.rank, r.username, r.value, r.date]),
    [
      [1, 'L_Cnut', 6500, d(4)],
      [2, 'L_Ada', 6500, d(2)],
      [3, 'L_Bede', 6000, today],
    ],
  );

  // Best average: 5 games is enough in a league (10 on the main roll).
  const avg = await board(l.id, 'average', cnut);
  assert.equal(avg!.minGames, 5);
  assert.deepEqual(avg!.rows.map((r) => [r.rank, r.username, r.value, r.games]), [
    [1, 'L_Cnut', 6400, 5],
    [2, 'L_Bede', 5333, 6],
    [3, 'L_Ada', 4857, 7],
  ]);
  const main = (await asAnon<{ r: { rows: unknown[] } }>(`select public.leaderboard('average', $1) as r`, [cnut]))[0].r;
  assert.ok(!JSON.stringify(main.rows).includes('L_Cnut'), 'the main roll still needs 10');

  assert.equal(await board(l.id, 'today', outsider), null, 'outsiders get nothing');
  assert.equal(await board(l.id, 'today', nameless), null);
  await assert.rejects(asAnon(`select public.league_leaderboard($1, 'weekly', $2)`, [l.id, ada]), /Unknown leaderboard/);
});

test('the end screen’s standings: rank among members who played today', async () => {
  const [a, b, c, dd] = [await named('S_Ada'), await named('S_Bede'), await named('S_Cnut'), await named('S_Dido')];
  const office = await found(a, 'Office League');
  const home = await found(b, 'Home');
  for (const id of [b, c, dd]) await join(id, office.code);
  await join(a, home.code);
  await result(a, today, 5000);
  await result(b, today, 6000);
  await result(c, today, 5000);
  // Dido hasn't played today: not counted among the players.
  const s = parseStandings(await rpc('my_league_standings', a));
  assert.ok(s);
  assert.deepEqual(
    s.map(({ name, rank, tied, players, members }) => ({ name, rank, tied, players, members })),
    [
      { name: 'Home', rank: 2, tied: false, players: 2, members: 2 },
      { name: 'Office League', rank: 2, tied: true, players: 3, members: 4 },
    ],
  );
  assert.deepEqual(standingLines(s).map((x) => x.text), ['Home: 2nd of 2 today', 'Office League: joint 2nd of 3 today']);
  const unplayed = parseStandings(await rpc('my_league_standings', dd))!;
  assert.deepEqual(unplayed.map((x) => [x.name, x.rank, x.players]), [['Office League', null, 3]]);
  assert.deepEqual(standingLines(unplayed), []);
  assert.deepEqual(parseStandings(await rpc('my_league_standings', player())), []);
});

test('deleting a username takes it out of its leagues, and deletes the leagues it owned', async () => {
  const owner = await named('Doomed');
  const member = await named('Survivor');
  const theirs = await found(owner, 'Doomed League');
  const other = await found(member, 'Survivor League');
  await join(member, theirs.code);
  await join(owner, other.code);
  await db.query(`delete from public.profiles where lower(username) = lower('Doomed')`);
  assert.deepEqual((await mine(member)).leagues.map((l) => [l.name, l.members]), [['Survivor League', 1]]);
});

test('the public can call the functions but never read the tables, the helpers or a player id', async () => {
  for (const table of ['leagues', 'league_members']) {
    await assert.rejects(asAnon(`select * from public.${table}`), /permission denied/, table);
    await assert.rejects(asAnon(`delete from public.${table}`), /permission denied/, table);
  }
  await assert.rejects(asAnon(`insert into public.league_members (league_id, player_id) values (gen_random_uuid(), gen_random_uuid())`), /permission denied/);
  for (const helper of [
    `league_name_problem('x')`,
    `league_name_normalise('x')`,
    `league_code_normalise('x')`,
    `league_new_code()`,
    `league_summary(gen_random_uuid(), gen_random_uuid())`,
    `league_max_members()`,
  ]) {
    await assert.rejects(asAnon(`select public.${helper}`), /permission denied/, helper);
  }

  const everything = replies.join('\n');
  assert.ok(replies.length > 100);
  for (const id of ids) assert.ok(!everything.includes(id), `player id ${id} leaked`);
  assert.ok(!everything.includes('player_id') && !everything.includes('owner_id'));
});

test('every function the public calls is SECURITY DEFINER with a fixed, empty search_path', async () => {
  const fns = [
    'my_leagues', 'create_league', 'league_by_code', 'join_league', 'leave_league', 'league_members_list', 'rename_league',
    'regenerate_league_code', 'remove_league_member', 'delete_league', 'league_leaderboard', 'my_league_standings',
  ];
  const { rows } = await db.query<{ name: string; secdef: boolean; config: string[] | null; anon: boolean }>(
    `select p.proname as name, p.prosecdef as secdef, p.proconfig as config, has_function_privilege('anon', p.oid, 'execute') as anon
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and (p.proname like '%league%')`,
  );
  for (const fn of fns) {
    const r = rows.find((x) => x.name === fn);
    assert.ok(r, fn);
    assert.equal(r.secdef, true, fn);
    assert.deepEqual(r.config, ['search_path=""'], fn);
    assert.equal(r.anon, true, fn);
  }
  // Everything else is internal: fixed search_path too, and closed to the public.
  for (const r of rows.filter((x) => !fns.includes(x.name))) {
    assert.deepEqual(r.config, ['search_path=""'], r.name);
    assert.equal(r.anon, false, r.name);
  }
});
