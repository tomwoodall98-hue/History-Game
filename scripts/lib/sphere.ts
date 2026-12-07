/**
 * Geometry helpers shared by the decoration builds (scripts/build-decorations.ts
 * and scripts/build-mountains.ts): point-in-polygon and distance-to-shore
 * indexes over longitude/latitude rings, and the Natural Earth region
 * polygons both builds read.
 */
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FeatureCollection, MultiPolygon, Polygon, Position } from 'geojson';
import { geoDistance, geoInterpolate } from 'd3-geo';
import { feature } from 'topojson-client';
import type { Topology } from 'topojson-specification';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const CACHE = resolve(ROOT, '.cache/natural-earth');
const REGIONS = 'ne_50m_geography_regions_polys';
const NE_URL = `https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson/${REGIONS}.geojson`;

export const R_KM = 6371;
export const KM_PER_DEG = (Math.PI / 180) * R_KM;
export const RAD = Math.PI / 180;

export type Ring = Position[];
export type Vec3 = [number, number, number];

export const round2 = (v: number) => Math.round(v * 100) / 100;

export function unit(lng: number, lat: number): Vec3 {
  const l = lng * RAD;
  const p = lat * RAD;
  return [Math.cos(p) * Math.cos(l), Math.cos(p) * Math.sin(l), Math.sin(p)];
}

export function lngLatOf([x, y, z]: Vec3): [number, number] {
  return [Math.atan2(y, x) / RAD, Math.asin(Math.max(-1, Math.min(1, z))) / RAD];
}

/** Angle between two unit vectors, degrees. */
export function angleDeg(a: Vec3, b: Vec3): number {
  return Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))) / RAD;
}

export function ringsOf(geometry: Polygon | MultiPolygon): Ring[] {
  return geometry.type === 'Polygon' ? geometry.coordinates : geometry.coordinates.flat();
}

/**
 * Point-in-polygon over many rings by the even-odd rule in plain lng/lat,
 * as the validator and the globe's fill treat land. Edges are bucketed by
 * latitude band so a test only looks at the edges near the point.
 */
export class RingIndex {
  private readonly bands = new Map<number, number[]>();
  private readonly edges: number[] = [];
  private static readonly BAND = 0.25;

  constructor(rings: Ring[]) {
    for (const ring of rings) {
      for (let i = 0; i < ring.length - 1; i++) {
        const [x0, y0] = ring[i];
        const [x1, y1] = ring[i + 1];
        if (y0 === y1) continue;
        const e = this.edges.length / 4;
        this.edges.push(x0, y0, x1, y1);
        const b0 = Math.floor(Math.min(y0, y1) / RingIndex.BAND);
        const b1 = Math.floor(Math.max(y0, y1) / RingIndex.BAND);
        for (let b = b0; b <= b1; b++) {
          const list = this.bands.get(b);
          if (list) list.push(e);
          else this.bands.set(b, [e]);
        }
      }
    }
  }

  contains(lng: number, lat: number): boolean {
    const list = this.bands.get(Math.floor(lat / RingIndex.BAND));
    if (!list) return false;
    let inside = false;
    const E = this.edges;
    for (const e of list) {
      const x0 = E[e * 4];
      const y0 = E[e * 4 + 1];
      const x1 = E[e * 4 + 2];
      const y1 = E[e * 4 + 3];
      if (y0 > lat !== y1 > lat && lng < x0 + ((lat - y0) * (x1 - x0)) / (y1 - y0)) inside = !inside;
    }
    return inside;
  }
}

/**
 * The same even-odd test, for many points: each latitude (snapped to a
 * 1/200° row) is cut once into the sorted longitudes where it crosses an
 * edge, and a point is inside if an odd number of them lie east of it.
 */
export class RowIndex {
  private readonly rows = new Map<number, Float64Array>();

  constructor(private readonly rings: Ring[]) {}

  private row(key: number): Float64Array {
    let xs = this.rows.get(key);
    if (xs) return xs;
    const lat = key / 200;
    const out: number[] = [];
    for (const ring of this.rings) {
      for (let i = 0; i < ring.length - 1; i++) {
        const [x0, y0] = ring[i];
        const [x1, y1] = ring[i + 1];
        if (y0 > lat !== y1 > lat) out.push(x0 + ((lat - y0) * (x1 - x0)) / (y1 - y0));
      }
    }
    xs = Float64Array.from(out).sort();
    this.rows.set(key, xs);
    return xs;
  }

  contains(lng: number, lat: number): boolean {
    const xs = this.row(Math.round(lat * 200));
    // Count crossings east of the point: binary search for the first one.
    let lo = 0;
    let hi = xs.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (xs[mid] <= lng) lo = mid + 1;
      else hi = mid;
    }
    return (xs.length - lo) % 2 === 1;
  }
}

/** A region polygon with its bounding box, tested on its own (regions may overlap). */
export interface Region<P = Record<string, never>> {
  name: string;
  bbox: [number, number, number, number];
  index: RingIndex;
  rings: Ring[];
  props: P;
}

export function bboxOf(rings: Ring[]): [number, number, number, number] {
  let w = Infinity;
  let s = Infinity;
  let e = -Infinity;
  let n = -Infinity;
  for (const r of rings)
    for (const [x, y] of r) {
      w = Math.min(w, x);
      e = Math.max(e, x);
      s = Math.min(s, y);
      n = Math.max(n, y);
    }
  return [w, s, e, n];
}

export function region<P>(geometry: Polygon | MultiPolygon, name: string, props: P): Region<P> {
  const rings = ringsOf(geometry);
  return { name, bbox: bboxOf(rings), index: new RingIndex(rings), rings, props };
}

export const inRegion = (r: Region<unknown>, lng: number, lat: number) =>
  lng >= r.bbox[0] && lng <= r.bbox[2] && lat >= r.bbox[1] && lat <= r.bbox[3] && r.index.contains(lng, lat);

export const hit = <P>(regions: Region<P>[], lng: number, lat: number) => regions.find((r) => inRegion(r, lng, lat));

/**
 * The edges of some rings (coasts and lake shores, or the edges of regions)
 * as points every few km, bucketed by 1° cell, for "how far to the nearest
 * edge?" queries.
 */
export class ShoreIndex {
  private readonly cells = new Map<number, number[]>();
  count = 0;

  constructor(rings: Ring[], stepKm = 8) {
    for (const ring of rings) {
      for (let i = 0; i < ring.length - 1; i++) {
        const a = ring[i];
        const b = ring[i + 1];
        // Natural Earth cuts land along the antimeridian and the South Pole: not real shores.
        if (Math.abs(a[0]) > 179.99 && Math.abs(b[0]) > 179.99 && Math.sign(a[0]) === Math.sign(b[0])) continue;
        if (a[1] < -89.9 && b[1] < -89.9) continue;
        const km = geoDistance(a as [number, number], b as [number, number]) * R_KM;
        const n = Math.max(1, Math.ceil(km / stepKm));
        const lerp = geoInterpolate(a as [number, number], b as [number, number]);
        for (let k = 0; k < n; k++) this.add(lerp(k / n) as [number, number]);
      }
    }
  }

  private add([lng, lat]: [number, number]): void {
    const key = this.key(Math.floor(lat), Math.floor(lng));
    const [x, y, z] = unit(lng, lat);
    const list = this.cells.get(key);
    if (list) list.push(x, y, z);
    else this.cells.set(key, [x, y, z]);
    this.count++;
  }

  private key(row: number, col: number): number {
    return (row + 90) * 360 + ((((col + 180) % 360) + 360) % 360);
  }

  /** Distance to the nearest edge point, km, or Infinity if none is within `limitKm`. */
  distanceKm(lng: number, lat: number, limitKm: number): number {
    const [x, y, z] = unit(lng, lat);
    const dLat = limitKm / KM_PER_DEG + 1;
    const r0 = Math.max(-90, Math.floor(lat - dLat));
    const r1 = Math.min(89, Math.floor(lat + dLat));
    const maxAbs = Math.min(89.9, Math.max(Math.abs(r0), Math.abs(r1 + 1)));
    const dLng = limitKm / (KM_PER_DEG * Math.cos(maxAbs * RAD)) + 1;
    const span = dLng >= 180 ? 180 : Math.ceil(dLng);
    const c0 = Math.floor(lng) - span;
    const c1 = span === 180 ? c0 + 359 : Math.floor(lng) + span;
    let best = -2;
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const list = this.cells.get(this.key(r, c));
        if (!list) continue;
        for (let i = 0; i < list.length; i += 3) {
          const d = x * list[i] + y * list[i + 1] + z * list[i + 2];
          if (d > best) best = d;
        }
      }
    }
    if (best < -1) return Infinity;
    const km = Math.acos(Math.min(1, best)) * R_KM;
    return km <= limitKm ? km : Infinity;
  }
}

/**
 * Points on the unit sphere bucketed in 3D cells, for "is anything within
 * this angle?" queries. Re-bucket with cells at least as wide as the widest
 * query before querying.
 */
export class SphereBuckets<T extends { v: Vec3 }> {
  readonly all: T[] = [];
  private cells = new Map<string, number[]>();
  private size = 1;

  rebucket(maxDeg: number): void {
    this.size = 2 * Math.sin((Math.min(180, maxDeg) * Math.PI) / 360) || 1;
    this.cells = new Map();
    for (let i = 0; i < this.all.length; i++) this.bucket(i);
  }

  private keyOf(v: Vec3, dx = 0, dy = 0, dz = 0): string {
    return `${Math.floor(v[0] / this.size) + dx},${Math.floor(v[1] / this.size) + dy},${Math.floor(v[2] / this.size) + dz}`;
  }

  private bucket(i: number): void {
    const k = this.keyOf(this.all[i].v);
    const list = this.cells.get(k);
    if (list) list.push(i);
    else this.cells.set(k, [i]);
  }

  add(item: T): void {
    this.all.push(item);
    this.bucket(this.all.length - 1);
  }

  /** Every item near `v`, for the caller to test (all within the bucket size are included). */
  *near(v: Vec3): Generator<T> {
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (let dz = -1; dz <= 1; dz++) {
          const list = this.cells.get(this.keyOf(v, dx, dy, dz));
          if (list) for (const i of list) yield this.all[i];
        }
  }
}

// ----------------------------------------------------------------- data ---

/** Natural Earth 1:50m geography region polygons, downloaded once into .cache/natural-earth/. */
export async function naturalEarthRegions(): Promise<FeatureCollection<Polygon | MultiPolygon>> {
  const path = resolve(CACHE, `${REGIONS}.geojson`);
  if (!existsSync(path)) {
    console.log(`Downloading ${NE_URL}`);
    const res = await fetch(NE_URL);
    if (!res.ok) throw new Error(`${NE_URL}: ${res.status}`);
    await mkdir(CACHE, { recursive: true });
    await writeFile(path, await res.text());
  }
  return JSON.parse(await readFile(path, 'utf8'));
}

export async function readJson<T>(rel: string): Promise<T> {
  return JSON.parse(await readFile(resolve(ROOT, rel), 'utf8')) as T;
}

/** The globe's own land and lake rings (src/data/globe.topo.json), so glyphs agree with the map as drawn. */
export async function globeRings(): Promise<{ land: Ring[]; lakes: Ring[] }> {
  const topo = await readJson<Topology>('src/data/globe.topo.json');
  const polys = (name: string): Ring[] =>
    (feature(topo as never, topo.objects[name] as never) as unknown as FeatureCollection<Polygon | MultiPolygon>).features.flatMap((f) => ringsOf(f.geometry));
  return { land: polys('land'), lakes: polys('lakes') };
}

/** Shuffle in place with a seeded generator. */
export function shuffle<T>(xs: T[], rnd: () => number): T[] {
  for (let i = xs.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [xs[i], xs[j]] = [xs[j], xs[i]];
  }
  return xs;
}

/** A jittered grid of points roughly `step` degrees apart, of equal area across the sphere. */
export function jitteredGrid(step: number, rnd: () => number, bbox: [number, number, number, number] = [-180, -90, 180, 90]): [number, number][] {
  const out: [number, number][] = [];
  const [w, s, e, n] = bbox;
  for (let lat0 = s; lat0 < n; lat0 += step) {
    const mid = lat0 + step / 2;
    const cols = Math.max(1, Math.round((e - w) / (step / Math.max(0.05, Math.cos(mid * RAD)))));
    const cw = (e - w) / cols;
    for (let c = 0; c < cols; c++) {
      const lng = w + (c + rnd()) * cw;
      // Uniform in area within the row: sample sin(lat) uniformly.
      const s0 = Math.sin(lat0 * RAD);
      const s1 = Math.sin(Math.min(n, lat0 + step) * RAD);
      const lat = Math.asin(s0 + (s1 - s0) * rnd()) / RAD;
      out.push([round2(lng), round2(lat)]);
    }
  }
  return out;
}
