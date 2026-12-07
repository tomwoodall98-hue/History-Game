/**
 * Runs supabase/almanac.sql in PGlite (Postgres compiled to WebAssembly)
 * after the files it builds on, and checks my_results() as the public
 * (anon) role sees it: only the asking player's own rows, with each day's
 * percentile, and never a player id. Then checks the reply merges with this
 * device's games without counting any day twice.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { parseResults } from '../src/game/statsApi.ts';
import { mergeGames, summarise } from '../src/game/almanac.ts';
import type { PlayedGame } from '../src/game/types.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sql = (file: string) => readFileSync(resolve(ROOT, 'supabase', file), 'utf8');

let db: PGlite;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ME = id(1);

const roundsFor = (total: number) => {
  const r = Array(7).fill(Math.floor(total / 7));
  r[0] += total - r.reduce((a, b) => a + b, 0);
  return r as number[];
};

async function result(player: string, day: string, total: number): Promise<void> {
  await db.query(`insert into public.daily_results (player_id, puzzle_date, total, rounds) values ($1, $2, $3, $4)`, [
    player,
    day,
    total,
    `{${roundsFor(total).join(',')}}`,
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

const myResults = async (player: string | null) => (await asAnon<{ r: unknown }>('select public.my_results($1) as r', [player]))[0].r;

before(async () => {
  db = new PGlite();
  await db.exec(`create role anon nologin; create role authenticated nologin;`);
  await db.exec(sql('daily-stats.sql'));
  // Either order, and twice: it must be safe to re-run, with or without the leaderboards.
  await db.exec(sql('almanac.sql'));
  await db.exec(sql('profiles-leaderboards.sql'));
  await db.exec(sql('almanac.sql'));

  // Three days. Me: 4,000, 6,000 and 1,000. Others around me.
  await result(ME, '2026-11-10', 4000);
  await result(id(2), '2026-11-10', 3000);
  await result(id(3), '2026-11-10', 5000);
  await result(id(4), '2026-11-10', 2000);
  await result(ME, '2026-11-11', 6000);
  await result(id(2), '2026-11-11', 6000);
  await result(ME, '2026-11-12', 1000);
  await result(id(2), '2026-11-13', 7000); // a day I didn't play
});

after(async () => {
  await db.close();
});

test('only the asking player’s rows, oldest first, with each day’s percentile', async () => {
  const raw = await myResults(ME);
  const parsed = parseResults(raw);
  assert.ok(parsed, `parses: ${JSON.stringify(raw).slice(0, 200)}`);
  assert.deepEqual(
    parsed.map((r) => [r.date, r.total, r.players, r.percentile]),
    [
      ['2026-11-10', 4000, 4, 50], // beat 3,000 and 2,000 of four
      ['2026-11-11', 6000, 2, 0], // a tie beats nobody
      ['2026-11-12', 1000, 1, 0], // alone
    ],
  );
  assert.deepEqual(parsed[0].rounds, roundsFor(4000));
});

test('no player id ever comes back, and an unknown id gets nothing', async () => {
  const raw = JSON.stringify(await myResults(ME));
  for (let n = 1; n <= 4; n++) assert.ok(!raw.includes(id(n)), `no id ${n} in the reply`);
  assert.deepEqual(await myResults(id(99)), []);
  assert.deepEqual(await myResults(null), []);
});

test('the table stays unreadable to the public role', async () => {
  await assert.rejects(asAnon('select * from public.daily_results'), /permission denied/);
});

test('the server’s days merge with this device’s without double-counting', async () => {
  const server = parseResults(await myResults(ME))!;
  // This device has the first day (with guesses) and an archive game of the third.
  const local: PlayedGame[] = [
    { dateKey: '2026-11-10', puzzle: 5, via: 'daily', scores: roundsFor(4000), rounds: null },
    { dateKey: '2026-11-12', puzzle: 7, via: 'archive', scores: roundsFor(5000), rounds: null },
    { dateKey: '2026-11-14', puzzle: 9, via: 'archive', scores: roundsFor(3500), rounds: null },
  ];
  const games = mergeGames(local, server, () => null);
  assert.deepEqual(
    games.map((g) => [g.dateKey, g.via, g.total, g.source]),
    [
      ['2026-11-10', 'daily', 4000, 'both'],
      ['2026-11-11', 'daily', 6000, 'server'],
      ['2026-11-12', 'daily', 1000, 'server'],
      ['2026-11-14', 'archive', 3500, 'device'],
    ],
  );
  const s = summarise(games, new Map(), '2026-11-14');
  assert.equal(s.played, 4);
  assert.equal(s.longestStreak, 3);
  assert.deepEqual(s.percentile, { average: 25, days: 2 }, 'the day played alone has no one to compare with');
});
