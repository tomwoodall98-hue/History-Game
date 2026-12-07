/**
 * Compares every question's coordinates with the coordinates of its `source`
 * Wikipedia article, and writes a review list. It changes no question.
 *
 *   npm run check:coords              every question
 *   npm run check:coords -- --fresh   ignore answers saved in the last day
 *
 * It asks Wikipedia's action API (prop=coordinates, the article's primary
 * coordinates) for 50 titles at a time, following redirects, one request at
 * a time with a pause between them. Then it writes, in reports/:
 *
 *   coords.csv            every question Wikipedia has coordinates for,
 *                         furthest apart first, with a suggested action:
 *                         review (> 50 km, with a one-line reason), check
 *                         (10–50 km) or ok (≤ 10 km)
 *   coords-unchecked.csv  questions it couldn't compare: the article has no
 *                         coordinates, or the title didn't resolve
 *   coords-summary.md     the counts and the 20 largest discrepancies
 *
 * Proposed corrections are made by hand from coords.csv, in
 * reports/coords-proposed-fixes.csv; this script never writes that file.
 *
 * Wikipedia asks scripts to identify themselves: set WIKI_USER_AGENT to
 * override the default. This needs the network, so it isn't part of
 * `npm run check`; the "Check coordinates" GitHub Actions workflow runs it
 * if your machine can't reach Wikipedia.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Question } from '../src/game/types.ts';
import { articleTitle } from '../src/game/wikipedia.ts';
import {
  compare,
  reportCsv,
  summaryMarkdown,
  uncheckedCsv,
  type ArticleCoords,
  type CoordRow,
  type Unchecked,
} from './lib/coords.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const QUESTIONS = resolve(ROOT, 'src/data/questions.json');
const REPORTS = resolve(ROOT, 'reports');
const API = 'https://en.wikipedia.org/w/api.php';
const USER_AGENT =
  process.env.WIKI_USER_AGENT || 'chronomap-coords-check/1.0 (+https://github.com/tomwoodall98-hue/History-Game)';
const BATCH = 50;
const GAP_MS = 1000;
const CACHE = resolve(ROOT, '.cache/wikipedia-coords.json');
const CACHE_HOURS = 24;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let saved: Record<string, unknown> = {};

/** GETs JSON politely: one request at a time, backing off whenever Wikipedia asks. */
async function getJson(url: string): Promise<unknown> {
  if (saved[url]) return saved[url];
  for (let attempt = 0; ; attempt++) {
    await sleep(GAP_MS);
    let res: Response;
    try {
      res = await fetch(url, { headers: { 'User-Agent': USER_AGENT, 'Api-User-Agent': USER_AGENT } });
    } catch (err) {
      if (attempt >= 5) throw err;
      await sleep(2000 * (attempt + 1));
      continue;
    }
    if ((res.status === 429 || res.status >= 500) && attempt < 10) {
      const wait = Number(res.headers.get('retry-after'));
      const ms = Math.max(Number.isFinite(wait) ? wait * 1000 : 0, 3000 * (attempt + 1));
      console.log(`  Wikipedia answered ${res.status}; waiting ${Math.round(ms / 1000)} s`);
      await sleep(ms);
      continue;
    }
    if (res.status !== 200) throw new Error(`Wikipedia answered ${res.status} for ${url}`);
    const body = await res.json();
    saved[url] = body;
    return body;
  }
}

interface ApiPage {
  title: string;
  missing?: boolean;
  invalid?: boolean;
  pageprops?: { disambiguation?: string };
  coordinates?: { lat: number; lon: number; primary?: boolean }[];
}

type Resolved = (ArticleCoords & { problem: null }) | { title: string; problem: 'missing page' | 'disambiguation page' };

const spaced = (title: string) => title.replace(/_/g, ' ');

/** Coordinates (after redirects) for every title, BATCH titles a request. */
async function lookUp(titles: string[]): Promise<Map<string, Resolved>> {
  const out = new Map<string, Resolved>();
  for (let i = 0; i < titles.length; i += BATCH) {
    const batch = titles.slice(i, i + BATCH);
    console.log(`  titles ${i + 1}–${i + batch.length} of ${titles.length}`);
    const normalized = new Map<string, string>();
    const redirects = new Map<string, { to: string; tofragment?: string }>();
    const pages = new Map<string, ApiPage>();
    let cont: Record<string, string> = {};
    // A batch's coordinates can come back in several parts (`continue`).
    for (;;) {
      const params = new URLSearchParams({
        action: 'query',
        format: 'json',
        formatversion: '2',
        redirects: '1',
        prop: 'coordinates|pageprops',
        ppprop: 'disambiguation',
        coprimary: 'primary',
        colimit: 'max',
        titles: batch.map(spaced).join('|'),
        ...cont,
      });
      const body = (await getJson(`${API}?${params}`)) as {
        query?: { normalized?: { from: string; to: string }[]; redirects?: { from: string; to: string; tofragment?: string }[]; pages?: ApiPage[] };
        continue?: Record<string, string>;
      };
      const q = body.query;
      if (!q) throw new Error(`Wikipedia's API gave no answer for titles ${i + 1}–${i + batch.length}`);
      for (const n of q.normalized ?? []) normalized.set(n.from, n.to);
      for (const r of q.redirects ?? []) redirects.set(r.from, r);
      for (const p of q.pages ?? []) {
        const had = pages.get(p.title);
        pages.set(p.title, { ...had, ...p, coordinates: [...(had?.coordinates ?? []), ...(p.coordinates ?? [])] });
      }
      if (!body.continue) break;
      cont = body.continue;
    }
    for (const t of batch) {
      let title = normalized.get(spaced(t)) ?? spaced(t);
      let fragment: string | null = null;
      // Follow a chain of redirects, should Wikipedia report one.
      for (let hops = 0; redirects.has(title) && hops < 5; hops++) {
        const r = redirects.get(title)!;
        title = r.to;
        fragment = r.tofragment ?? fragment;
      }
      const page = pages.get(title);
      if (!page || page.missing || page.invalid) out.set(t, { title, problem: 'missing page' });
      else if (page.pageprops?.disambiguation != null) out.set(t, { title, problem: 'disambiguation page' });
      else {
        const c = page.coordinates?.find((x) => x.primary !== false) ?? null;
        out.set(t, { title, fragment, coords: c ? { lat: c.lat, lon: c.lon } : null, problem: null });
      }
    }
  }
  return out;
}

async function main(): Promise<void> {
  if (!process.argv.includes('--fresh')) {
    try {
      const file = JSON.parse(await readFile(CACHE, 'utf8')) as { at: number; answers: typeof saved };
      if (Date.now() - file.at < CACHE_HOURS * 3_600_000) saved = file.answers;
    } catch {
      // no saved answers yet
    }
  }
  const questions = JSON.parse(await readFile(QUESTIONS, 'utf8')) as Question[];
  const rows: CoordRow[] = [];
  const unchecked: Unchecked[] = [];

  const titled = questions.map((q) => ({ q, title: articleTitle(q.source) }));
  for (const { q, title } of titled) {
    if (!title) unchecked.push({ q, title: q.source, problem: 'not a Wikipedia article URL' });
  }
  const valid = titled.filter((t): t is { q: Question; title: string } => t.title != null);
  console.log(`Asking Wikipedia for the coordinates of ${valid.length} sources…`);
  let info: Map<string, Resolved>;
  try {
    info = await lookUp([...new Set(valid.map((t) => t.title))]);
  } finally {
    await mkdir(dirname(CACHE), { recursive: true });
    await writeFile(CACHE, JSON.stringify({ at: Date.now(), answers: saved }));
  }

  for (const { q, title } of valid) {
    const r = info.get(title)!;
    if (r.problem) unchecked.push({ q, title: r.title, problem: r.problem });
    else if (!r.coords) unchecked.push({ q, title: r.title, problem: 'no coordinates' });
    else rows.push(compare(q, { ...r, coords: r.coords }));
  }

  await mkdir(REPORTS, { recursive: true });
  const summary = summaryMarkdown(rows, unchecked);
  await writeFile(resolve(REPORTS, 'coords.csv'), reportCsv(rows));
  await writeFile(resolve(REPORTS, 'coords-unchecked.csv'), uncheckedCsv(unchecked));
  await writeFile(resolve(REPORTS, 'coords-summary.md'), summary);

  const n = (a: string) => rows.filter((r) => r.action === a).length;
  console.log(
    `\n${n('ok')} ok, ${n('check')} check, ${n('review')} review, ` +
      `${unchecked.filter((u) => u.problem === 'no coordinates').length} with no coordinates, ` +
      `${unchecked.filter((u) => u.problem !== 'no coordinates').length} failed to resolve.`,
  );
  console.log('Wrote reports/coords.csv, reports/coords-unchecked.csv and reports/coords-summary.md.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
