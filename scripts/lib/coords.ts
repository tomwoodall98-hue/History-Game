/**
 * The pure half of `npm run check:coords` (scripts/check-coords.ts): how a
 * question's coordinates compare with its Wikipedia article's, what to do
 * about the difference, and the CSV the report is written as. Nothing here
 * touches the network, so tests/coords.test.ts can check it.
 */
import { haversineKm } from '../../src/game/scoring.ts';
import type { Question } from '../../src/game/types.ts';

/** At or under this many km apart, ours and Wikipedia's agree. */
export const OK_KM = 10;
/** Over this many km apart, the pair needs a human to decide which is right. */
export const REVIEW_KM = 50;

export type Action = 'ok' | 'check' | 'review';

export function actionFor(distanceKm: number): Action {
  if (distanceKm > REVIEW_KM) return 'review';
  if (distanceKm > OK_KM) return 'check';
  return 'ok';
}

/** What Wikipedia said about one source title. */
export interface ArticleCoords {
  /** The title asked for, after Wikipedia normalised it and followed redirects. */
  title: string;
  /** Set when the source redirects to a section of `title`. */
  fragment: string | null;
  /** The article's primary coordinates, if it has any. */
  coords: { lat: number; lon: number } | null;
}

export interface CoordRow {
  q: Question;
  wiki: { lat: number; lon: number };
  title: string;
  fragment: string | null;
  distanceKm: number;
  action: Action;
  reason: string;
}

/** Events that cover a lot of ground, so one point for them is a choice. */
const WIDE =
  /\b(wars?|campaigns?|march(es)?|expeditions?|voyages?|retreats?|crusades?|rebellions?|revolutions?|revolts?|uprisings?|resistance|risings?|migrations?|exodus|hurricanes?|cyclones?|typhoons?|tornado(es)?|storms?|floods?|famines?|epidemics?|pandemics?|plagues?|invasions?|conquests?|offensives?|operations?|raids?|flights?|journeys?|routes?|trails?|railways?|railroads?|roads?|canals?|walls?|rush|dynasty|empire|kingdom|treaty|partition|purchase|annexation|circumnavigation|passage|crossing|airlift|blockade|evacuation|front|line)\b/i;

/** Article titles that name an event rather than a place, person or thing. */
const EVENT_TITLE =
  /\b(battle|siege|sack|fall|massacre|war|campaign|raid|assault|bombing|attack|landing|invasion|capture|conquest|uprising|revolt|rebellion|revolution|riot|mutiny|strike|disaster|earthquake|eruption|fire|flood|explosion|accident|crash|sinking|wreck|treaty|peace|congress|council|conference|coronation|assassination|murder|execution|death|founding|discovery|expedition|voyage|march|crossing|incident|affair|crisis|coup|election|declaration|proclamation|surrender|occupation|liberation|evacuation|operation|first|1\d{3}|\d{2,4} (bc|ad))\b/i;

/** Natural disasters whose article is pinned on the epicentre or the volcano. */
const QUAKE = /\b(earthquakes?|tsunamis?|eruptions?)\b/i;

const fmt = (v: number) => (Math.round(v * 10_000) / 10_000).toString();

/**
 * Whether ours, with a sign flipped or lat/lng swapped, lands on Wikipedia's:
 * the commonest way a hand-typed coordinate goes wrong.
 */
export function typoFix(q: Pick<Question, 'lat' | 'lng'>, wiki: { lat: number; lon: number }): string | null {
  const tries: [string, number, number][] = [
    ['latitude has the wrong sign', -q.lat, q.lng],
    ['longitude has the wrong sign', q.lat, -q.lng],
    ['both signs are wrong', -q.lat, -q.lng],
    ['latitude and longitude are swapped', q.lng, q.lat],
  ];
  for (const [what, lat, lng] of tries) {
    if (Math.abs(lat) > 90) continue;
    if (haversineKm([lng, lat], [wiki.lon, wiki.lat]) <= OK_KM) return what;
  }
  return null;
}

/**
 * A one-line guess at why ours and Wikipedia's disagree by more than
 * REVIEW_KM, and so which one is likely right. Only a lead for the reviewer:
 * the first rule that fits wins.
 */
export function reviewReason(q: Question, art: ArticleCoords & { coords: { lat: number; lon: number } }, distanceKm: number): string {
  const typo = typoFix(q, art.coords);
  if (typo) return `Ours is probably wrong: our ${typo}; corrected, it matches Wikipedia’s.`;
  if (art.fragment) {
    return `The source redirects to a section of “${art.title}”, so Wikipedia’s coordinates are for that whole article, not this event; ours is likely right.`;
  }
  if (!EVENT_TITLE.test(art.title)) {
    return `Wikipedia’s article (“${art.title}”) is about a place, ship, person or state rather than the event, so its coordinates may be for somewhere else connected with it (where it is now, its capital); ours is likely right.`;
  }
  if (QUAKE.test(`${q.event} ${art.title}`)) {
    return 'Wikipedia’s coordinates are probably the epicentre or the volcano; ours marks the place the question names; ours is likely right if the question is about that place.';
  }
  if (q.atSea || q.region === 'sea') {
    return 'Sea event: Wikipedia’s point is often a rough position for the whole action; check ours sits on the moment the question and note describe.';
  }
  const words = `${q.event} ${art.title}`;
  if (WIDE.test(words)) {
    const what = words.match(WIDE)![0].toLowerCase();
    return `The event spans a wide area (${what}): Wikipedia’s point may be a centre, start or end of it, ours a particular moment; check ours matches the question’s wording.`;
  }
  if (distanceKm > 1000) {
    return 'Over 1,000 km apart on an article about the event itself: one of the two is badly wrong; check ours first.';
  }
  return 'Wikipedia’s coordinates may be for a nearby town or the wider area rather than the site itself; check ours against the article’s map.';
}

/** Compares one question with its article's coordinates. */
export function compare(q: Question, art: ArticleCoords & { coords: { lat: number; lon: number } }): CoordRow {
  const distanceKm = haversineKm([q.lng, q.lat], [art.coords.lon, art.coords.lat]);
  const action = actionFor(distanceKm);
  return {
    q,
    wiki: art.coords,
    title: art.title,
    fragment: art.fragment,
    distanceKm,
    action,
    reason: action === 'review' ? reviewReason(q, art, distanceKm) : '',
  };
}

/** Furthest apart first; ties by id so the report is stable. */
export function sortRows(rows: CoordRow[]): CoordRow[] {
  return [...rows].sort((a, b) => b.distanceKm - a.distanceKm || a.q.id.localeCompare(b.q.id));
}

/** One CSV field, quoted when it needs to be (RFC 4180). */
export function csvField(v: string | number): string {
  const s = String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(header: string[], rows: (string | number)[][]): string {
  return [header, ...rows].map((r) => r.map(csvField).join(',')).join('\n') + '\n';
}

export const REPORT_HEADER = [
  'id',
  'tier',
  'event',
  'our_lat',
  'our_lng',
  'wiki_lat',
  'wiki_lng',
  'distance_km',
  'article_title',
  'suggested_action',
  'reason',
];

export function reportCsv(rows: CoordRow[]): string {
  return toCsv(
    REPORT_HEADER,
    sortRows(rows).map((r) => [
      r.q.id,
      r.q.tier,
      r.q.event,
      fmt(r.q.lat),
      fmt(r.q.lng),
      fmt(r.wiki.lat),
      fmt(r.wiki.lon),
      r.distanceKm.toFixed(1),
      r.fragment ? `${r.title}#${r.fragment}` : r.title,
      r.action,
      r.reason,
    ]),
  );
}

/** A question the report couldn't compare, and why. */
export interface Unchecked {
  q: Question;
  title: string;
  problem: 'no coordinates' | 'missing page' | 'disambiguation page' | 'not a Wikipedia article URL';
}

export const UNCHECKED_HEADER = ['id', 'tier', 'event', 'our_lat', 'our_lng', 'article_title', 'problem'];

export function uncheckedCsv(rows: Unchecked[]): string {
  const sorted = [...rows].sort((a, b) => a.problem.localeCompare(b.problem) || a.q.id.localeCompare(b.q.id));
  return toCsv(
    UNCHECKED_HEADER,
    sorted.map((u) => [u.q.id, u.q.tier, u.q.event, fmt(u.q.lat), fmt(u.q.lng), u.title, u.problem]),
  );
}

/** A Markdown summary: the counts, the largest discrepancies and what wasn't checked. */
export function summaryMarkdown(rows: CoordRow[], unchecked: Unchecked[], top = 20): string {
  const count = (a: Action) => rows.filter((r) => r.action === a).length;
  const noCoords = unchecked.filter((u) => u.problem === 'no coordinates');
  const failed = unchecked.filter((u) => u.problem !== 'no coordinates');
  const cell = (s: string) => s.replace(/\|/g, '\\|');
  const lines = [
    '# Coordinates against Wikipedia',
    '',
    `Each question’s lat/lng compared with the primary coordinates of its \`source\` article (\`npm run check:coords\`). ` +
      `Over ${REVIEW_KM} km: review; ${OK_KM}–${REVIEW_KM} km: check; ${OK_KM} km or less: ok.`,
    '',
    '| Result | Questions |',
    '| --- | ---: |',
    `| ok (≤ ${OK_KM} km) | ${count('ok')} |`,
    `| check (${OK_KM}–${REVIEW_KM} km) | ${count('check')} |`,
    `| review (> ${REVIEW_KM} km) | ${count('review')} |`,
    `| article has no coordinates | ${noCoords.length} |`,
    `| title failed to resolve | ${failed.length} |`,
    `| **total** | **${rows.length + unchecked.length}** |`,
    '',
    `## The ${Math.min(top, rows.length)} largest discrepancies`,
    '',
    '| # | id | event | ours | Wikipedia’s | km | article |',
    '| ---: | --- | --- | --- | --- | ---: | --- |',
    ...sortRows(rows)
      .slice(0, top)
      .map(
        (r, i) =>
          `| ${i + 1} | ${r.q.id} | ${cell(r.q.event)} | ${fmt(r.q.lat)}, ${fmt(r.q.lng)} | ${fmt(r.wiki.lat)}, ${fmt(r.wiki.lon)} | ${Math.round(r.distanceKm).toLocaleString('en-GB')} | ${cell(r.fragment ? `${r.title}#${r.fragment}` : r.title)} |`,
      ),
    '',
    `## Titles that failed to resolve (${failed.length})`,
    '',
    ...(failed.length ? failed.map((u) => `- ${u.q.id}: “${u.title}” (${u.problem})`) : ['None.']),
    '',
    `## Articles with no coordinates (${noCoords.length})`,
    '',
    ...(noCoords.length ? noCoords.map((u) => `- ${u.q.id}: “${u.title}”`) : ['None.']),
    '',
  ];
  return lines.join('\n');
}
