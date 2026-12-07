/**
 * Places the mountain ranges: works out each range's spine and where every
 * peak along it, and every filler peak across it, sits on the globe.
 *
 *   npm run build:mountains        (then npm run build:decorations, which
 *                                   keeps other land glyphs off the ranges)
 *
 * Output (committed, so `npm run build` never needs the network):
 *
 *   src/data/mountains.json              every peak: lat, lng, variant,
 *                                        level of detail, scale, and whether
 *                                        it is a filler; format in
 *                                        src/map/mountains.ts
 *   data/decorations/mountain-ranges.json  the range outlines used, with
 *                                        their spines, for the tests and for
 *                                        build:decorations
 *
 * Inputs:
 *   - src/data/globe.topo.json: the globe's own land and lakes.
 *   - Natural Earth 1:50m geography region polygons, "Range/mtn" class
 *     (v5.1.2, downloaded once into .cache/natural-earth/).
 *   - data/decorations/mountains-hand-drawn.json: rough outlines of major
 *     ranges Natural Earth leaves out.
 *
 * Method, for each polygon of each range:
 *
 *   1. Spine. The polygon, less sea and lakes, is rasterised on a 0.03° grid
 *      in a local azimuthal projection, and its distance transform taken
 *      (each cell's distance to the range's edge or the coast). The spine is
 *      a simplified medial axis: the two cells furthest apart within the
 *      polygon are found by a double sweep, and joined by the cheapest path
 *      whose cost per step grows as the path nears an edge, so it runs down
 *      the middle of the range. Long side arms (a cell more than
 *      BRANCH_MIN_DEG from the spine) get a branch the same way. Each line is
 *      trimmed at the tips and smoothed.
 *   2. Peaks along the spine, level by level. Level 0 spaces at least a few
 *      principal summits evenly along each spine (minSpinePeaks: four for a
 *      major range), so even short ranges read as chains on a whole globe,
 *      though peaks of other ranges keep the level's full spacing from them
 *      (the greater ranges are placed first); each finer level fills
 *      the gaps at its own spacing (MOUNTAIN_LEVEL_DEG), with a little
 *      jitter along and across the line.
 *   3. Filler peaks, from FILLER_FROM_LEVEL: Poisson-disc darts across the
 *      polygon, smaller and fainter, filling out its width.
 *
 * Every peak stands on land, outside lakes and a little in from the coast,
 * inside its range's outline, and keeps a fraction of its level's spacing
 * from every peak already placed (which also stops ranges that overlap, such
 * as the Andes and its cordilleras, from doubling up).
 */
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { FeatureCollection, MultiPolygon, Polygon } from 'geojson';
import { geoDistance } from 'd3-geo';
import { mulberry32 } from '../src/game/schedule.ts';
import { GLYPHS } from '../src/map/glyphs.ts';
import { FILLER_FROM_LEVEL, MOUNTAIN_LEVEL_DEG, encodeMountains, minSpinePeaks, type Peak } from '../src/map/mountains.ts';
import {
  KM_PER_DEG,
  RAD,
  ROOT,
  RowIndex,
  ShoreIndex,
  SphereBuckets,
  angleDeg,
  globeRings,
  inRegion,
  jitteredGrid,
  lngLatOf,
  naturalEarthRegions,
  readJson,
  region,
  round2,
  shuffle,
  unit,
  type Region,
  type Ring,
  type Vec3,
} from './lib/sphere.ts';

const OUT = resolve(ROOT, 'src/data/mountains.json');
const RANGES_OUT = resolve(ROOT, 'data/decorations/mountain-ranges.json');
const SEED = 1786; // the year Mont Blanc was first climbed

/** Raster cell for finding spines, degrees of arc (about 3.3 km). */
const GRID_DEG = 0.03;
/** A part of a range smaller than this (in cells) is too small to bother with. */
const MIN_CELLS = 12;
/** A side arm further than this from the spine (degrees) gets a branch of its own. */
const BRANCH_MIN_DEG = 1.8;
const MAX_BRANCHES = 3;
/** Spines are smoothed over about this length either side, degrees. */
const SMOOTH_DEG = 0.25;
/** Peaks keep this far from the coast (or a lake shore), km; fillers further at coarse levels. */
const SPINE_COAST_KM = 10;
const FILLER_COAST_KM = 12;
/** How close two peaks may stand, as a fraction of the newer one's level spacing. */
const SPINE_SEPARATION = 0.72;
const FILLER_SEPARATION = 1;
/** Filler peaks shrink from this scale beside the spine to FILLER_SCALE_EDGE this far (degrees) from it. */
const FILLER_SCALE_NEAR = 0.8;
const FILLER_SCALE_EDGE = 0.58;
const FILLER_SCALE_FALLOFF_DEG = 1.2;
/** Jitter of a spine peak, as a fraction of its spacing: along the spine, and across it. */
const JITTER_ALONG = 0.12;
const JITTER_ACROSS = 0.1;

type LngLat = [number, number];

interface Range {
  name: string;
  source: 'Natural Earth' | 'hand-drawn';
  /** Natural Earth scale rank: 1 for the greatest ranges. */
  rank: number;
  geometry: Polygon | MultiPolygon;
  /** The whole outline, every part, for "is this peak in its range?". */
  region: Region<null>;
  spines: Spine[];
}

interface Spine {
  range: Range;
  branch: boolean;
  pts: LngLat[];
  vs: Vec3[];
  /** Arc length to each point, degrees. */
  cum: number[];
  length: number;
  /** Arc positions of the peaks placed on it so far. */
  taken: number[];
}

/** A peak placed, with the spine it stands on (null for a filler). */
type Placed = Peak & { v: Vec3; spine: Spine | null };

// ------------------------------------------------------------ the raster ---

/** A local azimuthal equidistant projection about `c`, in degrees of arc. */
function localFrame(c: Vec3) {
  const ref: Vec3 = Math.abs(c[2]) > 0.999 ? [1, 0, 0] : [0, 0, 1];
  // east = ref × c, north = c × east
  let e: Vec3 = [ref[1] * c[2] - ref[2] * c[1], ref[2] * c[0] - ref[0] * c[2], ref[0] * c[1] - ref[1] * c[0]];
  const el = Math.hypot(...e);
  e = [e[0] / el, e[1] / el, e[2] / el];
  const n: Vec3 = [c[1] * e[2] - c[2] * e[1], c[2] * e[0] - c[0] * e[2], c[0] * e[1] - c[1] * e[0]];
  return {
    forward(v: Vec3): [number, number] {
      const cosr = v[0] * c[0] + v[1] * c[1] + v[2] * c[2];
      const r = Math.acos(Math.max(-1, Math.min(1, cosr)));
      const tx = v[0] * e[0] + v[1] * e[1] + v[2] * e[2];
      const ty = v[0] * n[0] + v[1] * n[1] + v[2] * n[2];
      const t = Math.hypot(tx, ty) || 1;
      return [((r * tx) / t) / RAD, ((r * ty) / t) / RAD];
    },
    inverse(x: number, y: number): Vec3 {
      const d = Math.hypot(x, y);
      if (d === 0) return c;
      const r = d * RAD;
      const s = Math.sin(r) / d;
      const k = Math.cos(r);
      return [k * c[0] + s * (x * e[0] + y * n[0]), k * c[1] + s * (x * e[1] + y * n[1]), k * c[2] + s * (x * e[2] + y * n[2])];
    },
  };
}

/** A binary min-heap of grid cells keyed by cost. */
class Heap {
  private keys: number[] = [];
  private ids: number[] = [];
  get size() {
    return this.ids.length;
  }
  push(id: number, key: number): void {
    const k = this.keys;
    const d = this.ids;
    let i = d.length;
    k.push(key);
    d.push(id);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p] <= key) break;
      k[i] = k[p];
      d[i] = d[p];
      i = p;
    }
    k[i] = key;
    d[i] = id;
  }
  pop(): [number, number] {
    const k = this.keys;
    const d = this.ids;
    const top: [number, number] = [d[0], k[0]];
    const lastK = k.pop() as number;
    const lastD = d.pop() as number;
    const n = d.length;
    if (n > 0) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && k[c + 1] < k[c]) c++;
        if (k[c] >= lastK) break;
        k[i] = k[c];
        d[i] = d[c];
        i = c;
      }
      k[i] = lastK;
      d[i] = lastD;
    }
    return top;
  }
}

const STEPS: [number, number, number][] = [
  [1, 0, 1],
  [-1, 0, 1],
  [0, 1, 1],
  [0, -1, 1],
  [1, 1, Math.SQRT2],
  [1, -1, Math.SQRT2],
  [-1, 1, Math.SQRT2],
  [-1, -1, Math.SQRT2],
];

/**
 * Cheapest paths over the masked grid from `sources`. With `dt` given, a step
 * into a cell costs its length × (dtMax / dt)², so paths keep to the middle;
 * without, cost is plain distance (geodesic within the mask).
 */
function dijkstra(nx: number, ny: number, mask: Uint8Array, sources: number[], dt?: Float32Array, dtMax = 1): { dist: Float64Array; prev: Int32Array } {
  const dist = new Float64Array(nx * ny).fill(Infinity);
  const prev = new Int32Array(nx * ny).fill(-1);
  const heap = new Heap();
  for (const s of sources) {
    dist[s] = 0;
    heap.push(s, 0);
  }
  while (heap.size) {
    const [id, d] = heap.pop();
    if (d > dist[id]) continue;
    const x = id % nx;
    const y = (id - x) / nx;
    for (const [dx, dy, len] of STEPS) {
      const X = x + dx;
      const Y = y + dy;
      if (X < 0 || Y < 0 || X >= nx || Y >= ny) continue;
      const j = Y * nx + X;
      if (!mask[j]) continue;
      const w = dt ? len * (dtMax / dt[j]) ** 2 : len;
      const nd = d + w;
      if (nd < dist[j]) {
        dist[j] = nd;
        prev[j] = id;
        heap.push(j, nd);
      }
    }
  }
  return { dist, prev };
}

/** The cell of `cells` with the greatest finite `dist`. */
function farthest(cells: number[], dist: Float64Array): number {
  let best = cells[0];
  for (const c of cells) if (dist[c] !== Infinity && dist[c] > dist[best]) best = c;
  return best;
}

/** Spines of one polygon of a range (outer ring and holes). */
function spinesOfPolygon(rings: Ring[], range: Range, land: RowIndex, lakes: RowIndex): Spine[] {
  // Centre the projection on the polygon.
  const sum: Vec3 = [0, 0, 0];
  for (const [lng, lat] of rings[0]) {
    const u = unit(lng, lat);
    sum[0] += u[0];
    sum[1] += u[1];
    sum[2] += u[2];
  }
  const len = Math.hypot(...sum);
  const frame = localFrame([sum[0] / len, sum[1] / len, sum[2] / len]);
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const [lng, lat] of rings[0]) {
    const [x, y] = frame.forward(unit(lng, lat));
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  }
  x0 -= 2 * GRID_DEG;
  y0 -= 2 * GRID_DEG;
  const nx = Math.ceil((x1 + 2 * GRID_DEG - x0) / GRID_DEG);
  const ny = Math.ceil((y1 + 2 * GRID_DEG - y0) / GRID_DEG);
  const poly = new RowIndex(rings);
  const at = (i: number): LngLat => {
    const x = i % nx;
    const y = (i - x) / nx;
    return lngLatOf(frame.inverse(x0 + (x + 0.5) * GRID_DEG, y0 + (y + 0.5) * GRID_DEG));
  };

  // The range less sea and lakes.
  const mask = new Uint8Array(nx * ny);
  for (let i = 0; i < nx * ny; i++) {
    const [lng, lat] = at(i);
    if (poly.contains(lng, lat) && land.contains(lng, lat) && !lakes.contains(lng, lat)) mask[i] = 1;
  }

  // Distance transform (chamfer 1, √2), in cells, to the nearest cell outside.
  const dt = new Float32Array(nx * ny);
  for (let i = 0; i < nx * ny; i++) dt[i] = mask[i] ? 1e9 : 0;
  const relax = (i: number, X: number, Y: number, w: number) => {
    if (X < 0 || Y < 0 || X >= nx || Y >= ny) {
      dt[i] = Math.min(dt[i], w);
      return;
    }
    dt[i] = Math.min(dt[i], dt[Y * nx + X] + w);
  };
  for (let y = 0; y < ny; y++)
    for (let x = 0; x < nx; x++) {
      const i = y * nx + x;
      if (!mask[i]) continue;
      relax(i, x - 1, y, 1);
      relax(i, x, y - 1, 1);
      relax(i, x - 1, y - 1, Math.SQRT2);
      relax(i, x + 1, y - 1, Math.SQRT2);
    }
  for (let y = ny - 1; y >= 0; y--)
    for (let x = nx - 1; x >= 0; x--) {
      const i = y * nx + x;
      if (!mask[i]) continue;
      relax(i, x + 1, y, 1);
      relax(i, x, y + 1, 1);
      relax(i, x + 1, y + 1, Math.SQRT2);
      relax(i, x - 1, y + 1, Math.SQRT2);
    }

  // Connected pieces (8-neighbour), each with spines of its own.
  const label = new Int32Array(nx * ny).fill(-1);
  const spines: Spine[] = [];
  for (let start = 0; start < nx * ny; start++) {
    if (!mask[start] || label[start] >= 0) continue;
    const cells: number[] = [start];
    label[start] = start;
    for (let k = 0; k < cells.length; k++) {
      const id = cells[k];
      const x = id % nx;
      const y = (id - x) / nx;
      for (const [dx, dy] of STEPS) {
        const X = x + dx;
        const Y = y + dy;
        if (X < 0 || Y < 0 || X >= nx || Y >= ny) continue;
        const j = Y * nx + X;
        if (mask[j] && label[j] < 0) {
          label[j] = start;
          cells.push(j);
        }
      }
    }
    if (cells.length < MIN_CELLS) continue;
    let dtMax = 0;
    let core = cells[0];
    for (const c of cells)
      if (dt[c] > dtMax) {
        dtMax = dt[c];
        core = c;
      }

    // Main spine: a double sweep for the ends, then the middle-seeking path.
    const a = farthest(cells, dijkstra(nx, ny, mask, [core]).dist);
    const b = farthest(cells, dijkstra(nx, ny, mask, [a]).dist);
    const pathOf = (prev: Int32Array, from: number): number[] => {
      const out: number[] = [];
      for (let c = from; c >= 0; c = prev[c]) out.push(c);
      return out;
    };
    const trimEnd = (path: number[]): number[] => {
      const keep = Math.min(0.5 * dtMax, 3);
      let j = path.length;
      while (j > 1 && dt[path[j - 1]] < keep) j--;
      return path.slice(0, j);
    };
    const trimBoth = (path: number[]) => trimEnd(trimEnd(path).reverse()).reverse();
    const toSpine = (path: number[], branch: boolean): Spine | null => {
      if (!path.length) return null;
      // Smooth in the plane, the window shrinking towards the ends so they stay put.
      const xy = path.map((c) => {
        const x = c % nx;
        const y = (c - x) / nx;
        return [x0 + (x + 0.5) * GRID_DEG, y0 + (y + 0.5) * GRID_DEG];
      });
      const k = Math.round(SMOOTH_DEG / GRID_DEG);
      const smooth: [number, number][] = [];
      for (let i = 0; i < xy.length; i += 3) {
        const w = Math.min(k, i, xy.length - 1 - i);
        let sx = 0;
        let sy = 0;
        for (let j = i - w; j <= i + w; j++) {
          sx += xy[j][0];
          sy += xy[j][1];
        }
        smooth.push([sx / (2 * w + 1), sy / (2 * w + 1)]);
      }
      const last = xy[xy.length - 1];
      if (xy.length > 1 && (xy.length - 1) % 3 !== 0) smooth.push([last[0], last[1]]);
      const pts = smooth.map(([x, y]) => lngLatOf(frame.inverse(x, y)).map(round2) as LngLat);
      return makeSpine(range, pts, branch);
    };
    const onSpine = trimBoth(pathOf(dijkstra(nx, ny, mask, [a], dt, dtMax).prev, b));
    const main = toSpine(onSpine, false);
    if (!main) continue;
    spines.push(main);

    // Branches into long side arms.
    for (let n = 0; n < MAX_BRANCHES && onSpine.length; n++) {
      const reach = dijkstra(nx, ny, mask, onSpine);
      const f = farthest(cells, reach.dist);
      if (reach.dist[f] * GRID_DEG < BRANCH_MIN_DEG) break;
      const arm = trimEnd(pathOf(dijkstra(nx, ny, mask, onSpine, dt, dtMax).prev, f).reverse());
      const spine = toSpine(arm, true);
      if (!spine || spine.length < BRANCH_MIN_DEG * 0.6) break;
      spines.push(spine);
      onSpine.push(...arm);
    }
  }
  return spines;
}

/** Planar area of a ring, square degrees. */
function ringArea(ring: Ring): number {
  let a = 0;
  for (let i = 0; i < ring.length - 1; i++) a += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
  return Math.abs(a / 2);
}

/** A range's polygons with coordinates rounded to 0.01°, less any sliver too small to hold a peak (which rounding could turn inside out). */
function roundedParts(g: Polygon | MultiPolygon): Ring[][] {
  const parts = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
  return parts.filter((poly) => ringArea(poly[0]) >= MIN_CELLS * GRID_DEG * GRID_DEG).map((poly) => poly.map((ring) => ring.map(([x, y]) => [round2(x), round2(y)])));
}

function makeSpine(range: Range, pts: LngLat[], branch: boolean): Spine {
  const vs = pts.map(([lng, lat]) => unit(lng, lat));
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + geoDistance(pts[i - 1], pts[i]) / RAD);
  return { range, branch, pts, vs, cum, length: cum[cum.length - 1], taken: [] };
}

/** The point at arc length `t` along a spine, with its unit tangent. */
function pointAt(s: Spine, t: number): { v: Vec3; tangent: Vec3 } {
  if (s.pts.length === 1) return { v: s.vs[0], tangent: [0, 0, 0] };
  let i = 1;
  while (i < s.cum.length - 1 && s.cum[i] < t) i++;
  const a = s.vs[i - 1];
  const b = s.vs[i];
  const seg = s.cum[i] - s.cum[i - 1] || 1;
  const u = Math.max(0, Math.min(1, (t - s.cum[i - 1]) / seg));
  const v = norm([a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u]);
  const tangent = norm([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
  return { v, tangent };
}

function norm(v: Vec3): Vec3 {
  const l = Math.hypot(...v) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

/** `v` moved `deg` degrees towards the unit tangent direction `dir`. */
function offset(v: Vec3, dir: Vec3, deg: number): Vec3 {
  const r = deg * RAD;
  return norm([v[0] * Math.cos(r) + dir[0] * Math.sin(r), v[1] * Math.cos(r) + dir[1] * Math.sin(r), v[2] * Math.cos(r) + dir[2] * Math.sin(r)]);
}

// ----------------------------------------------------------------- main ---

async function main(): Promise<void> {
  const globe = await globeRings();
  const land = new RowIndex(globe.land);
  const lakes = new RowIndex(globe.lakes);
  const shores = new ShoreIndex([...globe.land, ...globe.lakes]);

  const ne = await naturalEarthRegions();
  const hand = await readJson<FeatureCollection<Polygon | MultiPolygon, { name: string; note: string; replaces?: string }>>('data/decorations/mountains-hand-drawn.json');
  const replaced = new Set(hand.features.flatMap((f) => (f.properties.replaces ? [f.properties.replaces] : [])));
  const ranges: Range[] = [
    ...ne.features
      .filter((f) => f.properties?.FEATURECLA === 'Range/mtn' && !replaced.has(String(f.properties?.NAME)))
      .map((f) => ({ name: String(f.properties?.NAME).replace(/\s+/g, ' '), source: 'Natural Earth' as const, rank: Number(f.properties?.SCALERANK), geometry: f.geometry })),
    ...hand.features.map((f) => ({ name: f.properties.name, source: 'hand-drawn' as const, rank: 2, geometry: f.geometry })),
  ].map((r) => ({ ...r, region: region(r.geometry, r.name, null), spines: [] }));

  console.time('spines');
  for (const r of ranges) {
    const polys = r.geometry.type === 'Polygon' ? [r.geometry.coordinates] : r.geometry.coordinates;
    for (const rings of polys) r.spines.push(...spinesOfPolygon(rings, r, land, lakes));
  }
  console.timeEnd('spines');
  const spines = ranges
    .flatMap((r) => r.spines)
    .sort((a, b) => Number(a.branch) - Number(b.branch) || a.range.rank - b.range.rank || b.length - a.length);
  console.log(`${ranges.length} ranges, ${spines.length} spines (${spines.filter((s) => s.branch).length} branches), ${spines.reduce((s, x) => s + x.length, 0).toFixed(0)}° of spine`);

  const rnd = mulberry32(SEED);
  const r = (a: number, b: number) => a + (b - a) * rnd();
  const variants = GLYPHS.filter((g) => g.kind === 'mountain').length;
  const placed = new SphereBuckets<Placed>();
  const ok = (v: Vec3, range: Range, coastKm: number) => {
    const [lng, lat] = lngLatOf(v);
    return inRegion(range.region, lng, lat) && land.contains(lng, lat) && !lakes.contains(lng, lat) && shores.distanceKm(lng, lat, coastKm) === Infinity;
  };
  /**
   * Is `v` far enough from every peak: `sep` degrees from those on `spine`,
   * `sepOther` from the rest? Returns the nearest peak's variant, or false if
   * too close.
   */
  const room = (v: Vec3, sep: number, sepOther = sep, spine: Spine | null = null): number | false => {
    let nearest = Infinity;
    let variant = -1;
    for (const q of placed.near(v)) {
      const d = angleDeg(v, q.v);
      if (d < (spine && q.spine === spine ? sep : sepOther)) return false;
      if (d < nearest) {
        nearest = d;
        variant = q.variant;
      }
    }
    return variant;
  };
  /** A random variant, not the same as its nearest neighbour's. */
  const pickVariant = (avoid: number) => {
    if (avoid < 0) return Math.floor(rnd() * variants);
    const v = Math.floor(rnd() * (variants - 1));
    return v >= avoid ? v + 1 : v;
  };
  const keep = (v: Vec3, level: number, scale: number, spine: Spine | null, avoid: number) => {
    const [lng, lat] = lngLatOf(v);
    placed.add({ lat: round2(lat), lng: round2(lng), variant: pickVariant(avoid), level, scale: round2(scale), filler: !spine, v, spine });
  };
  const spineScale = (level: number, branch: boolean) =>
    (level === 0 ? r(1.12, 1.24) : level <= 2 ? r(1.02, 1.14) : r(0.94, 1.06)) * (branch ? 0.94 : 1);
  /** Angle from `v` to the nearest point of a range's spines, degrees. */
  const fromSpine = (v: Vec3, range: Range) => {
    let best = -1;
    for (const sp of range.spines) for (const q of sp.vs) best = Math.max(best, v[0] * q[0] + v[1] * q[1] + v[2] * q[2]);
    return Math.acos(Math.min(1, best)) / RAD;
  };
  const fillerScale = (v: Vec3, range: Range) =>
    FILLER_SCALE_NEAR - (FILLER_SCALE_NEAR - FILLER_SCALE_EDGE) * Math.min(1, fromSpine(v, range) / FILLER_SCALE_FALLOFF_DEG) + r(-0.04, 0.04);

  for (let level = 0; level < MOUNTAIN_LEVEL_DEG.length; level++) {
    const s = MOUNTAIN_LEVEL_DEG[level];
    placed.rebucket(1.5 * s);

    for (const spine of spines) {
      const first = spine.branch ? 1 : 0;
      if (level < first) continue;
      const L = spine.length;
      // Where this level wants peaks along the spine, and how far apart they are.
      let at: number[];
      let gap = s;
      if (level === first || !spine.taken.length) {
        const n = Math.max(1, Math.round(L / s), level === 0 ? minSpinePeaks(L, spine.range.rank) : 1);
        gap = L / n || s;
        at = Array.from({ length: n }, (_, i) => (i + 0.5) * gap);
      } else {
        const t = spine.taken.slice().sort((x, y) => x - y);
        at = [];
        for (let i = 1; i < t.length; i++) {
          const g = t[i] - t[i - 1];
          const k = Math.round(g / s) - 1;
          for (let j = 1; j <= k; j++) at.push(t[i - 1] + (g * j) / (k + 1));
        }
        for (let j = 1; t[0] - j * s >= 0.35 * s; j++) at.push(t[0] - j * s);
        const end = t[t.length - 1];
        for (let j = 1; end + j * s <= L - 0.35 * s; j++) at.push(end + j * s);
      }
      for (const t0 of at) {
        const t = Math.max(0, Math.min(L, t0 + r(-JITTER_ALONG, JITTER_ALONG) * gap));
        const { v, tangent } = pointAt(spine, t);
        // Across the spine: the tangent turned a quarter about the point.
        const across = norm([v[1] * tangent[2] - v[2] * tangent[1], v[2] * tangent[0] - v[0] * tangent[2], v[0] * tangent[1] - v[1] * tangent[0]]);
        // Its neighbours on the spine may be closer than the level's spacing (a short range's summits), other peaks not.
        const sep = SPINE_SEPARATION * Math.min(gap, s);
        for (const cand of [offset(v, across, r(-JITTER_ACROSS, JITTER_ACROSS) * gap), v]) {
          if (!ok(cand, spine.range, SPINE_COAST_KM)) continue;
          const near = room(cand, sep, SPINE_SEPARATION * s, spine);
          if (near === false) break;
          keep(cand, level, spineScale(level, spine.branch), spine, near);
          spine.taken.push(t);
          break;
        }
      }
    }

    if (level >= FILLER_FROM_LEVEL) {
      const sep = FILLER_SEPARATION * s;
      const coastKm = Math.max(FILLER_COAST_KM, 0.3 * s * KM_PER_DEG);
      for (const range of ranges.slice().sort((a, b) => a.rank - b.rank)) {
        for (const [lng, lat] of shuffle(jitteredGrid(s / 2, rnd, range.region.bbox), rnd)) {
          const v = unit(lng, lat);
          if (!ok(v, range, coastKm)) continue;
          const near = room(v, sep);
          if (near === false) continue;
          keep(v, level, fillerScale(v, range), null, near);
        }
      }
    }
  }

  // -------------------------------------------------------------- output ---
  const peaks: Peak[] = placed.all.map(({ v: _v, spine: _s, ...p }) => p);
  const about =
    'Mountain peaks for the globe, placed along each range’s spine (and filling out its width) by scripts/build-mountains.ts (deterministic; rerun with npm run build:mountains). Format: src/map/mountains.ts.';
  const json = JSON.stringify(encodeMountains(peaks, about));
  await writeFile(OUT, `${json}\n`);

  const out = {
    type: 'FeatureCollection',
    about:
      'The mountain range outlines the globe’s peaks are placed in, with their spines. Generated by scripts/build-mountains.ts from Natural Earth 1:50m "Range/mtn" regions and data/decorations/mountains-hand-drawn.json; read by the tests and by scripts/build-decorations.ts (which keeps other land glyphs off the ranges). Do not edit: rerun npm run build:mountains.',
    features: ranges.map((rg) => ({
      type: 'Feature',
      properties: { name: rg.name, source: rg.source, rank: rg.rank, spines: rg.spines.map((sp) => sp.pts) },
      geometry: { type: 'MultiPolygon', coordinates: roundedParts(rg.geometry) },
    })),
  };
  await writeFile(RANGES_OUT, `{\n  "type": "FeatureCollection",\n  "about": ${JSON.stringify(out.about)},\n  "features": [\n${out.features.map((f) => `    ${JSON.stringify(f)}`).join(',\n')}\n  ]\n}\n`);

  // Report.
  const byLevel = MOUNTAIN_LEVEL_DEG.map((_, l) => peaks.filter((p) => p.level === l));
  console.log('\nPeaks by level (spine + filler):');
  byLevel.forEach((list, l) => console.log(`  ${l} (${MOUNTAIN_LEVEL_DEG[l]}°): ${list.filter((p) => !p.filler).length} + ${list.filter((p) => p.filler).length}`));
  const counts = ranges
    .map((rg) => {
      const inside = peaks.filter((p) => inRegion(rg.region, p.lng, p.lat));
      const cumulative = MOUNTAIN_LEVEL_DEG.map((_, l) => inside.filter((p) => p.level <= l).length);
      return `  ${rg.name.padEnd(28)} spine ${rg.spines
        .filter((x) => !x.branch)
        .reduce((s, x) => s + x.length, 0)
        .toFixed(1)
        .padStart(5)}°  peaks up to each level: ${cumulative.join(' ')}`;
    })
    .join('\n');
  console.log(`\nBy range:\n${counts}`);
  console.log(`\nWrote ${peaks.length.toLocaleString()} peaks to src/data/mountains.json (${(json.length / 1024).toFixed(0)} KB) and ${ranges.length} ranges to data/decorations/mountain-ranges.json`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
