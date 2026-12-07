/**
 * Places the hand-sketched map decorations: works out where every desert,
 * forest, sea ripple, ship and sea monster glyph sits on the globe. (The
 * mountain ranges have a build of their own, scripts/build-mountains.ts: run
 * it first, as this one keeps other land glyphs off the ranges it outlines.)
 *
 *   npm run build:decorations
 *
 * Output (committed, so `npm run build` never needs the network):
 *
 *   src/data/decorations.json   lat, lng, glyph (kind and variant), level of
 *                               detail and scale of every glyph; format in
 *                               src/map/decorations.ts
 *
 * Inputs:
 *   - src/data/globe.topo.json: the globe's own land and lakes, so glyphs
 *     agree with the map as drawn.
 *   - Natural Earth 1:50m geography region polygons (v5.1.2, downloaded once
 *     into .cache/natural-earth/): the "Desert" class for deserts (less two
 *     mislabelled regions).
 *   - data/decorations/mountain-ranges.json: the mountain ranges, written by
 *     build:mountains. No other land glyph is placed in a range, and each
 *     keeps its footprint clear of the ranges as it does of the coast (the
 *     mountains are also drawn over the other decorations).
 *   - data/decorations/forests.json: rough hand-drawn outlines of the major
 *     present-day forests (Natural Earth has none).
 *   - data/decorations/sea-routes.json: hand-drawn sailing routes for ships.
 *
 * Method: deterministic multi-level Poisson-disc sampling on the sphere.
 * Level 0 throws darts at a jittered equal-area grid in a seeded random
 * order and keeps each one that lands in the right medium and region and
 * is far enough from every glyph already kept (minSeparationDeg). Each
 * further level brings the spacing √2 closer and fills the gaps. A glyph also keeps
 * its own footprint clear of the coast at the zoom where its level first
 * appears, so coarse levels stay well inland or well offshore. Ships are
 * placed first along the routes, at least 200 km from any coast; the two
 * sea monsters are fixed in the remotest ocean.
 */
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { FeatureCollection, LineString, MultiPolygon, Polygon } from 'geojson';
import { geoDistance, geoInterpolate } from 'd3-geo';
import { mulberry32 } from '../src/game/schedule.ts';
import { GLYPHS } from '../src/map/glyphs.ts';
import { DESERT_MIN_SHOWN, DESERT_TOPUP_LEVEL, LEVEL_DEG, SHIP_COAST_KM, SPACING, encodeDecorations, minSeparationDeg, type Decoration, type DecorationKind } from '../src/map/decorations.ts';
import {
  KM_PER_DEG,
  R_KM,
  ROOT,
  RingIndex,
  ShoreIndex,
  SphereBuckets,
  angleDeg,
  globeRings,
  hit,
  inRegion,
  jitteredGrid,
  naturalEarthRegions,
  readJson,
  region,
  ringsOf,
  round2,
  shuffle,
  unit,
  type Vec3,
} from './lib/sphere.ts';

const OUT = resolve(ROOT, 'src/data/decorations.json');
const SEED = 1884; // the year the Greenwich meridian was agreed

/** Natural Earth "Desert" regions that are not deserts. */
const NOT_DESERTS = new Set(['PUNJAB', 'CAATINGAS']);

/** Half the drawn size of each kind, relative to a 24 px mountain: how far its ink reaches from its anchor. */
const FOOTPRINT: Record<DecorationKind, number> = {
  desert: 1,
  conifer: 0.8,
  broadleaf: 0.8,
  palm: 0.8,
  ripple: 0.5,
  ship: 1.3,
  serpent: 1.4,
  whale: 1.3,
};
/** Distance from the coast (or a lake shore) each kind always keeps, km. */
const MIN_COAST_KM: Record<DecorationKind, number> = {
  desert: 30,
  conifer: 30,
  broadleaf: 30,
  palm: 25,
  ripple: 250,
  ship: SHIP_COAST_KM + 15,
  serpent: 900,
  whale: 900,
};
/** Distance from a mountain range each land glyph always keeps, km. */
const MIN_RANGE_KM = 25;
/** A desert's glyphs, for the top-up of small deserts, include those of any desert this close to it, km. */
const DESERT_NEAR_KM = 100;
/** Ripples stay out of the ice-bound polar seas. */
const RIPPLE_MAX_LAT = 66;
/**
 * Ripples gather in patches with calm water between, as an engraver would
 * scatter them: they go only where a smooth random field over the sphere
 * (a few waves a few thousand km long) is above this value, about half the sea.
 */
const RIPPLE_FIELD_MIN = 0;
/** Ships sail only at the coarsest levels: they are occasional. */
const SHIP_LEVELS = 3;
/** Fixed easter eggs: a serpent at the oceanic pole of inaccessibility, a whale in the far southern Indian Ocean. */
const MONSTERS: { kind: DecorationKind; lng: number; lat: number; level: number }[] = [
  { kind: 'serpent', lng: -123.4, lat: -48.9, level: 1 },
  { kind: 'whale', lng: 95, lat: -42, level: 1 },
];

/** A smooth deterministic field on the sphere in about [-1, 1]: a sum of plane waves in random directions. */
function smoothField(seed: number, waves = 7): (lng: number, lat: number) => number {
  const rnd = mulberry32(seed);
  const terms = Array.from({ length: waves }, () => {
    const z = rnd() * 2 - 1;
    const a = rnd() * Math.PI * 2;
    const r = Math.sqrt(1 - z * z);
    return { d: [r * Math.cos(a), r * Math.sin(a), z], k: 2 + rnd() * 4, phase: rnd() * Math.PI * 2 };
  });
  return (lng, lat) => {
    const v = unit(lng, lat);
    let sum = 0;
    for (const t of terms) sum += Math.sin(t.k * Math.PI * (v[0] * t.d[0] + v[1] * t.d[1] + v[2] * t.d[2]) + t.phase);
    return sum / Math.sqrt(waves / 2);
  };
}

const rippleField = smoothField(SEED + 1);

/** Accepted glyphs, bucketed for neighbour queries. */
class Placed extends SphereBuckets<Decoration & { v: Vec3 }> {
  /**
   * Is `kind` at `level` far enough from every glyph already placed (but
   * `except`)? `sameDesert` picks the desert glyphs in its own desert.
   */
  fits(lng: number, lat: number, kind: DecorationKind, level: number, sameDesert?: (o: Decoration) => boolean, except?: Decoration): boolean {
    const v = unit(lng, lat);
    for (const o of this.near(v)) if (o !== except && angleDeg(v, o.v) < minSeparationDeg(kind, level, o.kind, o.level, sameDesert?.(o))) return false;
    return true;
  }
}

function variantCount(kind: DecorationKind): number {
  return GLYPHS.filter((g) => g.kind === kind).length;
}

function pickWeighted(weights: Partial<Record<DecorationKind, number>>, rnd: () => number): DecorationKind {
  const entries = Object.entries(weights) as [DecorationKind, number][];
  const total = entries.reduce((s, [, w]) => s + w, 0);
  let r = rnd() * total;
  for (const [k, w] of entries) {
    r -= w;
    if (r <= 0) return k;
  }
  return entries[entries.length - 1][0];
}

// ----------------------------------------------------------------- main ---

async function main(): Promise<void> {
  const globe = await globeRings();
  const land = new RingIndex(globe.land);
  const lakes = new RingIndex(globe.lakes);
  const shores = new ShoreIndex([...globe.land, ...globe.lakes]);
  console.log(`Shore points: ${shores.count.toLocaleString()}`);

  const ne = await naturalEarthRegions();
  const rangesFc = await readJson<FeatureCollection<Polygon | MultiPolygon, { name: string }>>('data/decorations/mountain-ranges.json');
  const mountains = rangesFc.features.map((f) => region(f.geometry, f.properties.name, null));
  const rangeEdges = new ShoreIndex(rangesFc.features.flatMap((f) => ringsOf(f.geometry)));
  const deserts = ne.features
    .filter((f) => f.properties?.FEATURECLA === 'Desert' && !NOT_DESERTS.has(String(f.properties?.NAME)))
    .map((f) => region(f.geometry, String(f.properties?.NAME), null));
  const forestsFc = await readJson<FeatureCollection<Polygon, { name: string; glyphs: Partial<Record<DecorationKind, number>> }>>('data/decorations/forests.json');
  const forests = forestsFc.features.map((f) => region(f.geometry, f.properties.name, f.properties.glyphs));
  const routes = await readJson<FeatureCollection<LineString, { name: string }>>('data/decorations/sea-routes.json');
  console.log(`Regions: ${mountains.length} mountain ranges, ${deserts.length} deserts, ${forests.length} forests; ${routes.features.length} sea routes`);

  const rnd = mulberry32(SEED);
  const placed = new Placed();
  const counts = new Map<string, number>();
  const keep = (d: Decoration) => {
    placed.add({ ...d, v: unit(d.lng, d.lat) });
    counts.set(`${d.level} ${d.kind}`, (counts.get(`${d.level} ${d.kind}`) ?? 0) + 1);
  };
  /** How far a glyph's ink reaches from its anchor at the zoom where its level first appears, km. */
  const footprintKm = (kind: DecorationKind, level: number) => 0.45 * LEVEL_DEG[level] * KM_PER_DEG * FOOTPRINT[kind];
  const coastNeed = (kind: DecorationKind, level: number) => Math.max(MIN_COAST_KM[kind], footprintKm(kind, level));
  const clearOfShore = (lng: number, lat: number, kind: DecorationKind, level: number) => {
    const need = coastNeed(kind, level);
    return shores.distanceKm(lng, lat, need) === Infinity;
  };
  /** Land glyphs keep their footprint clear of the mountain ranges, as of the coast. */
  const clearOfRanges = (lng: number, lat: number, kind: DecorationKind, level: number) =>
    rangeEdges.distanceKm(lng, lat, Math.max(MIN_RANGE_KM, footprintKm(kind, level))) === Infinity;
  const scale = (lo = 0.88, hi = 1.08) => round2(lo + (hi - lo) * rnd());

  // Sea monsters first: fixed spots, checked rather than searched for.
  placed.rebucket(LEVEL_DEG[0] * 4);
  for (const m of MONSTERS) {
    if (land.contains(m.lng, m.lat) || !clearOfShore(m.lng, m.lat, m.kind, m.level)) throw new Error(`${m.kind} at ${m.lng},${m.lat} is too near land`);
    keep({ lng: m.lng, lat: m.lat, kind: m.kind, variant: 0, level: m.level, scale: 1 });
  }

  // Ship stations every ~150 km along each route, facing the way it runs.
  const stations: { lng: number; lat: number; east: boolean }[] = [];
  for (const r of routes.features) {
    const pts = r.geometry.coordinates as [number, number][];
    for (let i = 0; i < pts.length - 1; i++) {
      const km = geoDistance(pts[i], pts[i + 1]) * R_KM;
      const n = Math.max(1, Math.round(km / 150));
      const lerp = geoInterpolate(pts[i], pts[i + 1]);
      for (let k = 0; k < n; k++) {
        const [lng, lat] = lerp(k / n);
        const [lng2] = lerp(Math.min(1, (k + 0.5) / n));
        const dLng = ((lng2 - lng + 540) % 360) - 180;
        stations.push({ lng: round2(lng), lat: round2(lat), east: dLng >= 0 });
      }
    }
  }

  for (let level = 0; level < LEVEL_DEG.length; level++) {
    placed.rebucket(LEVEL_DEG[level] * Math.max(...Object.values(SPACING)));

    if (level < SHIP_LEVELS) {
      for (const s of shuffle(stations.slice(), rnd)) {
        if (land.contains(s.lng, s.lat) || !clearOfShore(s.lng, s.lat, 'ship', level) || !placed.fits(s.lng, s.lat, 'ship', level)) continue;
        // ship-0 and ship-2 sail east (right), ship-1 west.
        const variant = s.east ? (rnd() < 0.5 ? 0 : 2) : 1;
        keep({ lng: s.lng, lat: s.lat, kind: 'ship', variant, level, scale: scale(0.95, 1.05) });
      }
    }

    for (const [lng, lat] of shuffle(jitteredGrid(LEVEL_DEG[level] / 2, rnd), rnd)) {
      let kind: DecorationKind | null = null;
      if (land.contains(lng, lat)) {
        if (lakes.contains(lng, lat) || hit(mountains, lng, lat)) continue;
        if (hit(deserts, lng, lat)) kind = 'desert';
        else {
          const forest = hit(forests, lng, lat);
          if (!forest) continue;
          const weights = { ...forest.props };
          // Palms crowd the coasts and thin out inland.
          if (weights.palm) weights.palm *= shores.distanceKm(lng, lat, 400) === Infinity ? 0.4 : 2.5;
          kind = pickWeighted(weights, rnd);
        }
      } else if (Math.abs(lat) <= RIPPLE_MAX_LAT && rippleField(lng, lat) > RIPPLE_FIELD_MIN) {
        kind = 'ripple';
      }
      if (!kind || !placed.fits(lng, lat, kind, level) || !clearOfShore(lng, lat, kind, level)) continue;
      if (kind !== 'ripple' && !clearOfRanges(lng, lat, kind, level)) continue;
      keep({ lng, lat, kind, variant: Math.floor(rnd() * variantCount(kind)), level, scale: kind === 'ripple' ? scale(0.85, 1.1) : scale() });
    }
  }

  // Small deserts: top each up to a few glyphs at the level shown once its
  // continent fills the screen, closer together within the desert than the
  // spacing would allow. First by showing some of its finer-level glyphs
  // sooner, then, if need be, with new glyphs a fixed distance (not the
  // glyph's footprint) from the coast and the mountains. A desert counts the
  // glyphs of any desert around it too, so the named ergs within the Sahara
  // are left as they are.
  placed.rebucket(LEVEL_DEG[0] * Math.max(...Object.values(SPACING)));
  const topUps: string[] = [];
  for (const d of deserts) {
    const edge = new ShoreIndex(d.rings, 5);
    const near = (g: Decoration) => inRegion(d, g.lng, g.lat) || edge.distanceKm(g.lng, g.lat, DESERT_NEAR_KM) !== Infinity;
    const same = (o: Decoration) => o.kind === 'desert' && inRegion(d, o.lng, o.lat);
    let shown = placed.all.filter((g) => g.kind === 'desert' && g.level <= DESERT_TOPUP_LEVEL && near(g)).length;
    if (shown >= DESERT_MIN_SHOWN) continue;
    let promoted = 0;
    let added = 0;
    const finer = shuffle(
      placed.all.filter((g) => same(g) && g.level > DESERT_TOPUP_LEVEL),
      rnd,
    ).sort((a, b) => a.level - b.level);
    for (const g of finer) {
      if (shown >= DESERT_MIN_SHOWN) break;
      if (!placed.fits(g.lng, g.lat, 'desert', DESERT_TOPUP_LEVEL, same, g)) continue;
      g.level = DESERT_TOPUP_LEVEL;
      shown++;
      promoted++;
    }
    for (const [lng, lat] of shuffle(jitteredGrid(0.2, rnd, d.bbox), rnd)) {
      if (shown >= DESERT_MIN_SHOWN) break;
      if (!inRegion(d, lng, lat) || !land.contains(lng, lat) || lakes.contains(lng, lat) || hit(mountains, lng, lat)) continue;
      if (shores.distanceKm(lng, lat, MIN_COAST_KM.desert) !== Infinity || rangeEdges.distanceKm(lng, lat, MIN_RANGE_KM) !== Infinity) continue;
      if (!placed.fits(lng, lat, 'desert', DESERT_TOPUP_LEVEL, same)) continue;
      keep({ lng, lat, kind: 'desert', variant: Math.floor(rnd() * variantCount('desert')), level: DESERT_TOPUP_LEVEL, scale: scale() });
      shown++;
      added++;
    }
    topUps.push(`${d.name} ${promoted} shown sooner, ${added} added${shown < DESERT_MIN_SHOWN ? ` (only ${shown} fit)` : ''}`);
  }
  console.log(`Small deserts topped up: ${topUps.join('; ') || 'none'}`);

  const list: Decoration[] = placed.all.map(({ v: _v, ...d }) => d);
  const about =
    'Map decoration glyphs for the globe, placed by scripts/build-decorations.ts (deterministic; rerun with npm run build:decorations). Format: src/map/decorations.ts.';
  const json = JSON.stringify(encodeDecorations(list, about));
  await writeFile(OUT, `${json}\n`);

  const kinds = [...new Set(list.map((d) => d.kind))];
  console.log(`\nGlyphs by level:`);
  for (let level = 0; level < LEVEL_DEG.length; level++) {
    console.log(`  ${level} (${LEVEL_DEG[level]}°): ` + kinds.map((k) => `${k} ${counts.get(`${level} ${k}`) ?? 0}`).join(', '));
  }
  console.log(`\nWrote ${list.length.toLocaleString()} glyphs to src/data/decorations.json (${(json.length / 1024).toFixed(0)} KB)`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
