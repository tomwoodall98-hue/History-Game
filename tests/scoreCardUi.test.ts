/**
 * The score card through the real App, in a simulated browser at phone
 * width: the card first on the end screen with "Share your result" under
 * it, dropped in only as the game finishes; tapping the card or the button
 * shares the image and message; the fallback (the message alone and "Save
 * image") where images can't be shared, and the message copied where
 * nothing can be shared; the card redrawn once the percentile, a league
 * place and the username are in; "Share" in a review and from the list of
 * past puzzles.
 */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import type { Clock, LngLat, Puzzle, PuzzleMode, Question, SavedGame } from '../src/game/types.ts';
import type { Schedule } from '../src/game/schedule.ts';
import type { GlobeView } from '../src/map/GlobeView.ts';
import type { StatsService } from '../src/game/statsApi.ts';
import type { LeagueService } from '../src/game/leagueApi.ts';
import type { CardData } from '../src/game/scoreCard.ts';
import type { RenderedCard } from '../src/ui/scoreCard.ts';
import { BANDS } from '../src/game/stats.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const bank = JSON.parse(readFileSync(resolve(ROOT, 'src/data/questions.json'), 'utf8')) as Question[];
const schedule = JSON.parse(readFileSync(resolve(ROOT, 'src/data/schedule.json'), 'utf8')) as Schedule;

let mod: {
  App: typeof import('../src/ui/App.ts').App;
  dailyPuzzle: typeof import('../src/game/schedule.ts').dailyPuzzle;
  LocalStore: typeof import('../src/game/storage.ts').LocalStore;
};

before(async () => {
  GlobalRegistrator.register({ url: 'https://chronomap.test/', width: 390, height: 844 });
  const [ui, sched, storage] = await Promise.all([import('../src/ui/App.ts'), import('../src/game/schedule.ts'), import('../src/game/storage.ts')]);
  mod = { App: ui.App, dailyPuzzle: sched.dailyPuzzle, LocalStore: storage.LocalStore };
});

after(async () => {
  await GlobalRegistrator.unregister();
});

const settle = async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0));
};
/** Long enough for the card's redraw, which waits a moment for stats and standings to land together. */
const redraw = () => new Promise((r) => setTimeout(r, 200));

class FakeMap {
  element = document.createElement('div');
  private guess: LngLat | null = null;
  private pick: ((p: LngLat) => void) | null = null;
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
  showAnswer() {
    return Promise.resolve();
  }
  fitRectFor() {
    return { left: 0, top: 0, right: 390, bottom: 844 };
  }
  setInsets() {}
  showReview() {}
  highlightReview() {}
  zoomBy() {}
  showDots() {}
  selectDot() {}
  clearDots() {}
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

const TODAY = '2026-12-07';
const clock: Clock = { todayKey: () => TODAY, msUntilNext: () => 3_600_000 };
const text = (el: Element | null) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const button = (root: ParentNode, label: string) => Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find((b) => text(b) === label) ?? null;
const puzzleFor = (day: string, archive = false, mode: PuzzleMode = 'play'): Puzzle => ({ ...mod.dailyPuzzle(bank, schedule, day), archive, mode });

/** A renderer that draws nothing, but notes what it was asked to draw. */
function fakeCards() {
  const drawn: CardData[] = [];
  const cards = async (data: CardData): Promise<RenderedCard> => {
    drawn.push(data);
    const blob = new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' });
    return { data, blob, file: new File([blob], `chronomap-${data.puzzle}.png`, { type: 'image/png' }), url: `blob:card-${drawn.length}` };
  };
  return { drawn, cards };
}

/** navigator.share and canShare as a browser has them (or not), and the clipboard. */
function fakeNavigator(o: { share: boolean; files: boolean }) {
  const shared: ShareData[] = [];
  const copied: string[] = [];
  const set = (name: string, value: unknown) => Object.defineProperty(navigator, name, { value, configurable: true, writable: true });
  set('share', o.share ? async (d: ShareData) => void shared.push(d) : undefined);
  set('canShare', o.share ? (d?: ShareData) => (d?.files ? o.files : true) : undefined);
  set('clipboard', { writeText: async (t: string) => void copied.push(t) });
  return { shared, copied };
}

beforeEach(() => fakeNavigator({ share: false, files: false }));

/** A stats server whose day puts the player in the top 20%, and a league where they're 2nd. */
function fakeServer(username: string | null = 'Ada') {
  const submitted: unknown[] = [];
  const stats: StatsService = {
    submit: async (s) => (submitted.push(s), true),
    stats: async (date) => ({
      date,
      players: 10,
      average: 3500,
      histogram: Array.from({ length: BANDS }, (_, i) => (i === 8 ? 10 : 0)),
      questionAverages: [700, 600, 500, 500, 400, 400, 300],
      percentile: 80,
    }),
    profile: async () => ({ username, games: 3 }),
    myResults: async () => [],
    claim: async () => ({ ok: false, reason: 'unavailable' }),
    leaderboard: async () => null,
  };
  const leagues = {
    standings: async () => [{ id: '10000000-0000-4000-8000-000000000001', name: 'Office League', rank: 2, tied: false, players: 9, members: 9 }],
  } as unknown as LeagueService;
  return { stats, leagues, submitted };
}

function newApp(
  puzzle: Puzzle,
  storage: MemoryStorage,
  o: { cards?: ReturnType<typeof fakeCards>['cards'] | null; server?: ReturnType<typeof fakeServer> | null; preview?: boolean } = {},
) {
  document.body.innerHTML = '<div id="app"></div>';
  const root = document.getElementById('app')!;
  const map = new FakeMap();
  const store = new mod.LocalStore(() => TODAY, storage as unknown as Storage);
  const server = o.server ?? null;
  const app = new mod.App(root, map as unknown as GlobeView, puzzle, store, clock, () => Promise.resolve(null), server?.stats ?? null, null, null, null, {
    notice: null,
    leagues: server?.leagues ?? null,
    preview: o.preview,
    ...(o.cards !== undefined ? { cards: o.cards } : {}),
  });
  app.start();
  return { app, root, map, store };
}

async function playThrough(root: HTMLElement, map: FakeMap, puzzle: Puzzle): Promise<void> {
  button(root, puzzle.mode === 'practice' ? 'Begin practice' : 'Begin')!.click();
  await settle();
  for (const [i, q] of puzzle.questions.entries()) {
    // Spot on for the first three, then a long way off.
    map.tap(i < 3 ? [q.lng, q.lat] : [q.lng + 60, q.lat]);
    button(root, 'Confirm')!.click();
    await settle();
    button(root, i === puzzle.questions.length - 1 ? 'See results' : 'Next')!.click();
    await settle();
  }
}

function savedGame(puzzle: Puzzle, scores: number[], hints: number[] = []): SavedGame {
  return {
    dateKey: puzzle.dateKey,
    puzzle: puzzle.number,
    questionIds: puzzle.questions.map((q) => q.id),
    rounds: puzzle.questions.map((q, i) => ({ questionId: q.id, guess: [q.lng + 1, q.lat] as LngLat, distanceKm: 100, score: scores[i], ...(hints[i] ? { hints: hints[i] } : {}) })),
    pendingGuess: null,
    finished: true,
  };
}

// ---------------------------------------------------------- end screen ---

test('the end screen leads with the card and “Share your result”, dropped in as the game finishes', async () => {
  const nav = fakeNavigator({ share: true, files: true });
  const { drawn, cards } = fakeCards();
  const storage = new MemoryStorage();
  const puzzle = puzzleFor(TODAY);
  const server = fakeServer('Ada');
  const { root, map } = newApp(puzzle, storage, { cards, server });
  await settle();
  await playThrough(root, map, puzzle);
  assert.equal(root.dataset.phase, 'results');

  const panel = root.querySelector('.panel')!;
  const block = panel.firstElementChild as HTMLElement;
  assert.ok(block.classList.contains('share-card'), 'the card is the first thing on the end screen');
  assert.ok(block.classList.contains('share-card-hero'));
  const preview = block.querySelector<HTMLElement>('.card-preview')!;
  assert.ok(preview.classList.contains('card-drop'), 'dropped in like a stamped certificate');
  assert.equal(preview.querySelector('img')!.getAttribute('src')?.startsWith('blob:card-'), true, 'the drawn card is shown');
  const share = button(block, 'Share your result')!;
  assert.ok(share.classList.contains('big'), 'the large primary button');
  assert.ok(button(block, 'Copy text'), 'with “Copy text” beside it');
  assert.equal(button(block, 'Save image')!.hidden, true, 'no need to save: the image can be shared');
  for (const later of ['.breakdown', '.day-stats', '.league-standings']) {
    const el = panel.querySelector(later)!;
    assert.ok(block.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING, `above ${later}`);
  }
  assert.equal(drawn[0].kind, 'daily');
  assert.deepEqual(drawn[0].scores.slice(0, 3), [1000, 1000, 1000]);

  // The percentile, the league place and the name arrive after the finish: the card is redrawn with them.
  await redraw();
  const latest = drawn.at(-1)!;
  assert.equal(latest.topPercent, 20);
  assert.deepEqual(latest.league, { name: 'Office League', rank: 2, tied: false });
  assert.equal(latest.username, 'Ada');
  assert.ok(drawn.length <= 3, `drawn ${drawn.length} times, not once per update`);
  assert.equal(preview.querySelector('img')!.getAttribute('src'), `blob:card-${drawn.length}`, 'showing the latest');

  // The button shares the image and the message together.
  share.click();
  await settle();
  assert.equal(nav.shared.length, 1);
  assert.equal((nav.shared[0].files ?? [])[0]?.name, `chronomap-${puzzle.number}.png`);
  assert.match(nav.shared[0].text!, new RegExp(`^Chronomap #${puzzle.number} — 3,\\d{3}/7,000 🟩🟩🟩[🟩🟨🟧🟥]{4} · Top 20%\\nCan you beat me\\? https://chronomap.test/$`, 'u'));
  assert.equal(text(block.querySelector('.share-status')), 'Shared!');
  // So does tapping the card.
  preview.click();
  await settle();
  assert.equal(nav.shared.length, 2);
  // And Enter, from nowhere in particular: sharing is the screen's primary action.
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
  await settle();
  assert.equal(nav.shared.length, 3);
  // "Copy text" copies the message alone.
  button(block, 'Copy text')!.click();
  await settle();
  assert.deepEqual(nav.copied, [nav.shared[0].text]);
  assert.equal(text(block.querySelector('.share-status')), 'Copied!');

  // Coming back to the results later: the card again, without the drop.
  const again = newApp(puzzle, storage, { cards, server });
  await settle();
  assert.equal(again.root.dataset.phase, 'results');
  const card = again.root.querySelector('.panel')!.firstElementChild!;
  assert.ok(card.classList.contains('share-card'));
  assert.equal(card.querySelector('.card-preview')!.classList.contains('card-drop'), false);
});

test('the fallback: where images can’t be shared, the message goes alone and “Save image” downloads the card', async () => {
  const nav = fakeNavigator({ share: true, files: false });
  const { cards } = fakeCards();
  const storage = new MemoryStorage();
  const puzzle = puzzleFor(TODAY);
  const store = new mod.LocalStore(() => TODAY, storage as unknown as Storage);
  store.saveGame(savedGame(puzzle, [950, 700, 400, 100, 1000, 650, 300], [0, 0, 1, 0, 0, 2, 0]));
  const { root } = newApp(puzzle, storage, { cards });
  await settle();
  const block = root.querySelector<HTMLElement>('.share-card')!;
  const save = button(block, 'Save image')!;
  assert.equal(save.hidden, false, '“Save image” offered from the start');

  button(block, 'Share your result')!.click();
  await settle();
  assert.equal(nav.shared.length, 1);
  assert.equal(nav.shared[0].files, undefined, 'no image sent');
  assert.equal(nav.shared[0].text, `Chronomap #${puzzle.number} — 4,100/7,000 💡×3 🟩🟨🟧🟥🟩🟨🟧\nCan you beat me? https://chronomap.test/`);
  assert.equal(text(block.querySelector('.share-status')), 'Shared! Save the image to send your card too.');

  // Save image: a download of the PNG.
  const clicked: HTMLAnchorElement[] = [];
  const original = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
    clicked.push(this);
  };
  try {
    save.click();
  } finally {
    HTMLAnchorElement.prototype.click = original;
  }
  assert.equal(clicked.length, 1);
  assert.equal(clicked[0].getAttribute('download'), `chronomap-${puzzle.number}.png`);
  assert.match(clicked[0].getAttribute('href')!, /^blob:card-/);
  assert.equal(text(block.querySelector('.share-status')), 'Image saved');
});

test('with no Web Share API the message is copied; with no canvas, the message is all there is', async () => {
  const nav = fakeNavigator({ share: false, files: false });
  const storage = new MemoryStorage();
  const puzzle = puzzleFor(TODAY);
  new mod.LocalStore(() => TODAY, storage as unknown as Storage).saveGame(savedGame(puzzle, [1000, 1000, 1000, 1000, 1000, 1000, 1000]));

  // A card, but nowhere to share it: copied, and the image offered to save.
  const { cards } = fakeCards();
  const withCard = newApp(puzzle, storage, { cards });
  await settle();
  button(withCard.root, 'Share your result')!.click();
  await settle();
  assert.deepEqual(nav.copied, [`Chronomap #${puzzle.number} — 7,000/7,000 🟩🟩🟩🟩🟩🟩🟩\nCan you beat me? https://chronomap.test/`]);
  assert.equal(text(withCard.root.querySelector('.share-status')), 'Copied! Save the image to send your card too.');
  assert.equal(button(withCard.root, 'Save image')!.hidden, false);

  // No card at all (this simulated browser has no canvas, like a very old one): no preview, the message still goes.
  const plain = newApp(puzzle, storage);
  await settle();
  assert.equal(plain.root.querySelector<HTMLElement>('.card-preview')!.hidden, true);
  assert.equal(button(plain.root, 'Save image')!.hidden, true);
  button(plain.root, 'Share your result')!.click();
  await settle();
  assert.equal(nav.copied.length, 2);
  assert.equal(text(plain.root.querySelector('.share-status')), 'Copied!');
});

test('archive and practice games make cards labelled as such; a preview shares without writing anything', async () => {
  const day = '2026-12-01';
  const { drawn, cards } = fakeCards();
  const server = fakeServer('Ada');

  // Archive, on a preview site.
  const archive = puzzleFor(day, true);
  const a = newApp(archive, new MemoryStorage(), { cards, server, preview: true });
  await settle();
  await playThrough(a.root, a.map, archive);
  await redraw();
  assert.equal(drawn.at(-1)!.kind, 'archive');
  assert.equal(drawn.at(-1)!.today, false);
  assert.equal(drawn.at(-1)!.league, null);
  assert.equal(server.submitted.length, 0, 'nothing written from a preview');
  const nav = fakeNavigator({ share: false, files: false });
  button(a.root, 'Copy text')!.click();
  await settle();
  assert.match(nav.copied[0], new RegExp(`^Chronomap #${archive.number} · Archive — .*\\nCan you beat me\\? https://chronomap.test/\\?day=${day}$`, 'u'));

  // Practice.
  const storage = new MemoryStorage();
  new mod.LocalStore(() => TODAY, storage as unknown as Storage).saveGame(savedGame({ ...archive, archive: false }, [500, 500, 500, 500, 500, 500, 500]));
  const practice = puzzleFor(day, true, 'practice');
  const p = newApp(practice, storage, { cards, server });
  await settle();
  await playThrough(p.root, p.map, practice);
  await redraw();
  assert.equal(drawn.at(-1)!.kind, 'practice');
  assert.equal(drawn.at(-1)!.topPercent, null);
  assert.ok(p.root.querySelector('.panel')!.firstElementChild!.classList.contains('share-card'));
});

// ------------------------------------------------- review and the ledger ---

test('a review offers “Share” for the day, below its total', async () => {
  const { drawn, cards } = fakeCards();
  const storage = new MemoryStorage();
  const day = '2026-12-01';
  const puzzle = puzzleFor(day);
  new mod.LocalStore(() => day, storage as unknown as Storage).saveGame(savedGame(puzzle, [900, 800, 700, 600, 500, 400, 300], [1]));
  const { root } = newApp(puzzleFor(day, true, 'review'), storage, { cards });
  await settle();
  button(root, 'Done')?.click();
  for (let i = 0; i < 7 && root.dataset.phase === 'review'; i++) {
    (button(root, 'Done') ?? button(root, 'Next'))!.click();
    await settle();
  }
  assert.equal(root.dataset.phase, 'results');
  const block = root.querySelector<HTMLElement>('.share-card')!;
  assert.ok(block.classList.contains('share-card-compact'));
  assert.equal(root.querySelector('.panel')!.firstElementChild!.classList.contains('share-card'), false, 'not the first thing in a review');
  assert.ok(button(block, 'Share'));
  assert.equal(button(root, 'Step through again')!.classList.contains('primary'), true, 'stepping through stays the primary action');
  assert.equal(drawn.at(-1)!.kind, 'daily', 'played on the day');
  assert.deepEqual(drawn.at(-1)!.hints, [1, 0, 0, 0, 0, 0, 0]);
  const nav = fakeNavigator({ share: true, files: true });
  button(block, 'Share')!.click();
  await settle();
  assert.match(nav.shared[0].text!, new RegExp(`^Chronomap #${puzzle.number} — 4,200/7,000 💡×1 .*\\nCan you beat me\\? https://chronomap.test/\\?day=${day}$`, 'u'));
});

test('“Share” beside a finished day in the list of past puzzles opens its card', async () => {
  const { drawn, cards } = fakeCards();
  const storage = new MemoryStorage();
  const day = '2026-12-02';
  const puzzle = puzzleFor(day);
  new mod.LocalStore(() => day, storage as unknown as Storage).saveGame(savedGame(puzzle, [1000, 900, 800, 700, 600, 500, 400], [0, 2]));
  const { root } = newApp(puzzleFor(TODAY), storage, { cards });
  await settle();
  button(root.querySelector('.panel')!, 'Past puzzles')!.click();
  assert.equal(root.dataset.phase, 'ledger');
  const shares = Array.from(root.querySelectorAll<HTMLButtonElement>('.ledger-share'));
  assert.equal(shares.length, 1, 'only finished days');
  assert.match(shares[0].getAttribute('aria-label')!, new RegExp(`^Share your result for No\\. ${puzzle.number}, `));
  shares[0].click();
  await settle();
  const sheet = root.querySelector<HTMLDialogElement>('dialog.share-sheet')!;
  assert.equal(sheet.open, true);
  assert.equal(text(sheet.querySelector('.share-sheet-title')), `Share No. ${puzzle.number}`);
  assert.deepEqual(
    [drawn.at(-1)!.kind, drawn.at(-1)!.today, drawn.at(-1)!.scores, drawn.at(-1)!.hints],
    ['daily', false, [1000, 900, 800, 700, 600, 500, 400], [0, 2, 0, 0, 0, 0, 0]],
  );
  const nav = fakeNavigator({ share: false, files: false });
  button(sheet, 'Copy text')!.click();
  await settle();
  assert.equal(nav.copied[0], `Chronomap #${puzzle.number} — 4,900/7,000 💡×2 🟩🟩🟨🟨🟨🟧🟧\nCan you beat me? https://chronomap.test/?day=${day}`);
  // Escape closes the sheet, and only the sheet.
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  sheet.dispatchEvent(new Event('cancel', { cancelable: true }));
  assert.equal(root.querySelector('dialog.share-sheet'), null);
  assert.equal(root.dataset.phase, 'ledger', 'the list of past puzzles is still open');
});
