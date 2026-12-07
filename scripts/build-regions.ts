/**
 * Works out each question's region (its continent, or "sea") and stores it
 * in src/data/questions.json as `region`, for the Almanac's breakdown by
 * region. Run it after adding or moving questions:
 *
 *   npm run build:regions
 *   npm run build:regions -- --refresh   (rebuild data/continents.json too)
 *
 * The country comes from the scoring outlines (src/data/countries.topo.json)
 * and each country's continent from data/continents.json, which is made from
 * the same pinned Natural Earth release as the outlines (downloaded once into
 * .cache/natural-earth/) and committed, so this normally needs no network.
 * See scripts/lib/regions.ts for the rules. `npm run validate` checks that
 * every question's region is present and still right.
 *
 * Only the `region` lines change: the file keeps its formatting.
 */
import { mkdir, readFile, writeFile, access } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FeatureCollection } from 'geojson';
import { CountryIndex } from '../src/game/countries.ts';
import type { Question } from '../src/game/types.ts';
import { REGION_LABELS, type Region } from '../src/game/regions.ts';
import { continentOf, parseContinentFile, questionRegion, type ContinentFile } from './lib/regions.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const QUESTIONS = resolve(ROOT, 'src/data/questions.json');
const COUNTRIES = resolve(ROOT, 'src/data/countries.topo.json');
const CONTINENTS = resolve(ROOT, 'data/continents.json');
const CACHE = resolve(ROOT, '.cache/natural-earth');
const NAME = 'ne_50m_admin_0_countries';
const SOURCE_URL = `https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson/${NAME}.geojson`;

const exists = (p: string) =>
  access(p).then(
    () => true,
    () => false,
  );

async function naturalEarth(): Promise<FeatureCollection> {
  const path = resolve(CACHE, `${NAME}.geojson`);
  if (!(await exists(path))) {
    console.log(`Downloading ${SOURCE_URL}`);
    const res = await fetch(SOURCE_URL);
    if (!res.ok) throw new Error(`Failed to download ${SOURCE_URL}: ${res.status}`);
    await mkdir(CACHE, { recursive: true });
    await writeFile(path, Buffer.from(await res.arrayBuffer()));
  }
  return JSON.parse(await readFile(path, 'utf8'));
}

async function continentTable(refresh: boolean): Promise<ContinentFile> {
  if (!refresh && (await exists(CONTINENTS))) return parseContinentFile(JSON.parse(await readFile(CONTINENTS, 'utf8')));
  const ne = await naturalEarth();
  const continents: Record<string, Region> = {};
  for (const f of ne.features) {
    const a3 = String(f.properties?.ADM0_A3 ?? '');
    continents[a3] = continentOf(a3, String(f.properties?.CONTINENT ?? ''));
  }
  const sorted = Object.fromEntries(Object.entries(continents).sort(([a], [b]) => a.localeCompare(b)));
  const file: ContinentFile = { source: `Natural Earth ${NAME} v5.1.2, CONTINENT by ADM0_A3`, continents: sorted };
  const rows = Object.entries(sorted).map(([k, v], i, all) => `    ${JSON.stringify(k)}: ${JSON.stringify(v)}${i < all.length - 1 ? ',' : ''}`);
  await writeFile(CONTINENTS, `{\n  "source": ${JSON.stringify(file.source)},\n  "continents": {\n${rows.join('\n')}\n  }\n}\n`);
  console.log(`${rows.length} countries → ${CONTINENTS}`);
  return file;
}

/**
 * Puts `"region": …` on the line after each question's `"lng"` (replacing an
 * old one), leaving every other line as it was.
 */
export function writeRegions(text: string, regions: Map<string, Region>): string {
  const out: string[] = [];
  let id: string | null = null;
  for (const line of text.split('\n')) {
    const idMatch = /^ {4}"id": "([^"]+)",$/.exec(line);
    if (idMatch) id = idMatch[1];
    if (/^ {4}"region": /.test(line)) continue;
    out.push(line);
    if (id && /^ {4}"lng": [^,]+,$/.test(line)) {
      const r = regions.get(id);
      if (!r) throw new Error(`No region for ${id}`);
      out.push(`    "region": ${JSON.stringify(r)},`);
      id = null;
    }
  }
  return out.join('\n');
}

async function main() {
  const { continents } = await continentTable(process.argv.includes('--refresh'));
  const countries = new CountryIndex(JSON.parse(await readFile(COUNTRIES, 'utf8')));
  const text = await readFile(QUESTIONS, 'utf8');
  const questions = JSON.parse(text) as Question[];
  const regions = new Map<string, Region>();
  const problems: string[] = [];
  for (const q of questions) {
    const r = questionRegion(q, countries, continents);
    if ('error' in r) problems.push(`${q.id}: ${r.error}`);
    else regions.set(q.id, r.region);
  }
  if (problems.length) {
    for (const p of problems) console.error(`  ✗ ${p}`);
    process.exit(1);
  }
  const updated = writeRegions(text, regions);
  // The rewrite must keep the data intact apart from the regions.
  const check = JSON.parse(updated) as Question[];
  if (check.length !== questions.length || check.some((q, i) => q.id !== questions[i].id || q.region !== regions.get(q.id))) {
    throw new Error('Rewriting questions.json went wrong; nothing written');
  }
  const changed = questions.filter((q) => q.region !== regions.get(q.id)).length;
  if (updated !== text) await writeFile(QUESTIONS, updated);
  const counts = new Map<Region, number>();
  for (const r of regions.values()) counts.set(r, (counts.get(r) ?? 0) + 1);
  console.log(`${questions.length} questions, ${changed} region(s) changed`);
  for (const [r, n] of [...counts].sort((a, b) => b[1] - a[1])) console.log(`  ${REGION_LABELS[r].padEnd(14)} ${n}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
