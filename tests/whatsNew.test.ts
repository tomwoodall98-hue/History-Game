/**
 * "What's new": the data file checks out; the rules for when it opens
 * (returning players only, until it expires or is closed, once per version
 * and device); the username item only for players without a name; and,
 * through the real App in a simulated browser at phone width, the notice,
 * its ways of closing, the "What's new" links and each item's button.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import type { Clock, LngLat, Puzzle, Question, SavedGame } from '../src/game/types.ts';
import type { Schedule } from '../src/game/schedule.ts';
import type { GlobeView } from '../src/map/GlobeView.ts';
import type { StatsService } from '../src/game/statsApi.ts';
import type { LeagueService } from '../src/game/leagueApi.ts';
import type { LeagueSummary } from '../src/game/leagues.ts';
import { MAX_LEAGUES_PER_PLAYER, MAX_LEAGUE_MEMBERS } from '../src/game/leagues.ts';
import { noticeDue, parseNotice, visibleItems, type Notice, type NoticeAction } from '../src/game/whatsNew.ts';
import { LocalStore, parseStored } from '../src/game/storage.ts';
import { HINTS_PER_GAME, hintButtonLabel } from '../src/game/hints.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const bank = JSON.parse(readFileSync(resolve(ROOT, 'src/data/questions.json'), 'utf8')) as Question[];
const schedule = JSON.parse(readFileSync(resolve(ROOT, 'src/data/schedule.json'), 'utf8')) as Schedule;
const raw = JSON.parse(readFileSync(resolve(ROOT, 'src/data/whatsNew.json'), 'utf8')) as unknown;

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

// ---------------------------------------------------------- the data ---

test('the data file is a valid notice: the December 2026 hints announcement, with score cards added', () => {
  const n = parseNotice(raw);
  assert.equal(n.version, '2026-12-hints');
  assert.equal(n.showUntil, '2026-12-21', '14 days after hints were released on 7 December');
  assert.equal(n.heading, 'Notice to Explorers');
  assert.equal(n.intro, 'Score cards and hints are the newest instruments in the expedition kit. The others below arrived lately too.');
  assert.deepEqual(
    n.items.map((i) => [i.title, i.action?.label, i.action?.target, i.showIf]),
    [
      ['Score cards', 'Play today’s puzzle to get your card', 'play-today', undefined],
      ['Hints', undefined, undefined, undefined],
      ['Friend leagues', 'Start a league', 'start-league', undefined],
      ['Your Almanac', 'Open my Almanac', 'almanac', undefined],
      ['Usernames and leaderboards', 'Claim a username', 'claim-username', 'no-username'],
      ['Review and replay', 'Open the Archive', 'archive', undefined],
    ],
  );
  for (const item of n.items) assert.ok(item.howTo.length > 20, `${item.id} says how`);
  // The hints item: the costs, the budget, and the real button labels (as App.ts and hints.ts make them).
  // The score card item: no spoilers, and the real labels (as ui/share.ts and App.ts make them).
  const card = n.items[0];
  assert.match(card.description, /nothing that gives the answers away/);
  for (const label of ['Share your result', 'Copy text', 'Past puzzles', 'Share']) assert.ok(card.howTo.includes(`“${label}”`), label);
  const hints = n.items[1];
  assert.match(hints.description, /quarter of the round’s points/);
  assert.match(hints.description, /halves them/);
  assert.match(hints.description, /three hints a game/);
  assert.match(hints.description, /up to two a round/);
  assert.ok(hints.howTo.includes(`“${hintButtonLabel(1)}”`), 'the continent button, cost and all');
  assert.ok(hints.howTo.includes(`“${hintButtonLabel(2)}”`), 'the region button');
  assert.match(hints.howTo, /“Hints left”/);
  assert.match(hints.howTo, /“Confirm”/);
  assert.equal(HINTS_PER_GAME, 3, 'the notice says three');
});

test('a malformed notice is refused, naming the problem', () => {
  const good = parseNotice(raw);
  const bad = (change: (n: Record<string, unknown>) => void, pattern: RegExp) => {
    const copy = structuredClone(good) as unknown as Record<string, unknown>;
    change(copy);
    assert.throws(() => parseNotice(copy), pattern);
  };
  bad((n) => delete n.version, /version/);
  bad((n) => (n.showUntil = '14 December'), /showUntil/);
  bad((n) => (n.items = []), /items/);
  bad((n) => ((n.items as Record<string, unknown>[])[0].howTo = ''), /howTo/);
  bad((n) => ((n.items as Record<string, unknown>[])[1].id = 'score-card'), /duplicate/);
  bad((n) => ((n.items as Record<string, unknown>[])[0].action = { label: 'Go', target: 'moon' }), /target/);
  bad((n) => ((n.items as Record<string, unknown>[])[0].showIf = 'tuesdays'), /showIf/);
  assert.throws(() => parseNotice(null));
});

// --------------------------------------------------------- the rules ---

const notice = parseNotice(raw);

test('it opens by itself only for returning players, until it expires or is closed', () => {
  const due = (o: Partial<Parameters<typeof noticeDue>[1]>) => noticeDue(notice, { todayKey: '2026-12-07', returning: true, dismissed: false, ...o });
  assert.equal(due({}), true);
  assert.equal(due({ returning: false }), false, 'never for first-time players');
  assert.equal(due({ dismissed: true }), false, 'never again once closed');
  assert.equal(due({ todayKey: '2026-12-21' }), true, 'up to and including showUntil');
  assert.equal(due({ todayKey: '2026-12-22' }), false, 'not after it');
  assert.equal(due({ todayKey: '2027-01-01' }), false);
});

test('the username item shows only for a player known to have no name; unavailable features are left out', () => {
  const ids = (username: string | null | undefined, missing: NoticeAction[] = []) =>
    visibleItems(notice, { username, available: (t) => !missing.includes(t) }).map((i) => i.id);
  assert.deepEqual(ids(null), ['score-card', 'hints', 'leagues', 'almanac', 'usernames', 'archive']);
  assert.deepEqual(ids('Ada'), ['score-card', 'hints', 'leagues', 'almanac', 'archive'], 'hidden for a player with a name');
  assert.deepEqual(ids(undefined), ['score-card', 'hints', 'leagues', 'almanac', 'archive'], 'and while the name isn’t known yet');
  assert.deepEqual(ids(null, ['start-league', 'claim-username']), ['score-card', 'hints', 'almanac', 'archive'], 'no server: no leagues or names');
});

test('dismissals are kept per version on the device, and survive bad data', () => {
  const mem = new MemoryStorage();
  const a = new LocalStore(() => '2026-12-07', mem as unknown as Storage);
  assert.equal(a.noticeDismissed('2026-12-leagues'), false);
  a.dismissNotice('2026-12-leagues');
  a.dismissNotice('2026-12-leagues');
  const b = new LocalStore(() => '2026-12-07', mem as unknown as Storage);
  assert.equal(b.noticeDismissed('2026-12-leagues'), true, 'remembered on reload');
  assert.equal(b.noticeDismissed('2027-03-something-else'), false, 'a new version shows again');
  assert.deepEqual(JSON.parse(mem.getItem('chronomap:v1')!).noticesDismissed, ['2026-12-leagues'], 'kept once');
  assert.deepEqual(parseStored(JSON.stringify({ noticesDismissed: 'nope' })).noticesDismissed, []);
  assert.deepEqual(parseStored(JSON.stringify({ noticesDismissed: ['a', 3, null, 'b'] })).noticesDismissed, ['a', 'b']);
});

// ---------------------------------------------------- through the App ---

let mod: {
  App: typeof import('../src/ui/App.ts').App;
  dailyPuzzle: typeof import('../src/game/schedule.ts').dailyPuzzle;
  scheduledIds: typeof import('../src/game/schedule.ts').scheduledIds;
};

before(async () => {
  GlobalRegistrator.register({ url: 'https://chronomap.test/', width: 390, height: 844 });
  const [ui, sched] = await Promise.all([import('../src/ui/App.ts'), import('../src/game/schedule.ts')]);
  mod = { App: ui.App, dailyPuzzle: sched.dailyPuzzle, scheduledIds: sched.scheduledIds };
});

after(async () => {
  await GlobalRegistrator.unregister();
});

const settle = async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0));
};

class FakeMap {
  element = document.createElement('div');
  onPick() {}
  setPickEnabled() {}
  setGuess() {}
  getGuess() {
    return null;
  }
  setHintCircle() {}
  clearMarkers() {}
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

const TODAY = '2026-12-07';
const YESTERDAY = '2026-12-06';
const clockOn = (day: string): Clock => ({ todayKey: () => day, msUntilNext: () => 3_600_000 });
const text = (el: Element | null) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const buttonIn = (root: ParentNode, label: string) =>
  Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find((b) => text(b) === label) ?? null;

function finishedGame(puzzle: Puzzle): SavedGame {
  return {
    dateKey: puzzle.dateKey,
    puzzle: puzzle.number,
    questionIds: puzzle.questions.map((q) => q.id),
    rounds: puzzle.questions.map((q) => ({ questionId: q.id, guess: [q.lng + 1, q.lat] as LngLat, distanceKm: 100, score: 700 })),
    pendingGuess: null,
    finished: true,
  };
}

/** A server with names and leagues, just enough for the notice's buttons. */
function fakeServer(username: string | null) {
  const s = { username, leagues: [] as LeagueSummary[], calls: [] as string[] };
  const stats: StatsService = {
    submit: async () => true,
    stats: async () => null,
    profile: async () => ({ username: s.username, games: 1 }),
    claim: async (_id, name) => {
      s.username = name;
      return { ok: true, username: name };
    },
    leaderboard: async () => null,
    myResults: async () => [],
  };
  const no = async () => ({ ok: false as const, reason: 'not-owner' as const });
  const leagues: LeagueService = {
    mine: async () => ({ leagues: s.leagues, max: MAX_LEAGUES_PER_PLAYER, maxMembers: MAX_LEAGUE_MEMBERS }),
    preview: async () => 'not-found',
    create: async (_me, name) => {
      s.calls.push(`create ${name}`);
      const league = { id: '10000000-0000-4000-8000-000000000001', name, code: 'ABC123', owner: true, ownerName: s.username!, members: 1 };
      s.leagues = [league];
      return { ok: true, league, already: false };
    },
    join: no,
    leave: no,
    members: async () => 'gone',
    rename: no,
    newCode: no,
    remove: no,
    delete: no,
    board: async () => 'gone',
    standings: async () => [],
  };
  return { s, stats, leagues };
}

interface Setup {
  /** A past result on the device: a returning player. */
  returning?: boolean;
  day?: string;
  storage?: MemoryStorage;
  /** null: no server at all (no names, no leagues). */
  username?: string | null;
  server?: boolean;
  notice?: Notice;
}

async function newApp(o: Setup = {}) {
  const day = o.day ?? TODAY;
  document.body.innerHTML = '<div id="app"></div>';
  const root = document.getElementById('app')!;
  const storage = o.storage ?? new MemoryStorage();
  const store = new LocalStore(() => day, storage as unknown as Storage);
  if (o.returning) store.saveGame(finishedGame({ ...mod.dailyPuzzle(bank, schedule, YESTERDAY), archive: false, mode: 'play' }));
  const puzzle: Puzzle = { ...mod.dailyPuzzle(bank, schedule, day), archive: false, mode: 'play' };
  const server = fakeServer(o.username ?? null);
  const withServer = o.server !== false;
  const almanacBank = { questions: bank, scheduledIds: (d: string) => mod.scheduledIds(schedule, d) };
  const app = new mod.App(
    root,
    new FakeMap() as unknown as GlobeView,
    puzzle,
    store,
    clockOn(day),
    () => Promise.resolve(null),
    withServer ? server.stats : null,
    null,
    null,
    almanacBank,
    { leagues: withServer ? server.leagues : null, ...(o.notice ? { notice: o.notice } : {}) },
  );
  app.start();
  await settle();
  const dialog = root.querySelector<HTMLDialogElement>('dialog.whats-new')!;
  return { app, root, dialog, storage, store, server };
}

const itemTitles = (dialog: HTMLDialogElement) => Array.from(dialog.querySelectorAll('.wn-item-title')).map((t) => text(t).replace(/^[IVX]+\. /, ''));

test('a first-time player never sees it by itself, but the link opens it', async () => {
  const { root, dialog, store } = await newApp({ returning: false });
  assert.equal(root.dataset.phase, 'start');
  assert.ok(dialog, 'the notice is on the page');
  assert.equal(dialog.open, false, 'not shown to a first-time player');
  // The start screen's link (the masthead is hidden there) and the masthead's, for mid-game.
  assert.ok(root.querySelector('.masthead .whats-new-link'), 'a What’s new link in the masthead');
  buttonIn(root.querySelector('.panel')!, 'What’s new')!.click();
  assert.equal(dialog.open, true, 'opened from the link');
  assert.equal(text(dialog.querySelector('.wn-title')), 'Notice to Explorers');
  buttonIn(dialog, 'Got it')!.click();
  assert.equal(dialog.open, false);
  assert.equal(store.noticeDismissed('2026-12-hints'), true);
});

test('a returning player sees it over the start screen, once: Got it dismisses it for good on this device', async () => {
  const first = await newApp({ returning: true });
  assert.equal(first.root.dataset.phase, 'start', 'the start screen is behind it, ready to play');
  assert.equal(first.dialog.open, true);
  assert.equal(text(first.dialog.querySelector('.wn-intro')), notice.intro);
  for (const item of first.dialog.querySelectorAll('.wn-item')) {
    assert.match(text(item.querySelector('.wn-howto')), /^How to: /, 'every item says how');
  }
  buttonIn(first.dialog, 'Got it')!.click();
  assert.equal(first.dialog.open, false);

  const again = await newApp({ storage: first.storage });
  assert.equal(again.dialog.open, false, 'not shown again after it was dismissed');
  again.root.querySelector<HTMLButtonElement>('.masthead .whats-new-link')!.click();
  assert.equal(again.dialog.open, true, 'but it can be reopened any time');
});

test('it stops opening by itself after 21 December 2026, though the link still works', async () => {
  const lastDay = await newApp({ returning: true, day: '2026-12-21' });
  assert.equal(lastDay.dialog.open, true, 'still shown on the 21st');
  const expired = await newApp({ returning: true, day: '2026-12-22' });
  assert.equal(expired.dialog.open, false, 'expired');
  buttonIn(expired.root.querySelector('.panel')!, 'What’s new')!.click();
  assert.equal(expired.dialog.open, true);
});

test('the close button, Escape and a tap outside each close it, and count as dismissing it', async () => {
  const x = await newApp({ returning: true });
  x.dialog.querySelector<HTMLButtonElement>('.wn-x')!.click();
  assert.equal(x.dialog.open, false);
  assert.equal(x.store.noticeDismissed('2026-12-hints'), true);

  const esc = await newApp({ returning: true });
  // Escape on a modal dialog fires `cancel`.
  esc.dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
  assert.equal(esc.dialog.open, false);
  assert.equal(esc.store.noticeDismissed('2026-12-hints'), true);
  assert.equal(esc.root.dataset.phase, 'start', 'and the start screen is as it was');

  const tap = await newApp({ returning: true });
  // A tap inside the sheet does nothing; one on the backdrop (the dialog itself) closes it.
  const sheet = tap.dialog.querySelector('.wn-intro')!;
  sheet.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  sheet.dispatchEvent(new Event('click', { bubbles: true }));
  assert.equal(tap.dialog.open, true);
  tap.dialog.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  tap.dialog.dispatchEvent(new Event('click', { bubbles: true }));
  assert.equal(tap.dialog.open, false);
  assert.equal(tap.store.noticeDismissed('2026-12-hints'), true);
});

test('the username item is hidden for a player with a username, and shown for one without', async () => {
  const named = await newApp({ returning: true, username: 'Ada' });
  assert.deepEqual(itemTitles(named.dialog), ['Score cards', 'Hints', 'Friend leagues', 'Your Almanac', 'Review and replay']);
  const unnamed = await newApp({ returning: true, username: null });
  assert.deepEqual(itemTitles(unnamed.dialog), ['Score cards', 'Hints', 'Friend leagues', 'Your Almanac', 'Usernames and leaderboards', 'Review and replay']);
  const offline = await newApp({ returning: true, server: false });
  assert.deepEqual(itemTitles(offline.dialog), ['Score cards', 'Hints', 'Your Almanac', 'Review and replay'], 'without the server: no names, no leagues');
});

test('each button closes the notice and goes straight to its feature', async () => {
  const almanac = await newApp({ returning: true, username: 'Ada' });
  buttonIn(almanac.dialog, 'Open my Almanac')!.click();
  assert.equal(almanac.dialog.open, false);
  assert.equal(almanac.root.dataset.phase, 'almanac');
  assert.equal(almanac.store.noticeDismissed('2026-12-hints'), true);

  const archive = await newApp({ returning: true, username: 'Ada' });
  buttonIn(archive.dialog, 'Open the Archive')!.click();
  assert.equal(archive.dialog.open, false);
  assert.equal(archive.root.dataset.phase, 'ledger');
  assert.ok(archive.root.querySelector('.ledger-row.done'), 'yesterday is there to review or replay');
  buttonIn(archive.root.querySelector('.panel')!, 'Close')!.click();
  assert.equal(archive.root.dataset.phase, 'start', 'Close goes back to the start screen');

  const claim = await newApp({ returning: true, username: null });
  buttonIn(claim.dialog, 'Claim a username')!.click();
  await settle();
  assert.equal(claim.root.dataset.phase, 'honours');
  assert.equal(document.activeElement?.id, 'honours-name', 'straight to the name field');

  // "Play today's puzzle to get your card": from the start screen, straight into round I.
  const play = await newApp({ returning: true, username: 'Ada' });
  buttonIn(play.dialog, 'Play today’s puzzle to get your card')!.click();
  assert.equal(play.dialog.open, false);
  assert.equal(play.root.dataset.phase, 'guess');

  // With today already finished, to the results, where the card is at the top.
  const storage = new MemoryStorage();
  new LocalStore(() => TODAY, storage as unknown as Storage).saveGame(finishedGame({ ...mod.dailyPuzzle(bank, schedule, TODAY), archive: false, mode: 'play' }));
  const done = await newApp({ username: 'Ada', storage });
  assert.equal(done.root.dataset.phase, 'results');
  buttonIn(done.root.querySelector('.panel')!, 'What’s new')!.click();
  buttonIn(done.dialog, 'Play today’s puzzle to get your card')!.click();
  assert.equal(done.dialog.open, false);
  assert.equal(done.root.dataset.phase, 'results');
  assert.ok(done.root.querySelector('.panel')!.firstElementChild!.classList.contains('share-card'), 'the card first');
});

test('"Start a league" opens the form to found one; with no name, the name comes first', async () => {
  const named = await newApp({ returning: true, username: 'Ada' });
  buttonIn(named.dialog, 'Start a league')!.click();
  await settle();
  await new Promise((r) => requestAnimationFrame(r));
  assert.equal(named.root.dataset.phase, 'honours');
  const found = named.root.querySelector<HTMLDetailsElement>('details.league-found')!;
  assert.equal(found.open, true, 'Found a league is open');
  assert.equal(document.activeElement?.id, 'league-found', 'its name field has focus');

  const unnamed = await newApp({ returning: true, username: null });
  buttonIn(unnamed.dialog, 'Start a league')!.click();
  await settle();
  assert.equal(unnamed.root.dataset.phase, 'honours');
  assert.equal(document.activeElement?.id, 'honours-name', 'claim a name first');
  assert.equal(unnamed.root.querySelector('details.league-found'), null, 'no league without a name');
  const input = unnamed.root.querySelector<HTMLInputElement>('#honours-name')!;
  input.value = 'Mercator';
  input.dispatchEvent(new Event('input'));
  input.form!.dispatchEvent(new Event('submit', { cancelable: true }));
  await settle();
  await new Promise((r) => requestAnimationFrame(r));
  assert.equal(unnamed.server.s.username, 'Mercator');
  assert.equal(unnamed.root.querySelector<HTMLDetailsElement>('details.league-found')?.open, true, 'then the league form opens');
  assert.equal(document.activeElement?.id, 'league-found');
});

test('a new announcement shows again to players who dismissed the last one', async () => {
  const first = await newApp({ returning: true });
  buttonIn(first.dialog, 'Got it')!.click();
  const next: Notice = { ...notice, version: '2027-01-next', showUntil: '2027-01-31', items: [notice.items.find((i) => i.id === 'almanac')!] };
  const later = await newApp({ storage: first.storage, notice: next });
  assert.equal(later.dialog.open, true);
  assert.deepEqual(itemTitles(later.dialog), ['Your Almanac']);
});
