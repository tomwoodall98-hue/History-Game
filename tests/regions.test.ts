/**
 * Each question's region, worked out at build time (npm run build:regions)
 * from the country outlines and Natural Earth's continents.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CountryIndex } from '../src/game/countries.ts';
import { isRegion, REGIONS } from '../src/game/regions.ts';
import type { Question } from '../src/game/types.ts';
import { parseContinentFile, questionRegion } from '../scripts/lib/regions.ts';
import { writeRegions } from '../scripts/build-regions.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p: string) => readFileSync(resolve(ROOT, p), 'utf8');
const bank = JSON.parse(read('src/data/questions.json')) as Question[];
const countries = new CountryIndex(JSON.parse(read('src/data/countries.topo.json')));
const { continents } = parseContinentFile(JSON.parse(read('data/continents.json')));
const byId = new Map(bank.map((q) => [q.id, q]));

test('every question has a region, and it is the one the build works out', () => {
  for (const q of bank) {
    assert.ok(isRegion(q.region), `${q.id} has a region`);
    const r = questionRegion(q, countries, continents);
    assert.deepEqual(r, { region: q.region }, q.id);
  }
  assert.ok(REGIONS.every((r) => r === 'antarctica' || bank.some((q) => q.region === r)), 'every region but Antarctica has questions');
});

test('events at sea are at sea; everything else is on a continent', () => {
  for (const q of bank) assert.equal(q.region === 'sea', q.atSea === true, q.id);
});

test('countries that span two continents are split by place', () => {
  const at = (lng: number, lat: number, country?: string) => questionRegion({ lng, lat, country }, countries, continents);
  assert.deepEqual(at(37.62, 55.75), { region: 'europe' }, 'Moscow');
  assert.deepEqual(at(60.61, 56.84), { region: 'asia' }, 'Yekaterinburg, east of the Urals');
  assert.deepEqual(at(177.5, 64.7), { region: 'asia' }, 'Chukotka');
  assert.deepEqual(at(28.98, 41.01), { region: 'europe' }, 'Hagia Sophia, Istanbul');
  assert.deepEqual(at(29.03, 40.99), { region: 'asia' }, 'Chalcedon, across the Bosphorus');
  assert.deepEqual(at(26.28, 40.24), { region: 'europe' }, 'Gallipoli');
  assert.deepEqual(at(32.85, 39.93), { region: 'asia' }, 'Ankara');
  assert.deepEqual(at(140.72, -2.53), { region: 'oceania' }, 'western New Guinea');
  assert.deepEqual(at(110.2, -7.6), { region: 'asia' }, 'Java');
  assert.deepEqual(at(0, -80, 'ATA'), { region: 'antarctica' });
});

test('a few known answers', () => {
  const region = (id: string) => byId.get(id)?.region;
  assert.equal(region('t1-berlin-wall'), 'europe');
  assert.equal(region('t2-wright-brothers'), 'north-america');
  assert.equal(region('t2-kon-tiki'), 'oceania', 'set by its own country, French Polynesia');
});

test('writing regions changes only the region lines, and is idempotent', () => {
  const text = read('src/data/questions.json');
  const regions = new Map(bank.map((q) => [q.id, q.region!]));
  assert.equal(writeRegions(text, regions), text, 'already up to date');
  const stripped = text
    .split('\n')
    .filter((l) => !/^ {4}"region": /.test(l))
    .join('\n');
  assert.equal(writeRegions(stripped, regions), text, 'puts them back where they were');
  const moved = new Map(regions);
  moved.set('t1-berlin-wall', 'asia');
  const changed = writeRegions(text, moved);
  const diff = changed.split('\n').filter((l, i) => l !== text.split('\n')[i]);
  assert.deepEqual(diff, ['    "region": "asia",']);
});
