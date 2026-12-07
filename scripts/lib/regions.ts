/**
 * The continent each question happened in, for the Almanac's breakdown by
 * region. Shared by `npm run build:regions` (which writes it into
 * questions.json) and `npm run validate` (which checks it is still right).
 *
 * The country comes from the scoring outlines (src/data/countries.topo.json),
 * or the question's own `country` for islands too small for them; the
 * continent of each country comes from Natural Earth's CONTINENT field, kept
 * in data/continents.json. Three countries span continents and are split by
 * place: Russia (Asia east of the Urals), Turkey (Europe in Thrace) and
 * Indonesia (Oceania in western New Guinea).
 * Events at sea are "sea", whatever the nearest coast.
 */
import type { CountryLookup } from '../../src/game/countries.ts';
import type { Question } from '../../src/game/types.ts';
import { isRegion, type Region } from '../../src/game/regions.ts';
import { EARTH_RADIUS_KM } from '../../src/game/scoring.ts';

/** data/continents.json: each ADM0_A3 code's continent. */
export interface ContinentFile {
  source: string;
  continents: Record<string, Region>;
}

/**
 * Natural Earth's CONTINENT for a country, as one of our regions. Its
 * "Seven seas (open ocean)" holds a few ocean islands; each goes with the
 * continent it is usually counted with.
 */
const SEVEN_SEAS: Record<string, Region> = {
  ATF: 'africa', // French Southern and Antarctic Lands (Indian Ocean)
  HMD: 'oceania', // Heard Island and McDonald Islands (Australia)
  IOT: 'asia', // British Indian Ocean Territory
  MDV: 'asia', // Maldives
  MUS: 'africa', // Mauritius
  SGS: 'south-america', // South Georgia and the South Sandwich Islands
  SHN: 'africa', // Saint Helena
  SYC: 'africa', // Seychelles
};

const NE_CONTINENTS: Record<string, Region> = {
  Africa: 'africa',
  Asia: 'asia',
  Europe: 'europe',
  'North America': 'north-america',
  'South America': 'south-america',
  Oceania: 'oceania',
  Antarctica: 'antarctica',
};

export function continentOf(a3: string, naturalEarth: string): Region {
  if (naturalEarth.startsWith('Seven seas')) {
    const r = SEVEN_SEAS[a3];
    if (!r) throw new Error(`No continent chosen for ocean island ${a3}; add it to SEVEN_SEAS`);
    return r;
  }
  const r = NE_CONTINENTS[naturalEarth];
  if (!r) throw new Error(`Unknown Natural Earth continent ${JSON.stringify(naturalEarth)} for ${a3}`);
  return r;
}

export function parseContinentFile(raw: unknown): ContinentFile {
  const f = raw as ContinentFile;
  if (!f || typeof f !== 'object' || typeof f.source !== 'string' || !f.continents || typeof f.continents !== 'object') {
    throw new Error('data/continents.json is malformed');
  }
  for (const [a3, r] of Object.entries(f.continents)) {
    if (!/^[A-Z0-9]{3}$/.test(a3) || !isRegion(r) || r === 'sea') throw new Error(`data/continents.json: bad entry ${a3}: ${JSON.stringify(r)}`);
  }
  return f;
}

/** Turkey's European part, Eastern Thrace: west of the Bosphorus, north of the Marmara and the Dardanelles. */
const THRACE: [number, number][] = [
  [25.9, 40.0],
  [26.18, 40.03],
  [26.4, 40.2],
  [26.7, 40.42],
  [27.0, 40.55],
  [28.0, 40.95],
  [28.98, 40.98],
  [29.02, 41.05],
  [29.06, 41.13],
  [29.13, 41.25],
  [28.5, 42.2],
  [25.9, 42.2],
];

function inPolygon([x, y]: [number, number], ring: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** The continent at a point in a country that spans two. */
function transcontinental(code: string, lng: number, lat: number, fallback: Region): Region {
  // The Urals run close to 60°E; Chukotka crosses the antimeridian.
  if (code === 'RUS') return lng >= 60 || lng < -100 ? 'asia' : 'europe';
  if (code === 'TUR') return inPolygon([lng, lat], THRACE) ? 'europe' : 'asia';
  // Western New Guinea is in Oceania; the rest of Indonesia in Asia.
  if (code === 'IDN') return lng >= 131 ? 'oceania' : 'asia';
  return fallback;
}

/** The point `km` from [lng, lat] on a bearing (degrees). */
function destination(lng: number, lat: number, km: number, bearing: number): [number, number] {
  const r = Math.PI / 180;
  const d = km / EARTH_RADIUS_KM;
  const b = bearing * r;
  const p1 = lat * r;
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b));
  const l2 = lng * r + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
  return [((((l2 / r + 180) % 360) + 360) % 360) - 180, p2 / r];
}

/** Rings searched for the nearest country when a coastal point falls in none, km. */
const NEAR_KM = [25, 50, 100, 200, 300];

/** The country an event on land belongs to: its own `country`, the one it is in, or else the nearest. */
function countryFor(q: Pick<Question, 'lat' | 'lng' | 'country'>, countries: CountryLookup): string | null {
  if (q.country) return q.country;
  const at = countries.countryAt([q.lng, q.lat]);
  if (at) return at.code;
  for (const km of NEAR_KM) {
    for (let b = 0; b < 360; b += 22.5) {
      const found = countries.countryAt(destination(q.lng, q.lat, km, b));
      if (found) return found.code;
    }
  }
  return null;
}

export type RegionResult = { region: Region } | { error: string };

/** A question's region, or why it can't be worked out. */
export function questionRegion(q: Pick<Question, 'lat' | 'lng' | 'atSea' | 'country'>, countries: CountryLookup, continents: Record<string, Region>): RegionResult {
  if (q.atSea) return { region: 'sea' };
  const code = countryFor(q, countries);
  if (!code) return { error: `no country within ${NEAR_KM[NEAR_KM.length - 1]} km; set "country" to its ADM0_A3 code` };
  const continent = continents[code];
  if (!continent) return { error: `country ${code} has no continent in data/continents.json; run npm run build:regions -- --refresh` };
  return { region: transcontinental(code, q.lng, q.lat, continent) };
}
