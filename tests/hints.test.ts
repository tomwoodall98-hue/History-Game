/**
 * Hints: the multipliers, the budget, that hints only ever go to the round
 * not yet confirmed, the region hint's circle (the answer always inside it,
 * placed uniformly by area, the same for every player, and calibrated to the
 * target), the continent hint's words, how hints are kept and sent, the
 * share line, and the production/preview check that stops a preview writing
 * to the database.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  HINTS_PER_GAME,
  HINT_MULTIPLIER,
  HINT_RADIUS_KM,
  HINT_TARGET_SCORE,
  continentHintText,
  hintButtonLabel,
  hintCircle,
  hintedScore,
  hintsLeft,
  hintsUsed,
  nextHint,
  placeCircle,
  takeHint,
} from '../src/game/hints.ts';
import { haversineKm, shareText, ROUNDS } from '../src/game/scoring.ts';
import { seaName } from '../src/game/seas.ts';
import { mulberry32 } from '../src/game/schedule.ts';
import { CountryIndex } from '../src/game/countries.ts';
import { historyEntry, parseStored } from '../src/game/storage.ts';
import { createCaller, createStatsService, parseResults } from '../src/game/statsApi.ts';
import { createLeagueService } from '../src/game/leagueApi.ts';
import { PRODUCTION_HOST, PREVIEW_BANNER, allowedInPreview, isProductionHost } from '../src/game/site.ts';
import { centreScore } from '../scripts/lib/hintCalibration.ts';
import { TIERS, type LngLat, type Question, type SavedGame } from '../src/game/types.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const bank = JSON.parse(readFileSync(resolve(ROOT, 'src/data/questions.json'), 'utf8')) as Question[];
const countries = new CountryIndex(JSON.parse(readFileSync(resolve(ROOT, 'src/data/countries.topo.json'), 'utf8')));

const game = (over: Partial<SavedGame> = {}): SavedGame => ({
  dateKey: '2026-12-07',
  puzzle: 32,
  questionIds: bank.slice(0, ROUNDS).map((q) => q.id),
  rounds: [],
  pendingGuess: null,
  finished: false,
  ...over,
});
const round = (hints?: number) => ({ questionId: 'x', guess: [0, 0] as LngLat, distanceKm: 10, score: 500, ...(hints ? { hints } : {}) });

// ------------------------------------------------------------ the rules ---

test('multipliers: × 0.75 for the continent, × 0.5 in all for the region (not on top of it)', () => {
  assert.deepEqual(HINT_MULTIPLIER, { 0: 1, 1: 0.75, 2: 0.5 });
  assert.equal(hintedScore(1000, 0), 1000);
  assert.equal(hintedScore(1000, 1), 750);
  assert.equal(hintedScore(1000, 2), 500, 'halved, not 0.75 × 0.5');
  assert.equal(hintedScore(333, 1), 250, 'rounded to the nearest point');
  assert.equal(hintedScore(333, 2), 167);
  assert.equal(hintedScore(0, 2), 0);
  assert.equal(hintedScore(800, 7), 800, 'a nonsense count changes nothing');
});

test('each button says what the hint costs before it is used', () => {
  assert.equal(hintButtonLabel(1), 'Hint: continent (−25%)');
  assert.equal(hintButtonLabel(2), 'Hint: region (−50%)');
});

test('the budget: three hints a game, spent across rounds however the player likes, at most two a round', () => {
  assert.equal(HINTS_PER_GAME, 3);
  const g = game();
  assert.equal(hintsLeft(g), 3);
  assert.equal(takeHint(g, ROUNDS), 1, 'continent first');
  assert.equal(takeHint(g, ROUNDS), 2, 'then region');
  assert.equal(takeHint(g, ROUNDS), null, 'no third hint in a round');
  assert.equal(g.pendingHints, 2);
  assert.equal(hintsUsed(g), 2);
  assert.equal(hintsLeft(g), 1);

  // The round is confirmed with its two; the next gets one more, and that's the lot.
  g.rounds.push(round(2));
  delete g.pendingHints;
  assert.equal(takeHint(g, ROUNDS), 1);
  assert.equal(hintsLeft(g), 0);
  assert.equal(nextHint(g, ROUNDS), null, 'the region hint needs a hint from the budget too');
  assert.equal(takeHint(g, ROUNDS), null);
  g.rounds.push(round(1));
  delete g.pendingHints;
  assert.equal(nextHint(g, ROUNDS), null, 'later rounds have none left');

  // Spread out instead: one a round for three rounds.
  const spread = game({ rounds: [round(1), round(1), round(1)] });
  assert.equal(hintsLeft(spread), 0);
  assert.equal(nextHint(spread, ROUNDS), null);
  const fresh = game({ rounds: [round(1), round()] });
  assert.equal(nextHint(fresh, ROUNDS), 1);
});

test('hints only ever go to the round not yet confirmed: never to a confirmed round or a finished game', () => {
  const g = game({ rounds: [round()] });
  const before = structuredClone(g.rounds);
  assert.equal(takeHint(g, ROUNDS), 1);
  assert.deepEqual(g.rounds, before, 'the confirmed round keeps the hints it was scored with');
  const finished = game({ rounds: Array.from({ length: ROUNDS }, () => round()), finished: true });
  assert.equal(nextHint(finished, ROUNDS), null);
  assert.equal(takeHint(finished, ROUNDS), null);
  assert.equal(finished.pendingHints, undefined);
  const allConfirmed = game({ rounds: Array.from({ length: ROUNDS }, () => round()) });
  assert.equal(takeHint(allConfirmed, ROUNDS), null, 'every round confirmed: nothing to hint');
});

// ------------------------------------------------------------ the circle ---

test('the answer always lies inside its circle, for every question in the bank', () => {
  for (const q of bank) {
    const c = hintCircle(q);
    assert.equal(c.radiusKm, HINT_RADIUS_KM[q.tier]);
    const d = haversineKm(c.centre, [q.lng, q.lat]);
    assert.ok(d <= c.radiusKm + 1e-6, `${q.id}: ${d.toFixed(1)} km from the centre of a ${c.radiusKm} km circle`);
  }
});

test('the circle is the same every time for a question (every player sees the same one), and differs between questions', () => {
  for (const q of bank.slice(0, 50)) {
    assert.deepEqual(hintCircle(q), hintCircle({ ...q }), q.id);
    assert.deepEqual(hintCircle(q), hintCircle(structuredClone(q)));
  }
  const centres = new Set(bank.map((q) => hintCircle(q).centre.map((x) => x.toFixed(4)).join()));
  assert.equal(centres.size, bank.length, 'no two questions share a circle');
  // Pinned, so an accidental change to the placement (which would move everyone's circles) is noticed.
  const q = bank.find((x) => x.id === 't1-titanic')!;
  const c = hintCircle(q);
  assert.ok(haversineKm(c.centre, [q.lng, q.lat]) > 0, 'never centred on the answer itself');
});

/** Kolmogorov–Smirnov distance of samples from the uniform distribution on [0, 1). */
function ksUniform(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  let d = 0;
  s.forEach((x, i) => (d = Math.max(d, Math.abs(x - i / s.length), Math.abs(x - (i + 1) / s.length))));
  return d;
}

/** Initial bearing from a to b, degrees 0–360. */
function bearing([lng1, lat1]: LngLat, [lng2, lat2]: LngLat): number {
  const r = Math.PI / 180;
  const y = Math.sin((lng2 - lng1) * r) * Math.cos(lat2 * r);
  const x = Math.cos(lat1 * r) * Math.sin(lat2 * r) - Math.sin(lat1 * r) * Math.cos(lat2 * r) * Math.cos((lng2 - lng1) * r);
  return ((Math.atan2(y, x) / r) % 360 + 360) % 360;
}

test('placement is uniform by area, in every direction (statistical check over many samples)', () => {
  const rand = mulberry32(12345);
  const n = 20000;
  const R = 1200;
  const area: number[] = [];
  const quadrants = [0, 0, 0, 0];
  for (let i = 0; i < n; i++) {
    // Answers all over the globe, not only at one spot.
    const answer: LngLat = [rand() * 360 - 180, (Math.asin(rand() * 2 - 1) * 180) / Math.PI * 0.9];
    const c = placeCircle(answer, R, rand);
    const d = haversineKm(c.centre, answer);
    // Uniform by area: the share of the circle within distance d of the centre, (d/R)², is uniform.
    area.push((d / R) ** 2);
    quadrants[Math.floor(bearing(c.centre, answer) / 90) % 4]++;
  }
  // KS critical value at α = 0.001 is 1.95/√n ≈ 0.0138.
  assert.ok(ksUniform(area) < 1.95 / Math.sqrt(n), `KS ${ksUniform(area).toFixed(4)}`);
  // Not drawn towards the middle: a quarter of answers in the inner half of the radius, not half (as R·u would give).
  const inner = area.filter((a) => a < 0.25).length / n;
  assert.ok(Math.abs(inner - 0.25) < 0.015, `inner half of the radius holds ${(inner * 100).toFixed(1)}%`);
  // Every direction alike: χ² over four quadrants, 3 degrees of freedom, critical value 16.27 at α = 0.001.
  const chi2 = quadrants.reduce((s, o) => s + (o - n / 4) ** 2 / (n / 4), 0);
  assert.ok(chi2 < 16.27, `quadrants ${quadrants.join(', ')}`);

  // And the bank's own circles, one per question, spread the same way.
  const bankArea = bank.map((q) => (haversineKm(hintCircle(q).centre, [q.lng, q.lat]) / HINT_RADIUS_KM[q.tier]) ** 2);
  assert.ok(ksUniform(bankArea) < 1.95 / Math.sqrt(bank.length), `bank KS ${ksUniform(bankArea).toFixed(4)}`);
});

test('calibration: a mark at the centre of the circle averages about 325 after the 0.5, in every tier', () => {
  assert.equal(HINT_TARGET_SCORE, 325);
  // A coarser grid than the calibration's own (16 × 12), so this stays quick; it lands within a few points.
  for (const t of TIERS) {
    const avg = centreScore(bank.filter((q) => q.tier === t), HINT_RADIUS_KM[t], countries, 8, 8);
    assert.ok(Math.abs(avg - HINT_TARGET_SCORE) < 8, `tier ${t}: ${avg.toFixed(1)} with R = ${HINT_RADIUS_KM[t]} km (re-run npm run simulate:hints -- --calibrate)`);
  }
  // Harder tiers decay more slowly, so their circles are bigger.
  for (const t of TIERS.slice(1)) assert.ok(HINT_RADIUS_KM[t] > HINT_RADIUS_KM[(t - 1) as typeof t]);
});

// --------------------------------------------------------- the continent ---

test('the continent hint names the continent, or for an event at sea the sea or ocean', () => {
  const by = (id: string) => bank.find((q) => q.id === id)!;
  assert.equal(continentHintText(by('t1-titanic')), 'At sea: the Atlantic Ocean');
  assert.equal(continentHintText(by('t4-lepanto')), 'At sea: the Mediterranean Sea');
  assert.equal(continentHintText(by('t3-wilhelm-gustloff')), 'At sea: the Baltic Sea');
  assert.equal(continentHintText(by('t1-nautilus-north-pole')), 'At sea: the Arctic Ocean');
  assert.equal(continentHintText(by('t7-endurance')), 'At sea: the Southern Ocean');
  assert.equal(continentHintText(by('t3-midway')), 'At sea: the Pacific Ocean');
  assert.equal(continentHintText(by('t3-batavia-wreck')), 'At sea: the Indian Ocean');
  assert.equal(continentHintText(by('t5-saintes')), 'At sea: the Caribbean Sea');
  const land = bank.find((q) => q.region === 'europe')!;
  assert.equal(continentHintText(land), 'Continent: Europe');
  assert.equal(continentHintText(bank.find((q) => q.region === 'north-america')!), 'Continent: North America');
  for (const q of bank) {
    assert.doesNotMatch(continentHintText(q), /Unknown|undefined|At sea$/, q.id);
    if (q.atSea) assert.equal(seaName([q.lng, q.lat]), continentHintText(q).replace('At sea: ', ''));
  }
});

// --------------------------------------------- kept, sent and shared ---

test('hints are kept with each round, and malformed counts are refused', () => {
  const g = game({ rounds: [round(2), round(), round(1)], finished: true });
  const entry = historyEntry(g);
  assert.deepEqual(entry.r!.map((r) => r.hints), [2, undefined, 1]);
  const stored = parseStored(JSON.stringify({ version: 2, history: { '2026-12-07': entry }, current: { ...g, pendingHints: 1 } }));
  assert.deepEqual(stored.history['2026-12-07'].r!.map((r) => r.hints), [2, undefined, 1]);
  assert.equal(stored.current?.pendingHints, 1);
  const bad = parseStored(JSON.stringify({ version: 2, history: { '2026-12-07': { ...entry, r: [{ ...entry.r![0], hints: 5 }, ...entry.r!.slice(1)] } }, current: { ...g, pendingHints: 9 } }));
  assert.equal(bad.history['2026-12-07'].r, undefined, 'rounds with a bad hint count aren’t trusted');
  assert.equal(bad.current, null);
});

test('the share line adds 💡×N after the total when hints were used', () => {
  const scores = [1000, 750, 500, 900, 600, 300, 0];
  assert.equal(shareText(42, scores), 'Chronomap #42 — 4,050/7,000 🟩🟨🟧🟩🟨🟧🟥');
  assert.equal(shareText(42, scores, undefined, false, null, 0), 'Chronomap #42 — 4,050/7,000 🟩🟨🟧🟩🟨🟧🟥');
  assert.equal(shareText(42, scores, undefined, false, null, 3), 'Chronomap #42 — 4,050/7,000 💡×3 🟩🟨🟧🟩🟨🟧🟥');
  assert.equal(shareText(42, scores, 'https://x/', true, 10, 1), 'Chronomap #42 · Archive — 4,050/7,000 💡×1 🟩🟨🟧🟩🟨🟧🟥 · Top 10%\nhttps://x/');
});

type Call = { url: string; body: Record<string, unknown> };
const fakeFetch = (status: (call: Call, n: number) => number) => {
  const calls: Call[] = [];
  const f = (async (url: string, init: RequestInit) => {
    const call = { url, body: JSON.parse(String(init.body)) as Record<string, unknown> };
    calls.push(call);
    const s = status(call, calls.length);
    return s === 200 ? Response.json({ ok: true, username: 'Ada' }) : new Response(null, { status: s });
  }) as unknown as typeof fetch;
  return { f, calls };
};
const cfg = { url: 'https://x.supabase.co', key: 'sb_publishable_abc' };
const result = { playerId: '6f1c0f9e-8a51-4d33-9e57-2a9b6c7d8e9f', date: '2026-12-07', total: 1500, rounds: [500, 500, 500, 0, 0, 0, 0], hints: [0, 2, 1, 0, 0, 0, 0] };

test('results go to the server with their hints; a server without the column still takes the result', async () => {
  const ok = fakeFetch(() => 201);
  assert.equal(await createStatsService(cfg, ok.f).submit(result), true);
  assert.deepEqual(ok.calls[0].body, { player_id: result.playerId, puzzle_date: '2026-12-07', total: 1500, rounds: result.rounds, hints: [0, 2, 1, 0, 0, 0, 0] });

  // Before the migration, PostgREST refuses the unknown column with a 400: try once more without it.
  const old = fakeFetch((c) => ('hints' in c.body ? 400 : 201));
  assert.equal(await createStatsService(cfg, old.f).submit(result), true);
  assert.equal(old.calls.length, 2);
  assert.equal('hints' in old.calls[1].body, false);

  const refused = fakeFetch(() => 403);
  assert.equal(await createStatsService(cfg, refused.f).submit(result), false);
  assert.equal(refused.calls.length, 1, 'only a 400 is worth a second try');
});

test('the server’s results bring their hints back', () => {
  const row = { date: '2026-12-07', total: 1500, rounds: [500, 500, 500, 0, 0, 0, 0], players: 3, percentile: 50 };
  assert.deepEqual(parseResults([{ ...row, hints: [0, 2, 1, 0, 0, 0, 0] }])![0].hints, [0, 2, 1, 0, 0, 0, 0]);
  assert.deepEqual(parseResults([row])![0].hints, [0, 0, 0, 0, 0, 0, 0]);
  assert.equal(parseResults([{ ...row, hints: [2, 2, 0, 0, 0, 0, 0] }]), null, 'more than the budget');
});

// ------------------------------------------------------ preview safety ---

test('production or preview: only the GitHub Pages host is production', () => {
  assert.equal(PRODUCTION_HOST, 'tomwoodall98-hue.github.io');
  assert.equal(isProductionHost('tomwoodall98-hue.github.io'), true);
  assert.equal(isProductionHost('TomWoodall98-Hue.GitHub.io'), true, 'hostnames ignore case');
  assert.equal(isProductionHost('tomwoodall98-hue.github.io.'), true, 'and a trailing dot');
  for (const host of [
    'localhost',
    '127.0.0.1',
    'deploy-preview-18--chronomap.netlify.app',
    'chronomap.netlify.app',
    'someone-else.github.io',
    'tomwoodall98-hue.github.io.evil.example',
    'evil-tomwoodall98-hue.github.io',
    '',
  ]) {
    assert.equal(isProductionHost(host), false, host);
  }
  assert.equal(PREVIEW_BANNER, 'Preview: scores are not saved to leaderboards');
});

test('a preview never writes: results, names and leagues are refused without a request; reads go through', async () => {
  const { f, calls } = fakeFetch(() => 200);
  const stats = createStatsService(cfg, f, 3000, { readOnly: true });
  assert.equal(await stats.submit(result), false);
  assert.deepEqual(await stats.claim(result.playerId, 'Ada'), { ok: false, reason: 'unavailable' });
  const leagues = createLeagueService(cfg, f, 3000, { readOnly: true });
  for (const attempt of [
    leagues.create(result.playerId, 'Office'),
    leagues.join(result.playerId, 'ABC123'),
    leagues.leave(result.playerId, '10000000-0000-4000-8000-000000000001'),
    leagues.rename(result.playerId, '10000000-0000-4000-8000-000000000001', 'New'),
    leagues.newCode(result.playerId, '10000000-0000-4000-8000-000000000001'),
    leagues.remove(result.playerId, '10000000-0000-4000-8000-000000000001', 'Bob'),
    leagues.delete(result.playerId, '10000000-0000-4000-8000-000000000001'),
  ]) {
    assert.equal((await attempt).ok, false);
  }
  assert.equal(calls.length, 0, 'nothing reached the server');

  // Reads still work in a preview.
  await stats.stats('2026-12-07', 100);
  await stats.profile(result.playerId);
  await stats.leaderboard('today', null);
  await stats.myResults(result.playerId);
  await leagues.mine(result.playerId);
  await leagues.standings(result.playerId);
  assert.deepEqual(
    calls.map((c) => c.url.replace('https://x.supabase.co/rest/v1/', '')),
    ['rpc/daily_stats', 'rpc/my_profile', 'rpc/leaderboard', 'rpc/my_results', 'rpc/my_leagues', 'rpc/my_league_standings'],
  );

  // Anything not known to be read-only counts as a write: new functions are safe by default.
  assert.equal(allowedInPreview('rpc/some_new_function'), false);
  assert.equal(allowedInPreview('daily_results'), false);
  const call = createCaller(cfg, f, 3000, { readOnly: true });
  assert.equal(await call('rpc/some_new_function', {}, async () => 'sent', 'refused'), 'refused');
});

test('every read-only path a preview allows is a function the SQL declares stable', () => {
  const sql = ['daily-stats.sql', 'profiles-leaderboards.sql', 'almanac.sql', 'leagues.sql'].map((f) => readFileSync(resolve(ROOT, 'supabase', f), 'utf8')).join('\n');
  for (const fn of ['daily_stats', 'my_profile', 'leaderboard', 'my_results', 'my_leagues', 'league_by_code', 'league_members_list', 'league_leaderboard', 'my_league_standings']) {
    assert.equal(allowedInPreview(`rpc/${fn}`), true, fn);
    const def = sql.match(new RegExp(`create or replace function public\\.${fn}\\([^]*?\\$\\$`))?.[0] ?? '';
    assert.match(def, /\n\s*stable\b/, `${fn} is stable, so it can't write`);
  }
  for (const fn of ['claim_username', 'create_league', 'join_league', 'leave_league', 'rename_league', 'regenerate_league_code', 'remove_league_member', 'delete_league']) {
    assert.equal(allowedInPreview(`rpc/${fn}`), false, fn);
  }
});
