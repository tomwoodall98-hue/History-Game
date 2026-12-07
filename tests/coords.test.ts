/**
 * The coordinates report (npm run check:coords): bands, reasons and CSV.
 * The network half is scripts/check-coords.ts; this checks the pure half.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Question } from '../src/game/types.ts';
import { actionFor, compare, csvField, reportCsv, REPORT_HEADER, summaryMarkdown, typoFix, uncheckedCsv } from '../scripts/lib/coords.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const bank = JSON.parse(readFileSync(resolve(ROOT, 'src/data/questions.json'), 'utf8')) as Question[];

const q = (over: Partial<Question>): Question => ({
  id: 't9-test',
  event: 'The Battle of Somewhere',
  dateDisplay: '1066',
  year: 1066,
  tier: 3,
  lat: 50,
  lng: 0,
  note: 'A note.',
  source: 'https://en.wikipedia.org/wiki/Battle_of_Somewhere',
  ...over,
});
const art = (lat: number, lon: number, title = 'Battle of Somewhere', fragment: string | null = null) => ({
  title,
  fragment,
  coords: { lat, lon },
});

test('distances fall into ok, check and review bands', () => {
  assert.equal(actionFor(0), 'ok');
  assert.equal(actionFor(10), 'ok');
  assert.equal(actionFor(10.01), 'check');
  assert.equal(actionFor(50), 'check');
  assert.equal(actionFor(50.01), 'review');
});

test('only review rows get a reason', () => {
  assert.equal(compare(q({}), art(50.01, 0)).reason, '');
  assert.equal(compare(q({}), art(50.3, 0)).action, 'check');
  assert.equal(compare(q({}), art(50.3, 0)).reason, '');
  assert.notEqual(compare(q({}), art(52, 0)).reason, '');
});

test('a flipped sign or swapped pair is called out as ours being wrong', () => {
  assert.match(typoFix({ lat: 50, lng: 3 }, { lat: 50, lon: -3 }) ?? '', /longitude/);
  assert.match(typoFix({ lat: -33, lng: 18 }, { lat: 33, lon: 18 }) ?? '', /latitude/);
  assert.match(typoFix({ lat: 10, lng: 50 }, { lat: 50, lon: 10 }) ?? '', /swapped/);
  assert.equal(typoFix({ lat: 50, lng: 3 }, { lat: 40, lon: 3 }), null);
  assert.match(compare(q({ lng: 3 }), art(50, -3)).reason, /^Ours is probably wrong/);
});

test('reasons say why Wikipedia’s point may differ', () => {
  assert.match(compare(q({}), art(55, 0, 'Somewhere', 'Battle')).reason, /section of “Somewhere”/);
  assert.match(compare(q({ event: 'The Titanic is launched' }), art(41, -50, 'Titanic')).reason, /place, ship, person or state/);
  assert.match(compare(q({ event: 'An earthquake destroys Lisbon' }), art(46, 0, '1755 Lisbon earthquake')).reason, /epicentre/);
  assert.match(compare(q({ atSea: true, region: 'sea' }), art(52, 0)).reason, /^Sea event/);
  assert.match(compare(q({ event: 'The Salt March' }), art(52, 0, 'Salt March')).reason, /wide area \(march\)/);
  assert.match(compare(q({}), art(30, 0)).reason, /Over 1,000 km/);
  assert.match(compare(q({}), art(51, 0)).reason, /nearby town/);
});

test('CSV fields are quoted only when they need to be', () => {
  assert.equal(csvField('plain'), 'plain');
  assert.equal(csvField(12.5), '12.5');
  assert.equal(csvField('a, b'), '"a, b"');
  assert.equal(csvField('the “Nuts!” reply, "quoted"'), '"the “Nuts!” reply, ""quoted"""');
});

test('the report is sorted furthest first, with the columns asked for', () => {
  const rows = [compare(q({ id: 'near' }), art(50.01, 0)), compare(q({ id: 'far' }), art(53, 0)), compare(q({ id: 'mid' }), art(50.3, 0))];
  const lines = reportCsv(rows).trim().split('\n');
  assert.equal(lines[0], REPORT_HEADER.join(','));
  assert.deepEqual(
    lines.slice(1).map((l) => l.split(',')[0]),
    ['far', 'mid', 'near'],
  );
  assert.match(lines[1], /,review,/);
  assert.match(lines[3], /,ok,$/);
  const unchecked = uncheckedCsv([{ q: q({ id: 'x' }), title: 'Battle of Somewhere', problem: 'no coordinates' }]);
  assert.match(unchecked, /^id,tier,event,our_lat,our_lng,article_title,problem\nx,3,/);
  const md = summaryMarkdown(rows, [{ q: q({ id: 'x' }), title: 'Battle of Somewhere', problem: 'no coordinates' }]);
  assert.match(md, /\| review \(> 50 km\) \| 1 \|/);
  assert.match(md, /\| \*\*total\*\* \| \*\*4\*\* \|/);
});

test('proposed fixes name real questions, at the coordinates they now have', () => {
  const text = readFileSync(resolve(ROOT, 'reports/coords-proposed-fixes.csv'), 'utf8').trim().split('\n');
  assert.equal(text[0], 'id,old,proposed,reason');
  for (const line of text.slice(1)) {
    const [, id, old, proposed] = line.match(/^([^,]+),"([^"]+)","([^"]+)",/) ?? [];
    assert.ok(id, `parses: ${line}`);
    const found = bank.find((b) => b.id === id);
    assert.ok(found, `${id} is a question`);
    // Once a fix is applied, move its line out of this file.
    assert.equal(old, `${found.lat}, ${found.lng}`, `${id}: old coordinates are the current ones`);
    const [lat, lng] = proposed.split(', ').map(Number);
    assert.ok(Math.abs(lat) <= 90 && Math.abs(lng) <= 180, `${id}: proposed is a real point`);
  }
});
