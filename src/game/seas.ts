/**
 * The sea or ocean an event at sea happened in, for the "Continent" hint.
 *
 * Questions carry a precomputed `region`, but for events at sea that is just
 * "sea". The hint names the water instead: one of a handful of seas, picked
 * by box (first match wins, so the smaller seas come first), or else the
 * ocean. The boxes are rough on purpose: they only ever see points that are
 * already at sea, and the hint is meant to be about as broad as a continent.
 * A test checks every event at sea in the bank gets the name it should.
 */
import type { LngLat } from './types';

export interface SeaArea {
  /** As the hint says it: "the Mediterranean Sea". */
  name: string;
  /** [west, south, east, north] in degrees. */
  box: [number, number, number, number];
}

/** Seas named by the hint, smallest and most enclosed first. */
export const SEAS: readonly SeaArea[] = [
  { name: 'the Black Sea', box: [27, 40.9, 42, 47.5] },
  { name: 'the Baltic Sea', box: [9.5, 53.5, 30.5, 66] },
  { name: 'the English Channel', box: [-6, 48.5, 2.5, 51.2] },
  { name: 'the North Sea', box: [-4.5, 51, 9.5, 62] },
  { name: 'the Bay of Biscay', box: [-10, 43, -1, 48.5] },
  { name: 'the Mediterranean Sea', box: [-5.6, 30, 36.5, 46] },
  { name: 'the Red Sea', box: [32, 12, 44, 30] },
  { name: 'the Persian Gulf', box: [47.5, 23.5, 57, 30.5] },
  { name: 'the Caribbean Sea', box: [-89, 9, -59.5, 22] },
  { name: 'the Gulf of Mexico', box: [-98, 18, -81, 31] },
  { name: 'Hudson Bay', box: [-95, 51, -76, 64] },
  { name: 'the Yellow Sea', box: [117, 33, 126.8, 41] },
  { name: 'the Korea Strait', box: [126.8, 32.5, 131.5, 36] },
  { name: 'the Sea of Japan', box: [127, 36, 142, 52] },
  { name: 'the South China Sea', box: [105, 0, 120.95, 23] },
  { name: 'the Philippine Sea', box: [121, 5, 140, 30] },
  { name: 'the Coral Sea', box: [145, -30, 165, -10] },
];

export const OCEANS = ['the Atlantic Ocean', 'the Pacific Ocean', 'the Indian Ocean', 'the Arctic Ocean', 'the Southern Ocean'] as const;
export type Ocean = (typeof OCEANS)[number];

const inBox = ([lng, lat]: LngLat, [w, s, e, n]: SeaArea['box']) => lng >= w && lng <= e && lat >= s && lat <= n;

/**
 * The ocean a point at sea is in, by broad rules: the Arctic north of 70°,
 * the Southern Ocean south of 60°, and between them the Americas, the Cape
 * of Good Hope (20° E) and Australia (147° E) as the borders.
 */
export function oceanAt([lng, lat]: LngLat): Ocean {
  if (lat >= 70) return 'the Arctic Ocean';
  if (lat <= -60) return 'the Southern Ocean';
  // West of the Americas: below 9° N the Cape Horn meridian, above it the
  // Pacific coast of Central and North America.
  const americasWest = lat < 9 ? -67.3 : lat < 20 ? -77 : -100;
  if (lng < americasWest || lng >= 147) return 'the Pacific Ocean';
  if (lng < 20) return 'the Atlantic Ocean';
  // East of the Cape: the Indian Ocean, south of Asia and west of Australia;
  // the seas off East Asia are the Pacific's.
  if (lng >= 100 && lat > -10) return 'the Pacific Ocean';
  return 'the Indian Ocean';
}

/** The sea, or else the ocean, a point at sea is in. */
export function seaName(p: LngLat): string {
  for (const s of SEAS) if (inBox(p, s.box)) return s.name;
  return oceanAt(p);
}
