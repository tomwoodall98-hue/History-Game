/**
 * Hints: optional help with a round, paid for in points.
 *
 * A game has HINTS_PER_GAME hints to spend across its rounds however the
 * player likes. Each round offers up to two, taken in order and only before
 * the mark is confirmed:
 *
 *   1. "Continent": the continent the event happened in, or for an event at
 *      sea the sea or ocean (game/seas.ts). The round scores × 0.75.
 *   2. "Region": a circle on the globe with the answer somewhere inside it.
 *      The round scores × 0.5 in all (not on top of the 0.75), and it costs
 *      a second hint from the budget.
 *
 * The circle is the same for every player: its centre is placed from the
 * answer with a generator seeded by the question's id. The answer lies
 * uniformly at random across the circle's area (distance R·√u from the
 * centre, so it isn't drawn towards the middle) in a random direction.
 *
 * The radius depends on the tier, calibrated by `npm run simulate:hints`
 * so that a mark at the centre of the circle scores about
 * HINT_TARGET_SCORE on average after the 0.5, with the game's own scoring,
 * same-country floor included. A test checks it still does.
 */
import type { LngLat, Question, SavedGame, Tier } from './types';
import { destination } from './scoring';
import { hashSeed, mulberry32 } from './schedule';
import { REGION_LABELS } from './regions';
import { seaName } from './seas';

/** Hints a game may spend, across all its rounds. */
export const HINTS_PER_GAME = 3;
/** Hints a round offers: continent, then region. */
export const HINTS_PER_ROUND = 2;

export type HintLevel = 0 | 1 | 2;

/** What a round's score is multiplied by, by hints taken. The region hint replaces the continent's 0.75; it doesn't stack. */
export const HINT_MULTIPLIER: Record<HintLevel, number> = { 0: 1, 1: 0.75, 2: 0.5 };

/** What the circle is calibrated to: the average for a mark at its centre, after the 0.5. */
export const HINT_TARGET_SCORE = 325;

/** The region hint's circle radius per tier, km (from `npm run simulate:hints -- --calibrate`). */
export const HINT_RADIUS_KM: Record<Tier, number> = {
  1: 1001,
  2: 1122,
  3: 1239,
  4: 1369,
  5: 1483,
  6: 1614,
  7: 1722,
};

/** The words under the circle. */
export const HINT_CIRCLE_TEXT = 'The answer lies somewhere in this circle, not necessarily at its centre.';

export const isHintLevel = (v: unknown): v is HintLevel => v === 0 || v === 1 || v === 2;

/** A round's score with its hints taken off, to the nearest point. */
export function hintedScore(score: number, hints: number): number {
  return Math.round(score * HINT_MULTIPLIER[isHintLevel(hints) ? hints : 0]);
}

/** "−25%", "−50%": what a round costs at this many hints. */
export const hintCost = (level: HintLevel) => `−${Math.round((1 - HINT_MULTIPLIER[level]) * 100)}%`;

/** The button for the next hint, with its cost: "Hint: continent (−25%)", "Hint: region (−50%)". */
export function hintButtonLabel(next: 1 | 2): string {
  return `Hint: ${next === 1 ? 'continent' : 'region'} (${hintCost(next)})`;
}

/** Hints already spent in a game: its confirmed rounds, and the round in play. */
export function hintsUsed(game: Pick<SavedGame, 'rounds' | 'pendingHints'>): number {
  return game.rounds.reduce((n, r) => n + (r.hints ?? 0), 0) + (game.pendingHints ?? 0);
}

/** Hints the game still has to spend. */
export function hintsLeft(game: Pick<SavedGame, 'rounds' | 'pendingHints'>): number {
  return Math.max(0, HINTS_PER_GAME - hintsUsed(game));
}

/**
 * The hint the round in play would get next (1 or 2), or null if none can be
 * taken: the game is over, the round has had both, or the budget is spent.
 * A confirmed round is never offered one: hints only ever go to the round
 * not yet confirmed.
 */
export function nextHint(game: Pick<SavedGame, 'rounds' | 'pendingHints' | 'finished'>, rounds: number): 1 | 2 | null {
  if (game.finished || game.rounds.length >= rounds) return null;
  const taken = game.pendingHints ?? 0;
  if (taken >= HINTS_PER_ROUND || hintsLeft(game) <= 0) return null;
  return (taken + 1) as 1 | 2;
}

/**
 * Takes the next hint for the round in play, if one can be had. Returns the
 * hints the round now has, or null (and changes nothing) if none can.
 */
export function takeHint(game: SavedGame, rounds: number): HintLevel | null {
  const next = nextHint(game, rounds);
  if (next == null) return null;
  game.pendingHints = next;
  return next;
}

/** The first hint's words: "Europe", or for an event at sea, "the Mediterranean Sea". */
export function continentHint(q: Pick<Question, 'region' | 'atSea' | 'lat' | 'lng'>): { label: string; atSea: boolean } {
  if (q.atSea || q.region === 'sea') return { label: seaName([q.lng, q.lat]), atSea: true };
  return { label: q.region ? REGION_LABELS[q.region] : 'Unknown', atSea: false };
}

/** The first hint as a sentence. */
export function continentHintText(q: Pick<Question, 'region' | 'atSea' | 'lat' | 'lng'>): string {
  const { label, atSea } = continentHint(q);
  return atSea ? `At sea: ${label}` : `Continent: ${label}`;
}

export interface HintCircle {
  centre: LngLat;
  radiusKm: number;
}

/**
 * Places a circle of radius `radiusKm` around `answer`: the answer ends up
 * R·√u from the centre (uniform over the circle's area) in direction 360·v,
 * with u and v drawn from `rand`.
 */
export function placeCircle(answer: LngLat, radiusKm: number, rand: () => number): HintCircle {
  const offset = radiusKm * Math.sqrt(rand());
  const bearing = 360 * rand();
  return { centre: destination(answer, offset, bearing), radiusKm };
}

/** The region hint's circle for a question: the same for every player, from its id. */
export function hintCircle(q: Pick<Question, 'id' | 'tier' | 'lat' | 'lng'>, radiusKm = HINT_RADIUS_KM[q.tier]): HintCircle {
  return placeCircle([q.lng, q.lat], radiusKm, mulberry32(hashSeed(`chronomap/hint/${q.id}`)));
}

/** Points around a circle's edge, for fitting the view to it. */
export function circleOutline(c: HintCircle, n = 8): LngLat[] {
  return Array.from({ length: n }, (_, i) => destination(c.centre, c.radiusKm, (360 * i) / n));
}
