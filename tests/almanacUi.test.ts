/**
 * "Your Almanac" through the real App in a simulated browser (happy-dom),
 * with a fake map and a fake stats server: how it is reached, the daily /
 * archive toggle, the server's results merged in, the map of guesses with
 * Read more, and that it never shows an event the player hasn't played.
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
import type { ServerResult, StatsService } from '../src/game/statsApi.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const bank = JSON.parse(readFileSync(resolve(ROOT, 'src/data/questions.json'), 'utf8')) as Question[];
const schedule = JSON.parse(readFileSync(resolve(ROOT, 'src/data/schedule.json'), 'utf8')) as Schedule;

let mod: {
  App: typeof import('../src/ui/App.ts').App;
  dailyPuzzle: typeof import('../src/game/schedule.ts').dailyPuzzle;
  scheduledIds: typeof import('../src/game/schedule.ts').scheduledIds;
  LocalStore: typeof import('../src/game/storage.ts').LocalStore;
  addDays: typeof import('../src/game/daily.ts').addDays;
};

before(async () => {
  GlobalRegistrator.register({ url: 'https://chronomap.test/', width: 390, height: 844 });
  const [ui, sched, storage, daily] = await Promise.all([
    import('../src/ui/App.ts'),
    import('../src/game/schedule.ts'),
    import('../src/game/storage.ts'),
    import('../src/game/daily.ts'),
  ]);
  mod = { App: ui.App, dailyPuzzle: sched.dailyPuzzle, scheduledIds: sched.scheduledIds, LocalStore: storage.LocalStore, addDays: daily.addDays };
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
  dots: { p: LngLat; grade: string }[] = [];
  private dotTap: ((i: number) => void) | null = null;
  selected: number | null = null;
  answers: LngLat[] = [];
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
  setHintCircle() {}
  clearMarkers() {
    this.guess = null;
  }
  clearReview() {}
  resetView() {}
  fitPoints() {
    return Promise.resolve();
  }
  showAnswer(answer: LngLat) {
    this.answers.push(answer);
    return Promise.resolve();
  }
  fitRectFor() {
    return { left: 0, top: 0, right: 390, bottom: 844 };
  }
  setInsets() {}
  showReview() {}
  highlightReview() {}
  zoomBy() {}
  showDots(dots: { p: LngLat; grade: string }[], onTap: (i: number) => void) {
    this.dots = dots;
    this.dotTap = onTap;
  }
  tapDot(i: number) {
    this.dotTap?.(i);
  }
  selectDot(i: number | null) {
    this.selected = i;
  }
  clearDots() {
    this.dots = [];
    this.dotTap = null;
  }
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

const TODAY = '2026-11-25';
const clock = (today: string): Clock => ({ todayKey: () => today, msUntilNext: () => 3_600_000 });
const button = (root: ParentNode, text: string) =>
  Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find((b) => b.textContent?.trim() === text) ?? null;
const text = (el: Element | null) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();

function puzzleFor(day: string, archive: boolean, mode: PuzzleMode = 'play'): Puzzle {
  return { ...mod.dailyPuzzle(bank, schedule, day), archive, mode };
}

function finishedGame(puzzle: Puzzle, score = 600): SavedGame {
  return {
    dateKey: puzzle.dateKey,
    puzzle: puzzle.number,
    questionIds: puzzle.questions.map((q) => q.id),
    rounds: puzzle.questions.map((q, i) => ({ questionId: q.id, guess: [q.lng + 2, q.lat], distanceKm: 150 + i, score: score + i })),
    pendingGuess: null,
    finished: true,
  };
}

function fakeService(results: ServerResult[]) {
  const asked: string[] = [];
  const service: StatsService = {
    submit: async () => true,
    stats: async () => null,
    profile: async () => ({ username: 'Ada', games: results.length }),
    claim: async (_id, username) => ({ ok: true, username }),
    leaderboard: async () => null,
    myResults: async (id) => {
      asked.push(id);
      return results;
    },
  };
  return { service, asked };
}

function newApp(puzzle: Puzzle, storage: MemoryStorage, service: StatsService | null = null) {
  document.body.innerHTML = '<div id="app"></div>';
  const root = document.getElementById('app')!;
  const map = new FakeMap();
  const store = new mod.LocalStore(() => TODAY, storage as unknown as Storage);
  const almanacBank = { questions: bank, scheduledIds: (day: string) => mod.scheduledIds(schedule, day) };
  const app = new mod.App(root, map as unknown as GlobeView, puzzle, store, clock(TODAY), () => Promise.resolve(null), service, null, null, almanacBank, { notice: null });
  return { app, root, map, store };
}

/** Today's daily finished; an archive day finished; another day replayed as practice. */
function seed(storage: MemoryStorage) {
  const store = new mod.LocalStore(() => TODAY, storage as unknown as Storage);
  store.saveGame(finishedGame(puzzleFor(TODAY, false), 600));
  const archiveDay = mod.addDays(TODAY, -3);
  store.saveArchiveGame(finishedGame(puzzleFor(archiveDay, true), 300));
  const practiceDay = mod.addDays(TODAY, -6);
  store.savePracticeGame(finishedGame(puzzleFor(practiceDay, true, 'practice'), 900));
  return { archiveDay, practiceDay };
}

/** The page's own Close (the hidden slip may hold another). */
const closePanel = (root: ParentNode) => root.querySelector<HTMLButtonElement>('.panel-almanac > .ink-button.primary')!.click();

const headline = (root: ParentNode) =>
  Object.fromEntries(Array.from(root.querySelectorAll('.almanac-headline div')).map((d) => [text(d.querySelector('dt')), text(d.querySelector('dd'))]));

test('the end screen opens the almanac: daily only by default, archive on request, never practice', async () => {
  const storage = new MemoryStorage();
  const { archiveDay, practiceDay } = seed(storage);
  const { app, root, map } = newApp(puzzleFor(TODAY, false), storage);
  app.start();
  await settle();
  assert.equal(root.dataset.phase, 'results');
  button(root, 'Your Almanac')!.click();
  await settle();
  assert.equal(root.dataset.phase, 'almanac');
  assert.equal(text(root.querySelector('.results-title')), 'Your Almanac');
  const daily = headline(root);
  assert.equal(daily.Played, '1');
  assert.equal(daily.Average, '4,221', '600 + 601 + … + 606');
  assert.equal(daily.Streak, '1 day running');
  assert.equal(button(root, 'Daily only')!.getAttribute('aria-pressed'), 'true');
  assert.equal(root.querySelectorAll('.almanac-table').length, 3, 'by difficulty, era and region');
  assert.ok(root.querySelector('.stats-plate svg[aria-label^="Histogram of your 1 game"]'));
  assert.ok(root.querySelector('.stats-plate svg[aria-label^="Line chart"]'));

  button(root, 'Include archive')!.click();
  assert.equal(headline(root).Played, '2');
  assert.equal(headline(root).Streak, '1 day running', 'archive games never count towards a streak');

  // The map of guesses: the archive day's and today's marks, none from practice.
  button(root, 'Your guesses on the globe')!.click();
  await settle();
  assert.equal(root.dataset.phase, 'almanac-map');
  assert.equal(map.dots.length, 14);
  const played = new Set([...puzzleFor(TODAY, false).questions, ...puzzleFor(archiveDay, true).questions].map((q) => q.event));
  const practised = puzzleFor(practiceDay, true).questions.map((q) => q.event);

  // Step through every mark: each is a played question, newest first.
  button(root, 'Latest mark')!.click();
  const first = text(root.querySelector('.slip h2'));
  assert.ok(first.startsWith(puzzleFor(TODAY, false).questions[0].event), first);
  for (let i = 1; i < 14; i++) {
    map.tapDot(i);
    const event = text(root.querySelector('.slip h2')).split(' — ')[0];
    assert.ok(played.has(event), `mark ${i} is a played event: ${event}`);
    assert.ok(!practised.includes(event) || played.has(event));
  }
  assert.equal(map.selected, 13);
  assert.equal(button(root, 'Older')!.disabled, true, 'the oldest mark is the last');

  // Read more opens the gazetteer on that event.
  button(root, 'Read more')!.click();
  const gz = root.querySelector<HTMLDialogElement>('dialog.gazetteer')!;
  assert.equal(text(gz.querySelector('.gz-title')), text(root.querySelector('.slip h2')).split(' — ')[0]);
  gz.close();

  // Escape goes back to the almanac, with the toggle as it was; Close back to the results.
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  await settle();
  assert.equal(root.dataset.phase, 'almanac');
  assert.equal(map.dots.length, 0, 'the dots go with the map');
  assert.equal(headline(root).Played, '2');
  closePanel(root);
  assert.equal(root.dataset.phase, 'results');
});

test('the masthead reaches the almanac mid-game, and Close goes back to the question', async () => {
  const storage = new MemoryStorage();
  const { archiveDay } = seed(storage);
  // Playing an older day from the archive, part way through.
  const day = mod.addDays(TODAY, -10);
  const puzzle = puzzleFor(day, true);
  const { app, root } = newApp(puzzle, storage);
  app.start();
  await settle();
  button(root, 'Begin')!.click();
  await settle();
  assert.equal(root.dataset.phase, 'guess');
  const link = root.querySelector<HTMLButtonElement>('.masthead .almanac-link')!;
  assert.equal(text(link), 'Your Almanac');
  link.click();
  await settle();
  assert.equal(root.dataset.phase, 'almanac');
  button(root, 'Include archive')!.click();
  // Nothing from the day in play: it isn't finished.
  assert.equal(headline(root).Played, '2');
  const dates = [TODAY, archiveDay];
  assert.ok(!dates.includes(day));
  closePanel(root);
  assert.equal(root.dataset.phase, 'guess');
  assert.equal(text(root.querySelector('.slip .event')), puzzle.questions[0].event);
});

test('with a player id, the server’s daily results are merged in, each day once', async () => {
  const storage = new MemoryStorage();
  seed(storage);
  const today = finishedGame(puzzleFor(TODAY, false), 600);
  const elsewhere = mod.addDays(TODAY, -1);
  const results: ServerResult[] = [
    // Yesterday, played on another device.
    { date: elsewhere, total: 3500, rounds: [500, 500, 500, 500, 500, 500, 500], players: 9, percentile: 40 },
    // Today, also on this device.
    { date: TODAY, total: 4221, rounds: today.rounds.map((r) => r.score), players: 12, percentile: 75 },
  ];
  const { service, asked } = fakeService(results);
  const { app, root, store } = newApp(puzzleFor(TODAY, false), storage, service);
  app.start();
  await settle();
  button(root, 'Your Almanac')!.click();
  await settle();
  assert.deepEqual(asked, [store.playerId()]);
  const h = headline(root);
  assert.equal(h.Played, '2', 'yesterday from the server, today from both: two games');
  assert.equal(h.Streak, '2 days running');
  assert.equal(h.Percentile, '57th on average, over 2 days');
  assert.match(text(root.querySelector('.almanac-status')), /every device that shares your recovery code/);
  // Yesterday's rounds have no positions, so only today's are on the map.
  assert.match(text(root.querySelector('.almanac-section:last-child')), /7 marks on the globe/);
  assert.match(text(root.querySelector('.almanac-section:last-child')), /7 rounds aren’t on the map/);

  // Opened again within the minute: no second request.
  closePanel(root);
  button(root, 'Your Almanac')!.click();
  await settle();
  assert.equal(asked.length, 1);
});

test('an empty almanac says so', async () => {
  const storage = new MemoryStorage();
  const { app, root } = newApp(puzzleFor(TODAY, false), storage);
  app.start();
  await settle();
  button(root, 'Your Almanac')!.click();
  await settle();
  assert.match(text(root.querySelector('.almanac-empty')), /empty for now/);
});
