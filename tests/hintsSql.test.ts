/**
 * The hints migration (supabase/migrations/2026-12-hints.sql), run in PGlite
 * on a copy of the database as it is live today (tests/fixtures: the
 * daily-stats.sql and almanac.sql from before hints, with results already
 * in). Checks it is backwards-compatible, so it can be run before the code
 * that sends hints is deployed: old rows and the live site's inserts (no
 * hints) keep working, the existing checks still hold and still bite, and
 * the new column takes only valid hints. Then that re-running the setup
 * scripts afterwards (or setting up from scratch) ends up the same.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { parseResults } from '../src/game/statsApi.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8');
const MIGRATION = read('supabase/migrations/2026-12-hints.sql');

let db: PGlite;
let today: string;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ROUNDS = '{1000,750,500,900,600,300,0}'; // 4,050

async function freshDb(): Promise<PGlite> {
  const d = new PGlite();
  await d.exec(`create role anon nologin; create role authenticated nologin;`);
  return d;
}

/** As the public (anon) role, the way the browser inserts. */
async function anonInsert(player: string, hints: string | null | undefined, total = 4050, rounds = ROUNDS): Promise<void> {
  const cols = hints === undefined ? '(player_id, puzzle_date, total, rounds)' : '(player_id, puzzle_date, total, rounds, hints)';
  const vals = hints === undefined ? '($1, $2, $3, $4)' : '($1, $2, $3, $4, $5)';
  const params: unknown[] = [player, today, total, rounds];
  if (hints !== undefined) params.push(hints);
  await db.exec('set role anon');
  try {
    await db.query(`insert into public.daily_results ${cols} values ${vals}`, params);
  } finally {
    await db.exec('reset role');
  }
}

const myResults = async (player: string) => {
  await db.exec('set role anon');
  try {
    return (await db.query<{ r: unknown }>('select public.my_results($1) as r', [player])).rows[0].r;
  } finally {
    await db.exec('reset role');
  }
};

const constraints = async () =>
  (
    await db.query<{ conname: string }>(
      `select conname from pg_constraint where conrelid = 'public.daily_results'::regclass and contype = 'c' order by conname`,
    )
  ).rows.map((r) => r.conname);

before(async () => {
  db = await freshDb();
  // The live database: the scripts as they were before hints, with results in.
  await db.exec(read('tests/fixtures/live-2026-12-daily-stats.sql'));
  await db.exec(read('tests/fixtures/live-2026-12-almanac.sql'));
  today = (await db.query<{ d: string }>(`select to_char((now() at time zone 'Europe/London')::date, 'YYYY-MM-DD') as d`)).rows[0].d;
  await db.query(`insert into public.daily_results (player_id, puzzle_date, total, rounds) values ($1, '2026-11-10', 4050, $2)`, [id(1), ROUNDS]);
  await anonInsert(id(2), undefined);
});

after(async () => {
  await db.close();
});

test('the migration runs on the live database, twice, keeping every existing check and row', async () => {
  const checksBefore = await constraints();
  const rowsBefore = (await db.query(`select player_id, puzzle_date, total, rounds from public.daily_results order by id`)).rows;
  await db.exec(MIGRATION);
  await db.exec(MIGRATION); // safe to re-run
  assert.deepEqual(await constraints(), [...checksBefore, 'daily_results_hints_valid'].sort(), 'the old checks all kept; one new one');
  assert.deepEqual((await db.query(`select player_id, puzzle_date, total, rounds from public.daily_results order by id`)).rows, rowsBefore);
  const hints = (await db.query<{ hints: number[] | null }>(`select hints from public.daily_results`)).rows;
  assert.ok(hints.every((r) => r.hints === null), 'existing rows have no hints');
  // The existing checks were re-validated on every row when the new one was added; prove they still bite.
  await assert.rejects(anonInsert(id(3), undefined, 4000), /daily_results_rounds_sum/);
  await assert.rejects(anonInsert(id(3), undefined, 4050, '{1000,750,500,900,600,300}'), /daily_results_seven_rounds/);
});

test('the live site’s inserts (no hints) keep working after the migration', async () => {
  await anonInsert(id(10), undefined);
  await anonInsert(id(11), null);
  const rows = (await db.query<{ hints: number[] | null }>(`select hints from public.daily_results where player_id in ($1, $2)`, [id(10), id(11)])).rows;
  assert.deepEqual(rows.map((r) => r.hints), [null, null]);
});

test('the new column takes valid hints and refuses anything else', async () => {
  await anonInsert(id(20), '{0,2,1,0,0,0,0}');
  await anonInsert(id(21), '{0,0,0,0,0,0,0}');
  await anonInsert(id(22), '{1,1,1,0,0,0,0}');
  for (const [n, bad] of [
    [30, '{2,2,0,0,0,0,0}'], // more than the three a game has
    [31, '{3,0,0,0,0,0,0}'], // more than two in a round
    [32, '{-1,0,0,0,0,0,0}'],
    [33, '{0,0,0,0,0,0}'], // six rounds
    [34, '{0,0,0,0,0,0,0,0}'],
    [35, '{0,null,0,0,0,0,0}'],
    [36, '{{0,0,0,0,0,0,0}}'],
  ] as const) {
    await assert.rejects(anonInsert(id(n), bad), /daily_results_hints_valid/, bad);
  }
  // Still one result per player per day.
  await assert.rejects(anonInsert(id(20), '{0,0,0,0,0,0,0}'), /daily_results_one_per_player/);
});

test('my_results() returns each result’s hints (null for older rows), and the game reads both', async () => {
  const withHints = parseResults(await myResults(id(20)));
  assert.deepEqual(withHints?.map((r) => r.hints), [[0, 2, 1, 0, 0, 0, 0]]);
  const old = (await myResults(id(1))) as Record<string, unknown>[];
  assert.equal(old[0].hints, null);
  assert.deepEqual(parseResults(old)?.map((r) => r.hints), [[0, 0, 0, 0, 0, 0, 0]]);
  // The live site's parser ignores keys it doesn't know: the extra one is harmless.
  assert.deepEqual(Object.keys(old[0]).sort(), ['date', 'hints', 'percentile', 'players', 'rounds', 'total']);
});

test('re-running the setup scripts afterwards keeps the hints column, its check and the insert grant', async () => {
  await db.exec(read('supabase/daily-stats.sql'));
  await db.exec(read('supabase/almanac.sql'));
  assert.ok((await constraints()).includes('daily_results_hints_valid'));
  await anonInsert(id(40), '{0,0,2,0,0,0,0}');
  await anonInsert(id(41), undefined);
  assert.deepEqual(parseResults(await myResults(id(40)))?.[0].hints, [0, 0, 2, 0, 0, 0, 0]);
});

test('a fresh setup from the scripts has hints straight away, and the migration on top changes nothing', async () => {
  const saved = db;
  db = await freshDb();
  try {
    await db.exec(read('supabase/daily-stats.sql'));
    await db.exec(read('supabase/almanac.sql'));
    await db.exec(read('supabase/profiles-leaderboards.sql'));
    await db.exec(MIGRATION);
    await anonInsert(id(50), '{1,0,0,0,0,0,2}');
    await assert.rejects(anonInsert(id(51), '{2,2,0,0,0,0,0}'), /daily_results_hints_valid/);
    assert.deepEqual(parseResults(await myResults(id(50)))?.[0].hints, [1, 0, 0, 0, 0, 0, 2]);
  } finally {
    await db.close();
    db = saved;
  }
});
