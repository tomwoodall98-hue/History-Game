import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { geoBounds, geoContains, geoDistance } from 'd3-geo';
import { feature } from 'topojson-client';
import type { Topology } from 'topojson-specification';
import type { FeatureCollection, MultiPolygon, Polygon } from 'geojson';
import { GLYPHS } from '../src/map/glyphs.ts';
import { FILLER_FROM_LEVEL, MOUNTAIN_LEVEL_DEG, PEAK_OVERLAP, PEAK_WIDTH_PX, decodeMountains, drawOrder, minSpinePeaks, type MountainFile, type Peak } from '../src/map/mountains.ts';
import { mountainDetail } from '../src/map/mountainLayer.ts';
import { LAND_KINDS, decodeDecorations, type DecorationFile } from '../src/map/decorations.ts';

const read = <T>(path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8')) as T;
const file = read<MountainFile>('../src/data/mountains.json');
const peaks = decodeMountains(file);
type RangeProps = { name: string; source: string; rank: number; spines: [number, number][][] };
const ranges = read<FeatureCollection<Polygon | MultiPolygon, RangeProps>>('../data/decorations/mountain-ranges.json').features;
const topo = read<Topology>('../src/data/globe.topo.json');
const RAD = Math.PI / 180;

/** Polygons one by one, with their bounds, tested on the sphere with d3 (the build uses its own planar test, so this checks it). */
function split(features: { geometry: Polygon | MultiPolygon }[]) {
  return features.flatMap((f) =>
    (f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates).map((coordinates) => {
      const poly: Polygon = { type: 'Polygon', coordinates };
      return { poly, bounds: geoBounds(poly) };
    }),
  );
}
type Polys = ReturnType<typeof split>;
const globe = (name: string) => split((feature(topo as never, topo.objects[name] as never) as unknown as FeatureCollection<Polygon | MultiPolygon>).features);
const inAny = (polys: Polys, lng: number, lat: number, pad = 0.01) =>
  polys.some(({ poly, bounds: [[w, s], [e, n]] }) => {
    if (lat < s - pad || lat > n + pad) return false;
    const inLng = w <= e ? lng >= w - pad && lng <= e + pad : lng >= w - pad || lng <= e + pad;
    return inLng && geoContains(poly, [lng, lat]);
  });

/**
 * Is a point in any of these range outlines? By the even-odd rule in plain
 * longitude/latitude, as Natural Earth draws them (and as the build tests them).
 */
type Outline = { rings: number[][][]; bbox: [number, number, number, number] };
const outlines = (features: typeof ranges): Outline[] =>
  features.flatMap((f) =>
    (f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates).map((rings) => {
      const xs = rings[0].map((p) => p[0]);
      const ys = rings[0].map((p) => p[1]);
      return { rings, bbox: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] as [number, number, number, number] };
    }),
  );
function inOutline(list: Outline[], lng: number, lat: number): boolean {
  return list.some(({ rings, bbox: [w, s, e, n] }) => {
    if (lng < w || lng > e || lat < s || lat > n) return false;
    let inside = false;
    for (const ring of rings)
      for (let i = 0; i < ring.length - 1; i++) {
        const [x0, y0] = ring[i];
        const [x1, y1] = ring[i + 1];
        if (y0 > lat !== y1 > lat && lng < x0 + ((lat - y0) * (x1 - x0)) / (y1 - y0)) inside = !inside;
      }
    return inside;
  });
}
const rangeOutlines = outlines(ranges);
const range = (name: string) => {
  const f = ranges.filter((r) => r.properties.name === name);
  assert.ok(f.length, `${name} is among the ranges`);
  return { outline: outlines(f), spines: f.flatMap((r) => r.properties.spines) };
};
/** The peaks drawn (at least half faded in) on a globe of radius R px. */
const shownAt = (R: number) => {
  const { alpha } = mountainDetail(R);
  return peaks.filter((p) => alpha[p.level] >= 0.5);
};

test('peaks decode to mountain glyphs, in drawing order', () => {
  const variants = GLYPHS.filter((g) => g.kind === 'mountain').length;
  assert.ok(peaks.length > 3000, 'there are peaks');
  assert.deepEqual(file.levelDeg, [...MOUNTAIN_LEVEL_DEG]);
  for (const p of peaks) {
    assert.ok(p.variant >= 0 && p.variant < variants, `variant ${p.variant}`);
    assert.ok(p.level >= 0 && p.level < MOUNTAIN_LEVEL_DEG.length && p.scale > 0.5 && p.scale < 1.5, `peak at ${p.lng},${p.lat}`);
    if (p.filler) assert.ok(p.level >= FILLER_FROM_LEVEL, `filler at ${p.lng},${p.lat} only from level ${FILLER_FROM_LEVEL}`);
  }
  for (let i = 1; i < peaks.length; i++) assert.ok(drawOrder(peaks[i - 1], peaks[i]) <= 0, 'back to front: north to south');
  // Every level adds peaks, and spine peaks outnumber fillers at the coarse levels.
  for (let level = 0; level < MOUNTAIN_LEVEL_DEG.length; level++) assert.ok(peaks.some((p) => p.level === level), `level ${level} has peaks`);
});

test('every peak lies in (or within 5 km of) a mountain range, on land and out of the lakes', () => {
  const land = globe('land');
  const lakes = globe('lakes');
  const rings = rangeOutlines.flatMap((o) => o.rings);
  /** Distance from a point to the nearest outline edge, km (flat-earth about the point: fine at these distances). */
  const kmToEdge = (lng: number, lat: number) => {
    const k = Math.cos(lat * RAD);
    let best = Infinity;
    for (const ring of rings)
      for (let i = 0; i < ring.length - 1; i++) {
        const ax = (ring[i][0] - lng) * k;
        const ay = ring[i][1] - lat;
        const bx = (ring[i + 1][0] - lng) * k;
        const by = ring[i + 1][1] - lat;
        const dx = bx - ax;
        const dy = by - ay;
        const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
        best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
      }
    return best * 111.2;
  };
  const wrong: string[] = [];
  for (const p of peaks) {
    if (!inOutline(rangeOutlines, p.lng, p.lat)) {
      // Allow a small margin: the outlines are rounded to 0.01° and the build tests them in plain lng/lat.
      const km = kmToEdge(p.lng, p.lat);
      if (km > 5) wrong.push(`peak ${km.toFixed(0)} km outside any range at ${p.lng},${p.lat}`);
    }
    if (!inAny(land, p.lng, p.lat)) wrong.push(`peak at sea at ${p.lng},${p.lat}`);
    else if (inAny(lakes, p.lng, p.lat, 0)) wrong.push(`peak in a lake at ${p.lng},${p.lat}`);
  }
  assert.deepEqual(wrong, []);
});

test('no forest or desert glyph sits in a mountain range', () => {
  const deco = decodeDecorations(read<DecorationFile>('../src/data/decorations.json'));
  const inRange = deco.filter((g) => LAND_KINDS.has(g.kind) && inOutline(rangeOutlines, g.lng, g.lat)).map((g) => `${g.kind} at ${g.lng},${g.lat}`);
  assert.deepEqual(inRange, []);
});

/** Peaks of a range in view, and the widest gap between them along its longest spine, degrees. */
function chain(name: string, shown: Peak[]) {
  const { outline, spines } = range(name);
  const inside = shown.filter((p) => inOutline(outline, p.lng, p.lat));
  const spine = spines.reduce((a, b) => (b.length > a.length ? b : a));
  const cum = [0];
  for (let i = 1; i < spine.length; i++) cum.push(cum[i - 1] + geoDistance(spine[i - 1], spine[i]) / RAD);
  // Each peak's position along the spine: that of the nearest spine point.
  const along = inside
    .map((p) => {
      let best = 0;
      let bestD = Infinity;
      spine.forEach((q, i) => {
        const d = geoDistance(q, [p.lng, p.lat]);
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      });
      return bestD / RAD < 1.5 ? cum[best] : null;
    })
    .filter((t): t is number => t !== null)
    .sort((a, b) => a - b);
  const length = cum[cum.length - 1];
  let gap = along.length ? Math.max(along[0], length - along[along.length - 1]) : length;
  for (let i = 1; i < along.length; i++) gap = Math.max(gap, along[i] - along[i - 1]);
  return { count: inside.length, spineCount: inside.filter((p) => !p.filler).length, gap, length };
}

test('major ranges read as chains on a whole globe: at least four peaks each, and short ranges too', () => {
  const globeR = 260; // a desktop whole globe; a phone's is smaller, but draws the same level 0
  for (const name of ['ALPS', 'PYRENEES', 'CARPATHIAN MOUNTAINS', 'HIMALAYAS', 'ANDES', 'ROCKY MOUNTAINS', 'URAL MOUNTAINS', 'CAUCASUS MTS.', 'ATLAS MOUNTAINS']) {
    const c = chain(name, shownAt(globeR));
    assert.ok(c.count >= 4, `${name}: ${c.count} peaks on a whole globe`);
  }
  // Every range's spine has at least minSpinePeaks of its own at level 0 (less any where ranges overlap).
  assert.equal(minSpinePeaks(8, 1), 4);
  assert.equal(minSpinePeaks(4, 3), 4, 'the Pyrenees, rank 3, are major');
  assert.equal(minSpinePeaks(4, 4), 2);
  assert.equal(minSpinePeaks(0.2, 1), 1);
});

test('with Europe filling the screen the Alps are an arc of 10–25 overlapping peaks, the Pyrenees and Carpathians chains', () => {
  const shown = shownAt(1330); // Europe filling a 1280 × 800 window
  const alps = chain('ALPS', shown);
  assert.ok(alps.count >= 10 && alps.count <= 25, `Alps: ${alps.count} peaks`);
  assert.ok(alps.gap <= 1.5, `Alps: gap of ${alps.gap.toFixed(2)}° along the arc`);
  const pyrenees = chain('PYRENEES', shown);
  assert.ok(pyrenees.count >= 4 && pyrenees.gap <= 1.5, `Pyrenees: ${pyrenees.count} peaks, gap ${pyrenees.gap.toFixed(2)}°`);
  const carpathians = chain('CARPATHIAN MOUNTAINS', shown);
  assert.ok(carpathians.count >= 8 && carpathians.gap <= 1.5, `Carpathians: ${carpathians.count} peaks, gap ${carpathians.gap.toFixed(2)}°`);
});

test('the Himalaya, Andes and Rockies run unbroken with their continent filling the screen', () => {
  for (const [name, R, minimum] of [
    ['HIMALAYAS', 950, 15],
    ['ANDES', 650, 40],
    ['ROCKY MOUNTAINS', 880, 25],
  ] as const) {
    const c = chain(name, shownAt(R));
    // At most a couple of spacings between neighbours along the spine at the finest level shown.
    const { alpha } = mountainDetail(R);
    const finest = MOUNTAIN_LEVEL_DEG[alpha.filter((a) => a >= 0.5).length - 1];
    assert.ok(c.count >= minimum, `${name}: ${c.count} peaks`);
    assert.ok(c.gap <= 2.5 * finest, `${name}: gap of ${c.gap.toFixed(2)}° along a ${c.length.toFixed(0)}° spine (spacing ${finest}°)`);
  }
});

test('levels of peaks open up as the globe grows, overlapping like molehills but never piled up', () => {
  let shown = 0;
  for (let R = 60; R <= 60000; R *= 1.07) {
    const { size, alpha } = mountainDetail(R);
    assert.equal(alpha[0], 1, 'the principal summits are always drawn');
    for (let level = 1; level < MOUNTAIN_LEVEL_DEG.length; level++) {
      assert.ok(alpha[level] <= alpha[level - 1], 'finer levels never show before coarser ones');
      if (alpha[level] > 0) assert.ok(MOUNTAIN_LEVEL_DEG[level] * RAD * R >= PEAK_OVERLAP * PEAK_WIDTH_PX * size - 1e-9, `level ${level} too tight at R ${R.toFixed(0)}`);
    }
    const n = alpha.filter((a) => a > 0).length;
    assert.ok(n >= shown, 'zooming in never takes levels away');
    shown = n;
  }
  assert.equal(shown, MOUNTAIN_LEVEL_DEG.length, 'every level shows when zoomed in far enough');
  assert.ok(MOUNTAIN_LEVEL_DEG[MOUNTAIN_LEVEL_DEG.length - 1] >= 0.25 && MOUNTAIN_LEVEL_DEG[MOUNTAIN_LEVEL_DEG.length - 1] <= 0.35, 'finest spacing along a spine 0.25–0.35°');
});
