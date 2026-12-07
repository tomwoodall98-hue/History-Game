/**
 * The region hint's circle, measured with the game's own scoring.
 *
 * For a tier and a radius R, `centreScore` is what a mark at the centre of
 * the circle scores on average over the tier's questions, after the region
 * hint's × 0.5. The answer is anywhere in the circle, uniform by area: R·√u
 * from the centre for u uniform on [0, 1), in any direction. The average is
 * taken on a fixed grid of (u, direction), not by random draws, so it comes
 * out the same every time and the radius can be solved for exactly.
 *
 * Scoring is `scoreGuess` (and so `pointsFor`), same-country floor included:
 * the centre of the circle is a real point, and earns the floor exactly when
 * a real mark there would.
 *
 * Shared by `npm run simulate:hints` (which calibrates HINT_RADIUS_KM) and
 * tests/hints.test.ts (which checks the radii still hit the target).
 */
import type { CountryLookup } from '../../src/game/countries.ts';
import { HINT_TARGET_SCORE, hintedScore } from '../../src/game/hints.ts';
import { destination, scoreGuess } from '../../src/game/scoring.ts';
import type { LngLat, Question } from '../../src/game/types.ts';

/** The golden angle, to turn each ring of the grid against the last. */
const GOLDEN = 137.50776405003785;

/**
 * Where the circle's centre is, as offsets from the answer: `rings` × `spokes`
 * stratified samples, uniform by area. (The centre is R·√u from the answer
 * exactly when the answer is R·√u from the centre.)
 */
export function gridOffsets(rings: number, spokes: number): { f: number; bearing: number }[] {
  const out: { f: number; bearing: number }[] = [];
  for (let i = 0; i < rings; i++) {
    const f = Math.sqrt((i + 0.5) / rings);
    for (let j = 0; j < spokes; j++) out.push({ f, bearing: (((j + 0.5) * 360) / spokes + i * GOLDEN) % 360 });
  }
  return out;
}

/** Every score a centre-of-circle mark makes on these questions, after the 0.5: one per question per grid point. */
export function centreScores(questions: Question[], radiusKm: number, countries: CountryLookup, rings = 16, spokes = 12): number[] {
  const grid = gridOffsets(rings, spokes);
  const out: number[] = [];
  for (const q of questions) {
    const answer: LngLat = [q.lng, q.lat];
    for (const { f, bearing } of grid) {
      const centre = destination(answer, radiusKm * f, bearing);
      out.push(hintedScore(scoreGuess(q, centre, countries).score, 2));
    }
  }
  return out;
}

export const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / (xs.length || 1);

/** The average a centre-of-circle mark scores on these questions with radius R, after the 0.5. */
export function centreScore(questions: Question[], radiusKm: number, countries: CountryLookup, rings = 16, spokes = 12): number {
  return mean(centreScores(questions, radiusKm, countries, rings, spokes));
}

/**
 * The radius, to the nearest km, at which a centre-of-circle mark averages
 * `target` after the 0.5. The average falls as the circle grows, so this
 * bisects, then picks whichever whole km lands nearer the target.
 */
export function calibrateRadius(questions: Question[], countries: CountryLookup, target = HINT_TARGET_SCORE, rings = 16, spokes = 12): number {
  const f = (r: number) => centreScore(questions, r, countries, rings, spokes);
  let lo = 10;
  let hi = 8000;
  for (let it = 0; it < 30 && hi - lo > 0.5; it++) {
    const mid = (lo + hi) / 2;
    if (f(mid) > target) lo = mid;
    else hi = mid;
  }
  const a = Math.floor((lo + hi) / 2);
  return Math.abs(f(a) - target) <= Math.abs(f(a + 1) - target) ? a : a + 1;
}
