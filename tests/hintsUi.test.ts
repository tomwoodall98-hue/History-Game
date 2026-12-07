/**
 * Hints, played through the real App in a simulated browser (happy-dom) at
 * phone width, with a fake map and a fake stats server: the buttons and
 * their costs, the budget, the circle, hints surviving a reload, the reveal,
 * the review, the end screen, the share line and what is submitted; hints in
 * archive games and practice replays; the Almanac's hint figures; and the
 * preview banner (with nothing submitted).
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import type { Clock, LngLat, Puzzle, PuzzleMode, Question, SavedGame } from '../src/game/types.ts';
import type { Schedule } from '../src/game/schedule.ts';
import type { GlobeView } from '../src/map/GlobeView.ts';
import type { StatsService, Submission } from '../src/game/statsApi.ts';
import type { HintCircle } from '../src/game/hints.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const bank = JSON.parse(readFileSync(resolve(ROOT, 'src/data/questions.json'), 'utf8')) as Question[];
const schedule = JSON.parse(readFileSync(resolve(ROOT, 'src/data/schedule.json'), 'utf8')) as Schedule;

let mod: {
  App: typeof import('../src/ui/App.ts').App;
  dailyPuzzle: typeof import('../src/game/schedule.ts').dailyPuzzle;
  LocalStore: typeof import('../src/game/storage.ts').LocalStore;
  hints: typeof import('../src/game/hints.ts');
  almanac: typeof import('../src/game/almanac.ts');
};

before(async () => {
  GlobalRegistrator.register({ url: 'https://chronomap.test/', width: 390, height: 844 });
  const [ui, sched, storage, hints, almanac] = await Promise.all([
    import('../src/ui/App.ts'),
    import('../src/game/schedule.ts'),
    import('../src/game/storage.ts'),
    import('../src/game/hints.ts'),
    import('../src/game/almanac.ts'),
  ]);
  mod = { App: ui.App, dailyPuzzle: sched.dailyPuzzle, LocalStore: storage.LocalStore, hints, almanac };
});

after(async () => {
  await GlobalRegistrator.unregister();
});

const settle = async () => {
  for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0));
};

class FakeMap {
  element = document.createElement('div');
  private guess: LngLat | null = null;
  private pick: ((p: LngLat) => void) | null = null;
  /** The circle shown now, and every call. */
  circle: HintCircle | null = null;
  circles: (HintCircle | null)[] = [];
  fits: LngLat[][] = [];
  onPick(fn: (p: LngLat) => void) {
    this.pick = fn;
  }
  tap(p: LngLat) {
    this.pick?.(p);
  }
  setPickEnabled() {}
  setGuess(p: LngLat) {
    this.guess = p;
  }
  getGuess() {
    return this.guess;
  }
  setHintCircle(c: HintCircle | null) {
    this.circle = c;
    this.circles.push(c);
  }
  clearMarkers() {
    this.guess = null;
    this.circle = null;
  }
  clearReview() {}
  resetView() {}
  fitPoints(points: LngLat[]) {
    this.fits.push(points);
    return Promise.resolve();
  }
  showAnswer() {
    return Promise.resolve();
  }
  fitRectFor() {
    return { left: 0, top: 0, right: 390, bottom: 844 };
  }
  setInsets() {}
  showReview() {
    this.clearMarkers();
  }
  highlightReview() {}
  zoomBy() {}
}

class MemoryStorage {
  map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  clear() {
    this.map.clear();
  }
  getItem(k: string) {
    return this.map.get(k) ?? null;
  }
  key(i: number) {
    return [...this.map.keys()][i] ?? null;
  }
  removeItem(k: string) {
    this.map.delete(k);
  }
  setItem(k: string, v: string) {
    this.map.set(k, v);
  }
}

function fakeService() {
  const submitted: Submission[] = [];
  const service: StatsService = {
    submit: async (s) => {
      submitted.push(s);
      return true;
    },
    stats: async () => null,
    profile: async () => ({ username: 'Ada', games: 1 }),
    myResults: async () => [],
    claim: async () => ({ ok: false, reason: 'unavailable' }),
    leaderboard: async () => null,
  };
  return { service, submitted };
}

const TODAY = '2026-12-07';
const clock = (today: string): Clock => ({ todayKey: () => today, msUntilNext: () => 3_600_000 });
const text = (el: Element | null) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const button = (root: ParentNode, label: string | RegExp) =>
  Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find((b) => (typeof label === 'string' ? text(b) === label : label.test(text(b)))) ?? null;
const hintButton = (root: ParentNode) => root.querySelector<HTMLButtonElement>('.slip .hint-button');
const hintsLeftText = (root: ParentNode) => text(root.querySelector('.slip .hints-left'));

function puzzleFor(day: string, archive = false, mode: PuzzleMode = 'play'): Puzzle {
  return { ...mod.dailyPuzzle(bank, schedule, day), archive, mode };
}

function newApp(puzzle: Puzzle, storage: MemoryStorage, opts: { service?: StatsService | null; preview?: boolean; today?: string } = {}) {
  document.body.innerHTML = '<div id="app"></div>';
  const root = document.getElementById('app')!;
  const map = new FakeMap();
  const store = new mod.LocalStore(() => opts.today ?? TODAY, storage as unknown as Storage);
  const app = new mod.App(root, map as unknown as GlobeView, puzzle, store, clock(opts.today ?? TODAY), () => Promise.resolve(null), opts.service ?? null, null, null, null, {
    notice: null,
    preview: opts.preview,
  });
  app.start();
  return { app, root, map, store };
}

/** Marks the answer exactly (1,000 before hints), confirms, and moves on. */
async function playRound(root: HTMLElement, map: FakeMap, q: Question, last: boolean): Promise<void> {
  map.tap([q.lng, q.lat]);
  button(root, 'Confirm')!.click();
  await settle();
  button(root, last ? 'See results' : 'Next')!.click();
  await settle();
}

test('a daily game with hints: costs shown, the budget kept, the circle drawn, and every score and screen reflecting them', async () => {
  const storage = new MemoryStorage();
  const puzzle = puzzleFor(TODAY);
  const { service, submitted } = fakeService();
  const first = newApp(puzzle, storage, { service });
  await settle();
  button(first.root, 'Begin')!.click();
  await settle();
  const [q1, q2, q3] = puzzle.questions;

  // Round I: both hints.
  assert.equal(text(hintButton(first.root)), 'Hint: continent (−25%)');
  assert.equal(hintsLeftText(first.root), 'Hints left: 3');
  assert.equal(first.root.querySelector('.slip .hint-text'), null, 'nothing revealed yet');
  hintButton(first.root)!.click();
  assert.equal(text(first.root.querySelector('.slip .hint-text')), `💡 ${mod.hints.continentHintText(q1)}`);
  assert.equal(text(hintButton(first.root)), 'Hint: region (−50%)');
  assert.equal(hintsLeftText(first.root), 'Hints left: 2');
  assert.equal(first.map.circle, null, 'no circle for the continent hint');
  hintButton(first.root)!.click();
  assert.deepEqual(first.map.circle, mod.hints.hintCircle(q1), 'the question’s own circle');
  assert.ok(first.map.fits.length > 0, 'the globe turns to the circle');
  assert.match(text(first.root.querySelector('.slip .hint-circle-text')), /The answer lies somewhere in this circle, not necessarily at its centre\./);
  assert.equal(hintButton(first.root), null, 'no third hint in a round');
  assert.equal(hintsLeftText(first.root), 'Hints left: 1');

  // A reload can't take hints back: they are saved the moment they are taken.
  const again = newApp(puzzle, storage, { service });
  await settle();
  assert.equal(again.root.dataset.phase, 'guess');
  assert.equal(hintsLeftText(again.root), 'Hints left: 1');
  assert.deepEqual(again.map.circle, mod.hints.hintCircle(q1), 'the circle again');
  assert.ok(again.root.querySelector('.slip .hint-circle-text'));
  const { root, map } = again;

  map.tap([q1.lng, q1.lat]);
  button(root, 'Confirm')!.click();
  await settle();
  assert.equal(root.dataset.phase, 'reveal');
  const savedRound = () => (JSON.parse(storage.getItem('chronomap:v1')!).current as SavedGame).rounds;
  assert.deepEqual([savedRound()[0].score, savedRound()[0].hints], [500, 2], 'a perfect mark, halved');
  assert.equal(text(root.querySelector('.slip .hint-note')), '💡💡 Hints used: continent and region (−50%)');
  assert.equal(hintButton(root), null, 'no hints once the mark is confirmed');
  assert.deepEqual(map.circle, mod.hints.hintCircle(q1), 'the circle stays on the reveal');
  button(root, 'Next')!.click();
  await settle();
  assert.equal(map.circle, null, 'and goes with the next round');

  // Round II: the continent only, the last hint in the budget.
  assert.equal(hintsLeftText(root), 'Hints left: 1');
  hintButton(root)!.click();
  assert.equal(hintsLeftText(root), 'Hints left: 0');
  assert.equal(hintButton(root)?.disabled, true, 'the region hint needs one more than is left');
  await playRound(root, map, q2, false);
  const saved = JSON.parse(storage.getItem('chronomap:v1')!).current as SavedGame;
  assert.deepEqual(saved.rounds.map((r) => [r.score, r.hints]), [
    [500, 2],
    [750, 1],
  ]);

  // Round III onwards: none left.
  assert.equal(text(hintButton(root)), 'Hint: continent (−25%)');
  assert.equal(hintButton(root)!.disabled, true);
  hintButton(root)!.click();
  assert.equal(hintsLeftText(root), 'Hints left: 0');
  assert.equal(root.querySelector('.slip .hint-text'), null);
  await playRound(root, map, q3, false);
  for (const [i, q] of puzzle.questions.entries()) if (i >= 3) await playRound(root, map, q, i === puzzle.questions.length - 1);

  // The end screen.
  assert.equal(root.dataset.phase, 'results');
  assert.equal(savedRound().reduce((t, r) => t + r.score, 0), 6250);
  assert.equal(text(root.querySelector('.results-hints')), '💡 3 of 3 hints used');
  const rows = Array.from(root.querySelectorAll('.breakdown-row'));
  assert.equal(text(rows[0].querySelector('.b-score')), '💡💡500');
  assert.equal(text(rows[1].querySelector('.b-score')), '💡750');
  assert.equal(text(rows[2].querySelector('.b-score')), '1,000');
  assert.match(rows[0].getAttribute('aria-label')!, /500 points, 0 km away, with 2 hints/);
  assert.match(rows[1].getAttribute('aria-label')!, /with a hint/);

  // The share line.
  let copied = '';
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t: string) => void (copied = t) }, configurable: true });
  button(root, 'Copy text')!.click();
  await settle();
  assert.match(copied, /^Chronomap #\d+ — 6,250\/7,000 💡×3 🟧🟨🟩🟩🟩🟩🟩\nCan you beat me\? /u);

  // What was submitted: the reduced scores, and the hints per round.
  assert.equal(submitted.length, 1);
  assert.deepEqual(submitted[0].rounds, [500, 750, 1000, 1000, 1000, 1000, 1000]);
  assert.equal(submitted[0].total, 6250);
  assert.deepEqual(submitted[0].hints, [2, 1, 0, 0, 0, 0, 0]);

  // The review shows each round's hints, and the circle where the region hint was taken.
  (rows[0] as HTMLButtonElement).click();
  await settle();
  assert.equal(root.dataset.phase, 'review');
  assert.equal(text(root.querySelector('.slip .hint-note')), '💡💡 Hints used: continent and region (−50%)');
  assert.deepEqual(map.circle, mod.hints.hintCircle(q1));
  button(root, 'Next')!.click();
  await settle();
  assert.equal(text(root.querySelector('.slip .hint-note')), '💡 Hint used: continent (−25%)');
  assert.equal(map.circle, null);
  button(root, 'Next')!.click();
  await settle();
  assert.equal(root.querySelector('.slip .hint-note'), null);
});

test('hints can’t be taken while the mark is being confirmed', async () => {
  const storage = new MemoryStorage();
  const puzzle = puzzleFor(TODAY);
  document.body.innerHTML = '<div id="app"></div>';
  const root = document.getElementById('app')!;
  const map = new FakeMap();
  const store = new mod.LocalStore(() => TODAY, storage as unknown as Storage);
  // The country outlines take a while: the confirm waits for them.
  let release: (v: null) => void = () => {};
  const slow = new Promise<null>((r) => (release = r));
  const app = new mod.App(root, map as unknown as GlobeView, puzzle, store, clock(TODAY), () => slow, null, null, null, null, { notice: null });
  app.start();
  button(root, 'Begin')!.click();
  await settle();
  const q = puzzle.questions[0];
  map.tap([q.lng, q.lat]);
  button(root, 'Confirm')!.click();
  await settle();
  assert.equal(hintButton(root)!.disabled, true, 'disabled while confirming');
  hintButton(root)!.click();
  release(null);
  await settle();
  assert.equal(root.dataset.phase, 'reveal');
  const saved = JSON.parse(storage.getItem('chronomap:v1')!).current as SavedGame;
  assert.equal(saved.rounds[0].score, 1000, 'no hint slipped in');
  assert.equal(saved.rounds[0].hints, undefined);
  assert.equal(saved.pendingHints, undefined);
});

test('hints work in archive games and practice replays, kept in their own saves, never submitted', async () => {
  const day = '2026-12-01';
  const { service, submitted } = fakeService();

  // Archive.
  const storage = new MemoryStorage();
  const archive = puzzleFor(day, true);
  const a = newApp(archive, storage, { service });
  await settle();
  button(a.root, 'Begin')!.click();
  await settle();
  assert.equal(hintsLeftText(a.root), 'Hints left: 3');
  hintButton(a.root)!.click();
  await playRound(a.root, a.map, archive.questions[0], false);
  const stored = JSON.parse(storage.getItem('chronomap:v1')!);
  assert.deepEqual(stored.archive[day].rounds.map((r: { score: number; hints?: number }) => [r.score, r.hints]), [[750, 1]]);
  for (const [i, q] of archive.questions.entries()) if (i >= 1) await playRound(a.root, a.map, q, i === archive.questions.length - 1);
  assert.equal(JSON.parse(storage.getItem('chronomap:v1')!).archive[day].rounds.reduce((t: number, r: { score: number }) => t + r.score, 0), 6750);
  assert.equal(text(a.root.querySelector('.results-hints')), '💡 1 of 3 hints used');

  // Practice: a fresh budget, apart from the original.
  const practice = puzzleFor(day, true, 'practice');
  const p = newApp(practice, storage, { service });
  await settle();
  button(p.root, 'Begin practice')!.click();
  await settle();
  assert.equal(hintsLeftText(p.root), 'Hints left: 3', 'a replay starts with the full budget');
  hintButton(p.root)!.click();
  hintButton(p.root)!.click();
  assert.ok(p.map.circle);
  await playRound(p.root, p.map, practice.questions[0], false);
  const after = JSON.parse(storage.getItem('chronomap:v1')!);
  assert.deepEqual(after.practice.rounds.map((r: { score: number; hints?: number }) => [r.score, r.hints]), [[500, 2]]);
  assert.deepEqual(after.archive[day].rounds[0].hints, 1, 'the original is untouched');
  assert.equal(submitted.length, 0, 'archive and practice games never submit');
});

test('Your Almanac counts hints used, and averages with and without them', () => {
  const g = (dateKey: string, scores: number[], hints: number[]) => ({
    dateKey,
    puzzle: 1,
    via: 'daily' as const,
    scores,
    rounds: scores.map((score, i) => ({ questionId: bank[i].id, guess: [0, 0] as LngLat, distanceKm: 10, score, ...(hints[i] ? { hints: hints[i] } : {}) })),
  });
  const games = mod.almanac.mergeGames(
    [g('2026-12-01', [500, 750, 1000, 1000, 1000, 1000, 1000], [2, 1]), g('2026-12-02', [900, 900, 900, 900, 900, 900, 900], []), g('2026-12-03', [1000, 1000, 1000, 1000, 1000, 1000, 375], [0, 0, 0, 0, 0, 0, 1])],
    [{ date: '2026-12-04', total: 3500, rounds: [500, 500, 500, 500, 500, 500, 500], hints: [2, 0, 0, 0, 0, 0, 0], players: 3, percentile: 50 }],
    () => null,
  );
  const s = mod.almanac.summarise(games, new Map(bank.map((q) => [q.id, q])), '2026-12-07');
  assert.equal(s.hints.used, 3 + 0 + 1 + 2);
  assert.deepEqual(s.hints.withHints, { games: 3, average: (6250 + 6375 + 3500) / 3 });
  assert.deepEqual(s.hints.withoutHints, { games: 1, average: 6300 });
  const by = Object.fromEntries(s.hints.byHints.map((b) => [b.key, [b.rounds, b.average]]));
  assert.deepEqual(by[2], [2, 500]);
  assert.deepEqual(by[1], [2, (750 + 375) / 2]);
  assert.equal(by[0][0], 28 - 4);
});

test('a preview shows its banner and never submits', async () => {
  const { service, submitted } = fakeService();
  const storage = new MemoryStorage();
  const puzzle = puzzleFor(TODAY);
  const { root, map } = newApp(puzzle, storage, { service, preview: true });
  await settle();
  assert.equal(text(root.querySelector('.preview-banner')), 'Preview: scores are not saved to leaderboards');
  button(root, 'Begin')!.click();
  await settle();
  for (const [i, q] of puzzle.questions.entries()) await playRound(root, map, q, i === puzzle.questions.length - 1);
  assert.equal(root.dataset.phase, 'results');
  await settle();
  assert.equal(submitted.length, 0, 'nothing sent from a preview');

  const prod = newApp(puzzleFor(TODAY), new MemoryStorage(), { service });
  await settle();
  assert.equal(prod.root.querySelector('.preview-banner'), null, 'no banner on the production site');
});
