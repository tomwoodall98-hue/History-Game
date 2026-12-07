/**
 * Hints, measured on the real bank with the game's own scoring.
 *
 *   npm run simulate:hints                  the table below, with the radii in src/game/hints.ts
 *   npm run simulate:hints -- --calibrate   work the radii out afresh, then the table with them
 *   npm run simulate:hints -- --report out.md   also write it all to a Markdown file
 *
 * Calibration: the region hint's circle has one radius R per tier, chosen so
 * that a mark at the circle's centre scores HINT_TARGET_SCORE (325) on
 * average after the × 0.5, averaged over answers placed uniformly by area in
 * the circle (scripts/lib/hintCalibration.ts). Copy the radii it prints into
 * HINT_RADIUS_KM.
 *
 * The table compares, per tier, over the tier's questions:
 *
 *   (a) both hints, a mark at the centre of the circle (× 0.5);
 *   (b) the continent hint only, a mark at the centre of the continent, or of
 *       the sea or ocean for an event at sea (× 0.75);
 *   (b′) as (b), but aiming at the middle of where the bank's events on that
 *       continent are rather than the middle of its land (events at sea: as (b));
 *   (c) no hints, a random mark anywhere in the right continent (or sea);
 *   (d) for reference, no hints, a confident mark: one that misses by about
 *       100 km (log-normal, the simulate:scoring model's "knows the area").
 *
 * The averages should run (c) < (b) < (a), with (a) well below (d). Scoring
 * is scoreGuess() throughout, same-country floor included. The centre of a
 * continent is the mean position (on the sphere) of its land; of a sea, of its
 * water. Random draws are seeded, so runs repeat.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Topology } from 'topojson-specification';
import { CountryIndex } from '../src/game/countries.ts';
import { HINT_RADIUS_KM, HINT_TARGET_SCORE, continentHint, hintCircle, hintedScore } from '../src/game/hints.ts';
import { destination, scoreGuess } from '../src/game/scoring.ts';
import { SEAS, seaName } from '../src/game/seas.ts';
import { TIERS, type LngLat, type Question, type Tier } from '../src/game/types.ts';
import { LandSampler, rng } from './simulate-scoring.ts';
import { parseContinentFile, questionRegion } from './lib/regions.ts';
import { calibrateRadius, centreScores, mean } from './lib/hintCalibration.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const RAD = Math.PI / 180;

/** Random marks per question for (c) and (d). */
const DRAWS = 400;

const percentile = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];

interface Row {
  mean: number;
  p10: number;
  p90: number;
}
const summary = (xs: number[]): Row => {
  const s = [...xs].sort((a, b) => a - b);
  return { mean: mean(s), p10: percentile(s, 0.1), p90: percentile(s, 0.9) };
};

/** The mean position of some points on the sphere. */
function sphericalMean(points: LngLat[]): LngLat {
  let x = 0;
  let y = 0;
  let z = 0;
  for (const [lng, lat] of points) {
    x += Math.cos(lat * RAD) * Math.cos(lng * RAD);
    y += Math.cos(lat * RAD) * Math.sin(lng * RAD);
    z += Math.sin(lat * RAD);
  }
  return [Math.atan2(y, x) / RAD, Math.atan2(z, Math.hypot(x, y)) / RAD];
}

function normal(rand: () => number): number {
  const u = Math.max(1e-12, rand());
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
}

/** A uniformly random point in a lat/lng box (uniform by area). */
function inBox([w, s, e, n]: [number, number, number, number], rand: () => number): LngLat {
  const lat = Math.asin(Math.sin(s * RAD) + rand() * (Math.sin(n * RAD) - Math.sin(s * RAD))) / RAD;
  return [w + rand() * (e - w), lat];
}

async function main() {
  const args = process.argv.slice(2);
  const arg = (flag: string) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
  const questions = JSON.parse(await readFile(resolve(ROOT, 'src/data/questions.json'), 'utf8')) as Question[];
  const topo = JSON.parse(await readFile(resolve(ROOT, 'src/data/countries.topo.json'), 'utf8')) as Topology;
  const continents = parseContinentFile(JSON.parse(await readFile(resolve(ROOT, 'data/continents.json'), 'utf8'))).continents;
  const countries = new CountryIndex(topo);
  const land = new LandSampler(topo);
  const byTier = (t: Tier) => questions.filter((q) => q.tier === t);

  const out: string[] = [];
  const say = (...lines: string[]) => {
    for (const l of lines) console.log(l);
    out.push(...lines);
  };

  // ----------------------------------------------------------- the radii ---
  const radii: Record<Tier, number> = { ...HINT_RADIUS_KM };
  if (args.includes('--calibrate')) {
    say('', `CALIBRATION: radius per tier for an average of ${HINT_TARGET_SCORE} at the centre of the circle, after × 0.5`, '');
    for (const t of TIERS) {
      radii[t] = calibrateRadius(byTier(t), countries);
      say(`  T${t}: ${radii[t]} km`);
    }
    say('', 'As src/game/hints.ts wants it:', '', `export const HINT_RADIUS_KM: Record<Tier, number> = { ${TIERS.map((t) => `${t}: ${radii[t]}`).join(', ')} };`);
  }

  // ---------------------------------------- where continents and seas are ---
  // Land: random points on land, sorted by continent as the questions' regions are.
  const rand = rng(2026);
  const pools = new Map<string, LngLat[]>();
  const add = (key: string, p: LngLat) => (pools.get(key) ?? pools.set(key, []).get(key)!).push(p);
  for (let i = 0; i < 60000; i++) {
    const p = land.randomLand(rand);
    const r = questionRegion({ lng: p[0], lat: p[1], atSea: false }, countries, continents);
    if ('region' in r) add(r.region, p);
  }
  // Water: points at sea in each sea and ocean the bank's events at sea are in.
  const seaKeys = new Set(questions.filter((q) => q.atSea).map((q) => continentHint(q).label));
  for (const name of seaKeys) {
    const box = SEAS.find((s) => s.name === name)?.box;
    for (let tries = 0; (pools.get(name)?.length ?? 0) < 3000 && tries < 2_000_000; tries++) {
      const p = box ? inBox(box, rand) : ([rand() * 360 - 180, Math.asin(rand() * 2 - 1) / RAD] as LngLat);
      if (!land.partAt(p) && seaName(p) === name) add(name, p);
    }
  }
  const centres = new Map([...pools].map(([k, pts]) => [k, sphericalMean(pts)]));
  const poolFor = (q: Question) => (q.atSea ? continentHint(q).label : q.region!);
  // (b′): the middle of each continent's events, all tiers together.
  const eventCentres = new Map<string, LngLat>();
  for (const key of new Set(questions.filter((q) => !q.atSea).map(poolFor))) {
    eventCentres.set(key, sphericalMean(questions.filter((q) => !q.atSea && poolFor(q) === key).map((q) => [q.lng, q.lat] as LngLat)));
  }

  // --------------------------------------------------------------- table ---
  const rows: { t: Tier; a: Row; b: Row; b2: Row; c: Row; d: Row; inside: boolean }[] = [];
  for (const t of TIERS) {
    const qs = byTier(t);
    const a = summary(centreScores(qs, radii[t], countries));
    const b = summary(qs.map((q) => hintedScore(scoreGuess(q, centres.get(poolFor(q))!, countries).score, 1)));
    const b2 = summary(qs.map((q) => hintedScore(scoreGuess(q, (q.atSea ? centres : eventCentres).get(poolFor(q))!, countries).score, 1)));
    const c: number[] = [];
    const d: number[] = [];
    const r = rng(t * 7919);
    for (const q of qs) {
      const pool = pools.get(poolFor(q))!;
      for (let i = 0; i < DRAWS; i++) {
        c.push(scoreGuess(q, pool[Math.floor(r() * pool.length)], countries).score);
        d.push(scoreGuess(q, destination([q.lng, q.lat], 100 * Math.exp(0.6 * normal(r)), r() * 360), countries).score);
      }
    }
    // The game's own circles, one per question: every answer inside its circle.
    const inside = qs.every((q) => {
      const circle = hintCircle(q, radii[t]);
      return scoreGuess(q, circle.centre).distanceKm <= circle.radiusKm;
    });
    rows.push({ t, a, b, b2, c: summary(c), d: summary(d), inside });
  }

  const fmt = (n: number) => Math.round(n).toLocaleString('en-GB');
  const cell = (r: Row) => `${fmt(r.mean)} (${fmt(r.p10)}–${fmt(r.p90)})`.padStart(19);
  say(
    '',
    'HINTS: average score a round, with the 10th–90th percentile, per tier',
    '',
    '  (a) both hints, mark at the centre of the circle (× 0.5)',
    '  (b) continent hint, mark at the centre of the continent or sea (× 0.75)',
    '  (b′) continent hint, mark at the middle of that continent’s events (× 0.75; at sea as (b))',
    '  (c) no hints, a random mark in the right continent or sea',
    '  (d) no hints, a confident mark ~100 km off (for reference)',
    '',
    `${'tier'.padEnd(6)}${'R (km)'.padStart(8)}${'(a)'.padStart(19)}${'(b)'.padStart(19)}${'(b′)'.padStart(19)}${'(c)'.padStart(19)}${'(d)'.padStart(19)}   order of averages`,
  );
  for (const { t, a, b, b2, c, d, inside } of rows) {
    // Lowest first, with "<" or "=" between neighbours.
    const order = (['a', 'b', 'c'] as const)
      .map((k) => ({ k, v: Math.round({ a, b, c }[k].mean) }))
      .sort((x, y) => x.v - y.v)
      .map((x, i, all) => (i ? `${all[i - 1].v === x.v ? ' = ' : ' < '}${x.k}` : x.k))
      .join('');
    const flags = [order === 'c < b < a' ? '' : '(expected c < b < a)', a.mean < d.mean / 2 ? '' : '(a) NOT WELL BELOW (d)', inside ? '' : 'ANSWER OUTSIDE A CIRCLE'];
    say(`${`T${t}`.padEnd(6)}${fmt(radii[t]).padStart(8)}${cell(a)}${cell(b)}${cell(b2)}${cell(c)}${cell(d)}   ${[order, ...flags].filter(Boolean).join('  ')}`);
  }
  say(
    '',
    `Centre-of-circle averages over ${16 * 12} answer positions per question (uniform by area); (c) and (d) over ${DRAWS} marks per question.`,
  );

  const report = arg('--report');
  if (report) {
    await writeFile(resolve(report), ['```', ...out, '```', ''].join('\n'));
    console.log(`Written to ${report}`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
