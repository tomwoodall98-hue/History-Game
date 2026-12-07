/**
 * "Your Almanac": merging this device's games with the server's copy (one
 * game per day, never counted twice), and the breakdowns by difficulty, era
 * and region.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MIN_CALLOUT_ROUNDS,
  callouts,
  mergeGames,
  rollingTrend,
  selectGames,
  summarise,
  trendGeometry,
  type AlmanacGame,
  type Breakdown,
} from '../src/game/almanac.ts';
import { eraOf } from '../src/game/regions.ts';
import { parseResults, type ServerResult } from '../src/game/statsApi.ts';
import { LocalStore } from '../src/game/storage.ts';
import type { PlayedGame, Question, RoundResult, SavedGame, Tier } from '../src/game/types.ts';
import type { Region } from '../src/game/regions.ts';

// ------------------------------------------------------------- fixtures ---

/** A small bank: seven questions a day for three days, with known eras and regions. */
const PLAN: { year: number; region: Region }[] = [
  { year: 1989, region: 'europe' },
  { year: 1815, region: 'europe' },
  { year: 1520, region: 'south-america' },
  { year: 1200, region: 'asia' },
  { year: -44, region: 'europe' },
  { year: 1905, region: 'sea' },
  { year: 600, region: 'africa' },
];
const DAYS = ['2026-11-10', '2026-11-11', '2026-11-12'];
const bank: Question[] = DAYS.flatMap((_day, d) =>
  PLAN.map((p, i) => ({
    id: `q${d}-${i}`,
    event: `Event ${d}-${i}`,
    dateDisplay: String(p.year),
    year: p.year,
    tier: (i + 1) as Tier,
    lat: 10 + i,
    lng: 20 + d,
    region: p.region,
    note: 'Note.',
    source: `https://en.wikipedia.org/wiki/E${d}_${i}`,
  })),
);
const byId = new Map(bank.map((q) => [q.id, q]));
const ids = (day: string) => {
  const d = DAYS.indexOf(day);
  return d < 0 ? null : PLAN.map((_, i) => `q${d}-${i}`);
};

const rounds = (day: string, scores: number[], withGuesses = true): RoundResult[] =>
  // Days outside the fixture play day one's questions.
  scores.map((score, i) => ({ questionId: (ids(day) ?? ids(DAYS[0])!)[i], guess: withGuesses ? [20 + i, 10] : null, distanceKm: withGuesses ? 100 + i : NaN, score }));

const played = (day: string, scores: number[], via: 'daily' | 'archive' = 'daily', withGuesses = true): PlayedGame => ({
  dateKey: day,
  puzzle: DAYS.indexOf(day) + 5,
  via,
  scores,
  rounds: withGuesses ? rounds(day, scores) : null,
});

const server = (date: string, scores: number[], players = 10, percentile = 50): ServerResult => ({
  date,
  total: scores.reduce((a, b) => a + b, 0),
  rounds: scores,
  players,
  percentile,
});

const S1 = [900, 800, 700, 600, 500, 400, 300];
const S2 = [1000, 1000, 100, 100, 100, 100, 100];
const S3 = [500, 500, 500, 500, 500, 500, 500];

// ---------------------------------------------------------------- merge ---

test('a day on this device and on the server is one game, keeping its guesses', () => {
  const games = mergeGames([played(DAYS[0], S1)], [server(DAYS[0], S1, 12, 75)], ids);
  assert.equal(games.length, 1);
  const [g] = games;
  assert.equal(g.source, 'both');
  assert.equal(g.total, S1.reduce((a, b) => a + b, 0));
  assert.equal(g.percentile, 75);
  assert.equal(g.players, 12);
  assert.ok(g.rounds.every((r) => r.guess != null), 'the device’s guesses are kept');
});

test('nothing is counted twice, however the sources overlap', () => {
  const local = [played(DAYS[0], S1), played(DAYS[1], S2, 'archive')];
  const remote = [server(DAYS[0], S1), server(DAYS[1], S3), server(DAYS[2], S3)];
  const games = mergeGames(local, remote, ids);
  assert.deepEqual(
    games.map((g) => [g.dateKey, g.via, g.source]),
    [
      [DAYS[0], 'daily', 'both'],
      // Played on the day on another device: that is the result, not this device's archive game.
      [DAYS[1], 'daily', 'server'],
      // Only the server knows it: scores and the schedule's questions, no guesses.
      [DAYS[2], 'daily', 'server'],
    ],
  );
  assert.deepEqual(
    games[1].rounds.map((r) => r.score),
    S3,
  );
  assert.deepEqual(
    games[2].rounds.map((r) => r.questionId),
    ids(DAYS[2]),
  );
  assert.ok(games[2].rounds.every((r) => r.guess == null));

  // Merging the same results again changes nothing.
  const again = mergeGames(local, [...remote, ...remote.slice(0, 1)], ids);
  assert.equal(again.length, 3);

  const s = summarise(games, byId, '2026-11-13');
  assert.equal(s.played, 3);
  assert.equal(s.byTier.reduce((a, b) => a + b.rounds, 0), 21, 'seven rounds a day, once each');
});

test('if the server’s scores for a day differ, the server’s result wins and the guesses go', () => {
  const [g] = mergeGames([played(DAYS[0], S1)], [server(DAYS[0], S3)], ids);
  assert.equal(g.source, 'server');
  assert.deepEqual(
    g.rounds.map((r) => r.score),
    S3,
  );
  assert.ok(g.rounds.every((r) => r.guess == null), 'guesses from a different game are not shown against these scores');
});

test('without the server, this device’s games stand alone', () => {
  const games = mergeGames([played(DAYS[0], S1), played(DAYS[1], S2, 'archive')], null, ids);
  assert.deepEqual(
    games.map((g) => [g.via, g.source]),
    [
      ['daily', 'device'],
      ['archive', 'device'],
    ],
  );
  assert.equal(games[0].percentile, null);
});

test('daily only, or archive games too', () => {
  const games = mergeGames([played(DAYS[0], S1), played(DAYS[1], S2, 'archive')], null, ids);
  assert.equal(selectGames(games, false).length, 1);
  assert.equal(selectGames(games, true).length, 2);
});

test('older games without guesses count everywhere but the map', () => {
  const games = mergeGames([played(DAYS[0], S1, 'daily', false), played(DAYS[1], S2)], null, ids);
  assert.ok(games[0].rounds.every((r) => r.guess == null && r.questionId != null), 'questions come from the schedule');
  const s = summarise(games, byId, '2026-11-12');
  assert.equal(s.guesses.length, 7);
  assert.equal(s.unplaced, 7);
  assert.equal(s.byEra.reduce((a, b) => a + b.rounds, 0), 14);
  assert.ok(s.guesses.every((g) => g.dateKey === DAYS[1]));
});

test('a day outside the schedule still counts, by tier only', () => {
  const unknown: PlayedGame = { dateKey: '2025-01-01', puzzle: 0, via: 'daily', scores: S3, rounds: null };
  const s = summarise(mergeGames([unknown], null, ids), byId, '2026-11-12');
  assert.equal(s.played, 1);
  assert.equal(s.unknown, 7);
  assert.deepEqual(
    s.byTier.map((t) => t.rounds),
    [1, 1, 1, 1, 1, 1, 1],
  );
  assert.equal(s.byEra.reduce((a, b) => a + b.rounds, 0), 0);
  assert.equal(s.byRegion.length, 0);
});

// ----------------------------------------------------------- aggregation ---

test('eras: Ancient before 500, Medieval to 1499, Early modern to 1799, then by century', () => {
  assert.equal(eraOf(-2560), 'ancient');
  assert.equal(eraOf(499), 'ancient');
  assert.equal(eraOf(500), 'medieval');
  assert.equal(eraOf(1499), 'medieval');
  assert.equal(eraOf(1500), 'early-modern');
  assert.equal(eraOf(1799), 'early-modern');
  assert.equal(eraOf(1800), 'c19');
  assert.equal(eraOf(1899), 'c19');
  assert.equal(eraOf(1900), 'c20');
  assert.equal(eraOf(2000), 'c20');
});

test('breakdowns by tier, era and region: average a round, and rounds played', () => {
  const games = mergeGames([played(DAYS[0], S1), played(DAYS[1], S2)], null, ids);
  const s = summarise(games, byId, '2026-11-12');
  const pick = <K extends string | number>(rows: Breakdown<K>[], key: K) => rows.find((r) => r.key === key)!;

  // Tier 1 is Q1 each day: 900 and 1,000.
  assert.deepEqual(pick(s.byTier, 1), { key: 1, rounds: 2, points: 1900, average: 950 });
  assert.deepEqual(pick(s.byTier, 7), { key: 7, rounds: 2, points: 400, average: 200 });
  assert.equal(s.byTier.length, 7);

  // Europe: Q1, Q2 and Q5 of each day.
  assert.deepEqual(pick(s.byRegion, 'europe'), { key: 'europe', rounds: 6, points: 900 + 800 + 500 + 1000 + 1000 + 100, average: 4300 / 6 });
  assert.deepEqual(pick(s.byRegion, 'sea'), { key: 'sea', rounds: 2, points: 500, average: 250 });
  assert.ok(!s.byRegion.some((r) => r.key === 'oceania'), 'regions never played are left out');

  // 20th century: Q1 (1989) and Q6 (1905).
  assert.deepEqual(pick(s.byEra, 'c20'), { key: 'c20', rounds: 4, points: 900 + 400 + 1000 + 100, average: 600 });
  assert.deepEqual(pick(s.byEra, 'ancient'), { key: 'ancient', rounds: 2, points: 600, average: 300 });
  assert.equal(s.byEra.length, 5, 'every era is listed');
});

test('strongest and weakest need two groups with enough rounds', () => {
  const row = <K extends string>(key: K, rounds: number, average: number): Breakdown<K> => ({ key, rounds, points: rounds * average, average });
  assert.equal(callouts([row('europe', 10, 700), row('asia', MIN_CALLOUT_ROUNDS - 1, 100)]), null, 'only one qualifies');
  const c = callouts([row('europe', 10, 700), row('asia', 5, 300), row('africa', 4, 50), row('sea', 6, 650)]);
  assert.equal(c?.strongest.key, 'europe');
  assert.equal(c?.weakest.key, 'asia', 'Africa has too few rounds to be called weakest');
  assert.equal(callouts([row('europe', 10, 500), row('asia', 5, 500)]), null, 'no difference, no call');
  assert.equal(callouts([row('europe', 0, 0), row('asia', 0, 0)].map((r) => ({ ...r, average: null }))), null);
});

test('callouts come from the summary once there are enough rounds', () => {
  // One game: no region or era has five rounds.
  const one = summarise(mergeGames([played(DAYS[0], S1)], null, ids), byId, DAYS[0]);
  assert.equal(one.regionCallouts, null);
  assert.equal(one.eraCallouts, null);

  // Five days of the same seven questions, scored S1 each time:
  //   Europe 15 rounds at (900 + 800 + 500) / 3; South America 700, Asia 600,
  //   At sea 400, Africa 300, five rounds each.
  //   19th century 800; Early modern 700; 20th century (900 + 400) / 2;
  //   Ancient 500; Medieval (600 + 300) / 2.
  const days = ['2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13', '2026-11-14'];
  const games = days.map((d) => ({ ...played(DAYS[0], S1), dateKey: d }));
  const s = summarise(mergeGames(games, null, () => ids(DAYS[0])), byId, '2026-11-14');
  assert.equal(s.regionCallouts?.strongest.key, 'europe');
  assert.equal(s.regionCallouts?.weakest.key, 'africa');
  assert.equal(s.eraCallouts?.strongest.key, 'c19');
  assert.equal(s.eraCallouts?.weakest.key, 'medieval');
  assert.equal(s.eraCallouts?.weakest.average, 450);
});

test('headline: played, average, best with its date, streaks and percentile', () => {
  const local = [played('2026-11-10', S1), played('2026-11-11', S2), played('2026-11-13', S3, 'archive')];
  const remote = [server('2026-11-10', S1, 20, 80), server('2026-11-11', S2, 1, 0), server('2026-11-12', S1, 30, 50)];
  const dayIds = () => ids(DAYS[0]);
  const all = mergeGames(local, remote, dayIds);
  const daily = summarise(selectGames(all, false), byId, '2026-11-12', all);
  assert.equal(daily.played, 3);
  assert.equal(daily.best?.total, 4200);
  assert.equal(daily.best?.dateKey, '2026-11-10', 'the first day the best was scored');
  assert.equal(daily.average, (4200 + 2500 + 4200) / 3);
  assert.equal(daily.currentStreak, 3);
  assert.equal(daily.longestStreak, 3);
  // The day with one player (only themselves) has no one to compare with.
  assert.deepEqual(daily.percentile, { average: 65, days: 2 });

  const withArchive = summarise(selectGames(all, true), byId, '2026-11-13', all);
  assert.equal(withArchive.played, 4);
  assert.equal(withArchive.currentStreak, 3, 'archive games never extend a streak');
  assert.deepEqual(withArchive.percentile, { average: 65, days: 2 });
  assert.equal(withArchive.histogram.reduce((a, b) => a + b, 0), 4);
  assert.equal(withArchive.histogram[8], 2, 'two games of 4,200');
});

test('the rolling average covers up to seven games', () => {
  const totals = [7000, 0, 0, 0, 0, 0, 0, 0];
  const t = rollingTrend(totals.map((total, i) => ({ dateKey: `2026-11-${10 + i}`, total })));
  assert.equal(t[0].rolling, 7000);
  assert.equal(t[1].rolling, 3500);
  assert.equal(t[6].rolling, 1000);
  assert.equal(t[7].rolling, 0, 'the first game has left the window');
  const g = trendGeometry(t, { x: 10, y: 10, w: 100, h: 70 });
  assert.deepEqual(g.rolling[0], [10, 10]);
  assert.deepEqual(g.rolling[7], [110, 80]);
  assert.deepEqual(trendGeometry(t.slice(0, 1), { x: 10, y: 10, w: 100, h: 70 }).games[0], [60, 10], 'one game sits in the middle');
});

test('an empty almanac', () => {
  const s = summarise([], byId, '2026-11-12');
  assert.equal(s.played, 0);
  assert.equal(s.average, null);
  assert.equal(s.best, null);
  assert.equal(s.percentile, null);
  assert.equal(s.trend.length, 0);
});

// ----------------------------------------------------------------- server ---

test('the server’s results are checked before use', () => {
  const ok = [server('2026-11-10', S1, 10, 64.5), server('2026-11-11', S2)];
  const none = [0, 0, 0, 0, 0, 0, 0];
  // Rows from before hints (or a server without the column) read as no hints taken.
  assert.deepEqual(parseResults(JSON.parse(JSON.stringify(ok))), ok.map((r) => ({ ...r, hints: none })));
  assert.deepEqual(parseResults([{ ...ok[0], hints: null }]), [{ ...ok[0], hints: none }]);
  assert.deepEqual(parseResults([{ ...ok[0], hints: [2, 1, 0, 0, 0, 0, 0] }]), [{ ...ok[0], hints: [2, 1, 0, 0, 0, 0, 0] }]);
  assert.deepEqual(parseResults([]), []);
  for (const bad of [
    null,
    {},
    [{ ...ok[0], date: 'nope' }],
    [{ ...ok[0], total: 1 }],
    [{ ...ok[0], rounds: S1.slice(1) }],
    [{ ...ok[0], rounds: [...S1.slice(1), 1001], total: S1.slice(1).reduce((a, b) => a + b, 0) + 1001 }],
    [{ ...ok[0], players: 0 }],
    [{ ...ok[0], percentile: 101 }],
    [{ ...ok[0], hints: [3, 0, 0, 0, 0, 0, 0] }],
    [{ ...ok[0], hints: [2, 2, 0, 0, 0, 0, 0] }],
    [{ ...ok[0], hints: [0, 0, 0] }],
    [ok[0], ok[0]],
  ]) {
    assert.equal(parseResults(bad), null, JSON.stringify(bad)?.slice(0, 80));
  }
});

// ----------------------------------------------------------------- device ---

class MemoryStorage {
  map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  clear() {
    this.map.clear();
  }
  getItem(k: string) {
    return this.map.get(k) ?? null;
  }
  key(i: number) {
    return [...this.map.keys()][i] ?? null;
  }
  removeItem(k: string) {
    this.map.delete(k);
  }
  setItem(k: string, v: string) {
    this.map.set(k, v);
  }
}

const saved = (day: string, scores: number[], finished = true): SavedGame => ({
  dateKey: day,
  puzzle: 1,
  questionIds: ids(day)!,
  rounds: rounds(day, scores),
  pendingGuess: null,
  finished,
});

test('this device’s games: daily and first archive attempts, never practice', () => {
  const storage = new MemoryStorage();
  const store = new LocalStore(() => DAYS[2], storage as unknown as Storage);
  store.saveGame(saved(DAYS[2], S1)); // today's daily
  store.saveArchiveGame(saved(DAYS[0], S2)); // an archive game
  store.saveArchiveGame(saved(DAYS[1], S3.slice(0, 3), false)); // unfinished: not a result
  store.savePracticeGame(saved(DAYS[0], [1000, 1000, 1000, 1000, 1000, 1000, 1000])); // practice: never
  const games = store.playedGames();
  assert.deepEqual(
    games.map((g) => [g.dateKey, g.via, g.scores.reduce((a, b) => a + b, 0)]),
    [
      [DAYS[0], 'archive', 2500],
      [DAYS[2], 'daily', 4200],
    ],
  );
});

test('version 1 history (scores only) reads as games without guesses', () => {
  const storage = new MemoryStorage();
  storage.setItem('chronomap:v1', JSON.stringify({ history: { [DAYS[0]]: { p: 5, s: S1 } } }));
  const store = new LocalStore(() => DAYS[2], storage as unknown as Storage);
  const games = store.playedGames();
  assert.equal(games.length, 1);
  assert.equal(games[0].rounds, null);
  const s = summarise(mergeGames(games, null, ids), byId, DAYS[2]);
  assert.equal(s.played, 1);
  assert.equal(s.guesses.length, 0);
  assert.equal(s.unplaced, 7);
  assert.equal(s.byRegion.find((r) => r.key === 'europe')?.rounds, 3);
});

test('a type check on the fixture: every merged game has seven rounds', () => {
  const games: AlmanacGame[] = mergeGames([played(DAYS[0], S1)], [server(DAYS[1], S2)], ids);
  assert.ok(games.every((g) => g.rounds.length === 7));
});
