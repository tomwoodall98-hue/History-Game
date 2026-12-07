/**
 * Private leagues through the real App in a simulated browser (happy-dom),
 * at phone width, with a fake map and an in-memory server: a join link for
 * a player with no name (claim first, then join), the leaderboard selector
 * and a league's boards, founding a league, the owner's tools, leaving,
 * the limits, and the end screen's "Office League: 2nd of 9 today".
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
import type { Board, Leaderboard } from '../src/game/leaderboard.ts';
import type { LeagueAction, LeagueBoard, LeagueSummary, Standing } from '../src/game/leagues.ts';
import { MAX_LEAGUES_PER_PLAYER, MAX_LEAGUE_MEMBERS } from '../src/game/leagues.ts';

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
const clock: Clock = { todayKey: () => TODAY, msUntilNext: () => 3_600_000 };
const button = (root: ParentNode, label: string) =>
  Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find((b) => b.textContent?.trim() === label) ?? null;
const text = (el: Element | null) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const click = async (root: ParentNode, label: string) => {
  const b = button(root, label);
  assert.ok(b, `a "${label}" button`);
  b.click();
  await settle();
};
const type = (input: HTMLInputElement | null, value: string) => {
  assert.ok(input, 'an input');
  input.value = value;
  input.dispatchEvent(new Event('input'));
};
const submit = async (form: HTMLFormElement | null | undefined) => {
  assert.ok(form, 'a form');
  form.dispatchEvent(new Event('submit', { cancelable: true }));
  await settle();
};
const open = async (details: HTMLDetailsElement | undefined) => {
  assert.ok(details, 'a details panel');
  details.open = true;
  details.dispatchEvent(new Event('toggle'));
  await settle();
};
const detailsNamed = (root: ParentNode, summary: string) =>
  Array.from(root.querySelectorAll<HTMLDetailsElement>('details')).find((d) => text(d.querySelector('summary')).startsWith(summary));

function finishedGame(puzzle: Puzzle, score = 700): SavedGame {
  return {
    dateKey: puzzle.dateKey,
    puzzle: puzzle.number,
    questionIds: puzzle.questions.map((q) => q.id),
    rounds: puzzle.questions.map((q) => ({ questionId: q.id, guess: [q.lng + 1, q.lat] as LngLat, distanceKm: 100, score })),
    pendingGuess: null,
    finished: true,
  };
}

/**
 * An in-memory server: usernames, leagues and memberships keyed by player
 * id, with the rules of supabase/leagues.sql (tested for real in
 * leaguesSql.test.ts). Other players are made up by name.
 */
class FakeServer {
  names = new Map<string, string>();
  leagues = new Map<string, { id: string; name: string; code: string; owner: string; members: string[] }>();
  /** Today's scores by player id, for the league boards and standings. */
  scores = new Map<string, number>();
  calls: string[] = [];
  private n = 0;

  person(name: string): string {
    const id = `00000000-0000-4000-8000-${String(++this.n).padStart(12, '0')}`;
    this.names.set(id, name);
    return id;
  }

  league(owner: string, name: string, members: string[] = []): LeagueSummary {
    const id = `10000000-0000-4000-8000-${String(++this.n).padStart(12, '0')}`;
    const code = `C${String(this.n).padStart(5, '0')}`;
    this.leagues.set(id, { id, name, code, owner, members: [owner, ...members] });
    return this.summary(id, owner)!;
  }

  summary(id: string, me: string): LeagueSummary | null {
    const l = this.leagues.get(id);
    if (!l) return null;
    return { id, name: l.name, code: l.code, owner: l.owner === me, ownerName: this.names.get(l.owner)!, members: l.members.length };
  }

  private mine(me: string) {
    // By name, as my_leagues() sends them.
    return [...this.leagues.values()].filter((l) => l.members.includes(me)).sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
  }

  stats(): StatsService {
    return {
      submit: async () => true,
      stats: async () => null,
      profile: async (id) => ({ username: this.names.get(id) ?? null, games: 3 }),
      claim: async (id, username) => {
        this.calls.push(`claim ${username}`);
        this.names.set(id, username);
        return { ok: true, username };
      },
      leaderboard: async (board): Promise<Leaderboard> => {
        this.calls.push(`board everyone ${board}`);
        return { board, date: TODAY, minGames: 10, rows: [{ rank: 1, username: 'Stranger', value: 6900, games: null, date: null }], you: null };
      },
      myResults: async () => [],
    };
  }

  service(): LeagueService {
    const fail = (reason: Extract<LeagueAction, { ok: false }>['reason']): LeagueAction => ({ ok: false, reason });
    const ok = (league: LeagueSummary | null, already = false): LeagueAction => ({ ok: true, league, already });
    const owned = (me: string, id: string) => this.leagues.get(id)?.owner === me;
    return {
      mine: async (me) => {
        this.calls.push('mine');
        return { leagues: this.mine(me).map((l) => this.summary(l.id, me)!), max: MAX_LEAGUES_PER_PLAYER, maxMembers: MAX_LEAGUE_MEMBERS };
      },
      preview: async (code) => {
        const l = [...this.leagues.values()].find((x) => x.code === code);
        return l ? { name: l.name, members: l.members.length, full: l.members.length >= MAX_LEAGUE_MEMBERS } : 'not-found';
      },
      create: async (me, name) => {
        this.calls.push(`create ${name}`);
        if (!this.names.has(me)) return fail('no-name');
        if (this.mine(me).length >= MAX_LEAGUES_PER_PLAYER) return fail('limit');
        return ok(this.league(me, name));
      },
      join: async (me, code) => {
        this.calls.push(`join ${code}`);
        if (!this.names.has(me)) return fail('no-name');
        const l = [...this.leagues.values()].find((x) => x.code === code);
        if (!l) return fail('not-found');
        if (l.members.includes(me)) return ok(this.summary(l.id, me), true);
        if (l.members.length >= MAX_LEAGUE_MEMBERS) return fail('full');
        if (this.mine(me).length >= MAX_LEAGUES_PER_PLAYER) return fail('limit');
        l.members.push(me);
        return ok(this.summary(l.id, me));
      },
      leave: async (me, id) => {
        this.calls.push('leave');
        const l = this.leagues.get(id);
        if (l?.owner === me) return fail('owner');
        if (!l?.members.includes(me)) return fail('not-member');
        l.members = l.members.filter((x) => x !== me);
        return ok(null);
      },
      members: async (me, id) => {
        const l = this.leagues.get(id);
        if (!l?.members.includes(me)) return 'gone';
        const members = l.members
          .map((p) => ({ username: this.names.get(p)!, owner: p === l.owner, you: p === me }))
          .sort((a, b) => a.username.toLowerCase().localeCompare(b.username.toLowerCase()));
        return { league: this.summary(id, me)!, members };
      },
      rename: async (me, id, name) => {
        this.calls.push(`rename ${name}`);
        if (!owned(me, id)) return fail('not-owner');
        this.leagues.get(id)!.name = name;
        return ok(this.summary(id, me));
      },
      newCode: async (me, id) => {
        this.calls.push('new code');
        if (!owned(me, id)) return fail('not-owner');
        this.leagues.get(id)!.code = 'NEW999';
        return ok(this.summary(id, me));
      },
      remove: async (me, id, username) => {
        this.calls.push(`remove ${username}`);
        if (!owned(me, id)) return fail('not-owner');
        const l = this.leagues.get(id)!;
        l.members = l.members.filter((p) => this.names.get(p) !== username);
        return ok(this.summary(id, me));
      },
      delete: async (me, id) => {
        this.calls.push('delete');
        if (!owned(me, id)) return fail('not-owner');
        this.leagues.delete(id);
        return ok(null);
      },
      board: async (id, board: Board, me): Promise<LeagueBoard | 'gone'> => {
        this.calls.push(`board ${this.leagues.get(id)?.name} ${board}`);
        const l = this.leagues.get(id);
        if (!l?.members.includes(me)) return 'gone';
        const played = l.members.filter((p) => this.scores.has(p)).sort((a, b) => this.scores.get(b)! - this.scores.get(a)!);
        const rows = played.map((p) => ({
          rank: 1 + played.filter((q) => this.scores.get(q)! > this.scores.get(p)!).length,
          username: this.names.get(p)!,
          value: this.scores.get(p)!,
          games: null,
          date: null,
        }));
        const mineRow = rows.find((r) => r.username === this.names.get(me));
        return {
          board,
          date: TODAY,
          minGames: 5,
          league: this.summary(id, me)!,
          rows,
          you: { rank: mineRow?.rank ?? null, username: this.names.get(me)!, value: mineRow?.value ?? null, games: 3, date: null },
        };
      },
      standings: async (me): Promise<Standing[]> => {
        this.calls.push('standings');
        return this.mine(me).map((l) => {
          const played = l.members.filter((p) => this.scores.has(p));
          const mine = this.scores.get(me);
          return {
            id: l.id,
            name: l.name,
            rank: mine == null ? null : 1 + played.filter((p) => this.scores.get(p)! > mine).length,
            tied: mine != null && played.filter((p) => this.scores.get(p) === mine).length > 1,
            players: played.length,
            members: l.members.length,
          };
        });
      },
    };
  }
}

function newApp(opts: { storage?: MemoryStorage; server?: FakeServer; joinCode?: string | null; finished?: boolean } = {}) {
  document.body.innerHTML = '<div id="app"></div>';
  const root = document.getElementById('app')!;
  const storage = opts.storage ?? new MemoryStorage();
  const server = opts.server ?? new FakeServer();
  const store = new mod.LocalStore(() => TODAY, storage as unknown as Storage);
  const puzzle: Puzzle = { ...mod.dailyPuzzle(bank, schedule, TODAY), archive: false, mode: 'play' };
  if (opts.finished) store.saveGame(finishedGame(puzzle));
  const me = store.playerId()!;
  const app = new mod.App(root, new FakeMap() as unknown as GlobeView, puzzle, store, clock, () => Promise.resolve(null), server.stats(), null, null, null, {
    leagues: server.service(),
    joinCode: opts.joinCode ?? null,
    notice: null,
  });
  return { app, root, server, me, store };
}

/** The Roll of Honour from the start screen. */
async function openRoll(root: HTMLElement) {
  await click(root, 'Roll of Honour');
  assert.equal(root.dataset.phase, 'honours');
}
const scope = (root: ParentNode) => root.querySelector<HTMLSelectElement>('#honours-scope')!;
const choose = async (root: ParentNode, label: string) => {
  const select = scope(root);
  const option = Array.from(select.options).find((o) => o.textContent === label);
  assert.ok(option, `option ${label}`);
  select.value = option.value;
  select.dispatchEvent(new Event('change'));
  await settle();
};

test('a join link for a player with no name: claim one first, then the join carries on', async () => {
  const server = new FakeServer();
  const ada = server.person('Ada');
  const office = server.league(ada, 'Office League', [server.person('Bede')]);
  const { app, root, me } = newApp({ server, joinCode: office.code.toLowerCase() });
  server.scores.set(ada, 6100);
  app.start();
  await settle();

  assert.equal(root.dataset.phase, 'join');
  assert.equal(text(root.querySelector('.panel .league-name')), 'Office League');
  assert.match(text(root.querySelector('.league-meta')), /A private league of 2 members/);
  assert.match(text(root.querySelector('.league-invitation')), /First, sign the roll/);
  const nameInput = root.querySelector<HTMLInputElement>('#join-name');
  type(nameInput, 'Cartographer');
  await submit(nameInput!.form);

  assert.deepEqual(server.calls.filter((c) => c.startsWith('claim') || c.startsWith('join')), ['claim Cartographer', `join ${office.code}`], 'claimed, then joined');
  assert.ok(server.leagues.get(office.id)!.members.includes(me));
  assert.match(text(root.querySelector('.league-invitation')), /You’ve joined the league/);
  assert.equal(root.querySelector<HTMLElement>('.masthead .claim-link')!.hidden, true, 'the masthead knows the name');

  // "See the league": the Roll of Honour, on the league's boards.
  await click(root, 'See the league');
  assert.equal(root.dataset.phase, 'honours');
  assert.equal(scope(root).selectedOptions[0].textContent, 'Office League');
  assert.equal(text(root.querySelector('.honours-league')), 'Office League · 3 members');
  assert.deepEqual(
    Array.from(root.querySelectorAll('.roll-row')).map((r) => text(r.querySelector('.roll-username'))),
    ['Ada'],
    'only members, only those who played today',
  );
  assert.match(text(root.querySelector('.honours-you')), /once today’s puzzle is done/);
  assert.equal(text(root.querySelector('.league-card .league-name')), 'Office League');
  assert.match(text(root.querySelector('.league-card .league-meta')), /Founded by Ada · 3 of 50 members/);
  assert.equal(text(root.querySelector('.league-code')), office.code);
  assert.ok(button(root, 'Leave league'), 'members can leave');
  assert.equal(button(root, 'Rename'), null, 'only the owner manages');

  // Close goes on to the puzzle.
  await click(root.querySelector('.panel-honours')!, 'Close');
  assert.equal(root.dataset.phase, 'start');
});

test('a join link with a bad code, and one for a full league, say so and carry on', async () => {
  const server = new FakeServer();
  server.names.set('x', 'x');
  let app = newApp({ server, joinCode: 'NOPE' });
  app.app.start();
  await settle();
  assert.match(text(app.root.querySelector('.league-invitation')), /No league has this code/);
  await click(app.root, 'Carry on to the puzzle');
  assert.equal(app.root.dataset.phase, 'start');

  const owner = server.person('Host');
  const crowd = server.league(owner, 'Crowd');
  for (let i = 1; i < MAX_LEAGUE_MEMBERS; i++) server.leagues.get(crowd.id)!.members.push(`fan-${i}`);
  app = newApp({ server, joinCode: crowd.code });
  server.names.set(app.me, 'Latecomer');
  app.app.start();
  await settle();
  assert.match(text(app.root.querySelector('.league-invitation')), /That league is full: it has 50 members already/);
  assert.equal(button(app.root, 'Join the league'), null);
});

test('the leaderboard selector: Everyone, then each of the player’s leagues', async () => {
  const server = new FakeServer();
  const { root, me, app } = newApp({ server });
  server.names.set(me, 'Me_Myself');
  const ada = server.person('Ada');
  server.league(ada, 'Office League', [me, server.person('Bede')]);
  server.league(me, 'Home');
  server.league(server.person('Zed'), 'Not Mine');
  server.scores.set(ada, 5000);
  server.scores.set(me, 5000);
  app.start();
  await settle();
  await openRoll(root);

  assert.deepEqual(Array.from(scope(root).options).map((o) => o.textContent), ['Everyone', 'Home', 'Office League'], 'never anyone else’s leagues');
  assert.equal(scope(root).value, '');
  assert.ok(server.calls.includes('board everyone today'));

  await choose(root, 'Office League');
  assert.ok(server.calls.includes('board Office League today'));
  assert.equal(text(root.querySelector('.honours-league')), 'Office League · 3 members');
  const rows = Array.from(root.querySelectorAll('.roll-row'));
  assert.deepEqual(rows.map((r) => text(r.querySelector('.roll-rank'))), ['=1st', '=1st']);
  assert.ok(root.querySelector('.roll-row.you'), 'the player’s own row is marked');
  assert.equal(text(root.querySelector('.honours-you')), 'You stand joint 1st.');

  // The same four views, each fetched for the league.
  await click(root, 'Average');
  assert.ok(server.calls.includes('board Office League average'));
  assert.equal(text(root.querySelector('.honours-title')), 'Best average');

  // Back to everyone.
  await choose(root, 'Everyone');
  assert.equal(root.querySelector<HTMLElement>('.league-card')!.hidden, true);
  assert.equal(root.querySelector('.honours-league'), null);
});

test('founding a league from the roll: it is chosen, with its code and invite link', async () => {
  const server = new FakeServer();
  const { root, me, app } = newApp({ server });
  server.names.set(me, 'Founder');
  app.start();
  await settle();
  await openRoll(root);
  assert.equal(root.querySelector<HTMLElement>('.honours-scope')!.hidden, true, 'no selector without leagues');
  assert.match(text(root.querySelector('.leagues-desk')), /You aren’t in any leagues yet/);

  await open(detailsNamed(root, 'Found a league'));
  const input = root.querySelector<HTMLInputElement>('#league-found')!;
  type(input, 'Sh1t Squad');
  assert.match(text(root.querySelector('#league-found-hint')), /isn’t suitable/, 'checked as they type');
  type(input, '  The   Ledger Club ');
  await submit(input.form);

  assert.ok(server.calls.includes('create The Ledger Club'), 'sent normalised');
  assert.equal(root.querySelector<HTMLElement>('.honours-scope')!.hidden, false);
  assert.equal(scope(root).selectedOptions[0].textContent, 'The Ledger Club');
  const card = root.querySelector<HTMLElement>('.league-card')!;
  assert.match(text(card), /The Ledger Club is founded/);
  assert.match(text(card), /Founded by you · 1 of 50 members/);
  assert.ok(button(card, 'Copy invite link'));
  assert.equal(document.activeElement, button(card, 'Copy invite link'), 'the invite is the next thing to do');
  assert.ok(button(card, 'Rename') && button(card, 'Delete league'));
});

test('the owner renames, changes the code, removes a member and deletes the league', async () => {
  const server = new FakeServer();
  const { root, me, app } = newApp({ server });
  server.names.set(me, 'Owner_Ann');
  const bede = server.person('Bede');
  const league = server.league(me, 'Ann’s League', [bede, server.person('Cnut')]);
  app.start();
  await settle();
  await openRoll(root);
  await choose(root, 'Ann’s League');
  const card = () => root.querySelector<HTMLElement>('.league-card')!;

  await click(card(), 'Rename');
  const input = root.querySelector<HTMLInputElement>('#league-rename')!;
  type(input, 'Ann & Friends');
  await submit(input.form);
  assert.ok(server.calls.includes('rename Ann & Friends'));
  assert.equal(text(card().querySelector('.league-name')), 'Ann & Friends');
  assert.equal(scope(root).selectedOptions[0].textContent, 'Ann & Friends');

  await click(card(), 'New join code');
  assert.match(text(card()), /The old code and link stop working/);
  await click(card(), 'New code');
  assert.equal(text(card().querySelector('.league-code')), 'NEW999');

  await open(detailsNamed(card(), 'Members (3)'));
  const names = Array.from(card().querySelectorAll('.league-member-name')).map(text);
  assert.deepEqual(names, ['Bede', 'Cnut', 'Owner_Ann founder']);
  assert.equal(card().querySelectorAll('[aria-label^="Remove"]').length, 2, 'everyone but the owner');
  card().querySelector<HTMLButtonElement>('[aria-label="Remove Bede"]')!.click();
  await settle();
  assert.match(text(card()), /Remove Bede from Ann & Friends\?/);
  await click(card(), 'Remove');
  assert.ok(server.calls.includes('remove Bede'));
  assert.match(text(card()), /Bede is removed/);
  assert.match(text(card().querySelector('.league-meta')), /2 of 50 members/);
  assert.ok(!server.leagues.get(league.id)!.members.includes(bede));

  await click(card(), 'Delete league');
  assert.match(text(card()), /Delete Ann & Friends for all 2 members\?/);
  await click(card(), 'Delete league');
  assert.ok(server.calls.includes('delete'));
  assert.equal(scope(root).value, '', 'back to everyone');
  assert.equal(root.querySelector<HTMLElement>('.honours-scope')!.hidden, true);
  assert.match(text(root.querySelector('.leagues-desk')), /Ann & Friends is deleted/);
});

test('a member leaves; a league they were removed from closes to them', async () => {
  const server = new FakeServer();
  const { root, me, app } = newApp({ server });
  server.names.set(me, 'Wanderer');
  const host = server.person('Host');
  server.league(host, 'Leavers', [me]);
  const other = server.league(host, 'Removers', [me]);
  app.start();
  await settle();
  await openRoll(root);

  await choose(root, 'Leavers');
  await click(root.querySelector('.league-card')!, 'Leave league');
  await click(root.querySelector('.league-card')!, 'Leave');
  assert.ok(server.calls.includes('leave'));
  assert.deepEqual(Array.from(scope(root).options).map((o) => o.textContent), ['Everyone', 'Removers']);
  assert.match(text(root.querySelector('.leagues-desk')), /You’ve left Leavers/);

  // Removed by the owner meanwhile: the board says so, and the roll moves on.
  server.leagues.get(other.id)!.members = [host];
  await choose(root, 'Removers');
  assert.equal(scope(root).value, '');
  assert.deepEqual(Array.from(scope(root).options).map((o) => o.textContent), ['Everyone']);
  assert.match(text(root.querySelector('.leagues-desk')), /no longer in that league/);
});

test('joining by code from the roll, and the limit of five', async () => {
  const server = new FakeServer();
  const { root, me, app } = newApp({ server });
  server.names.set(me, 'Joiner');
  const host = server.person('Host');
  for (let i = 1; i < MAX_LEAGUES_PER_PLAYER; i++) server.league(host, `League ${i}`, [me]);
  const fifth = server.league(host, 'Fifth');
  app.start();
  await settle();
  await openRoll(root);

  await open(detailsNamed(root, 'Join with a code'));
  const input = root.querySelector<HTMLInputElement>('#league-join-code')!;
  type(input, 'abc');
  await submit(input.form);
  assert.match(text(root.querySelector('#league-join-hint')), /doesn’t look right/);
  type(input, `${fifth.code.slice(0, 3)} ${fifth.code.slice(3)}`.toLowerCase());
  await submit(input.form);
  assert.ok(server.calls.includes(`join ${fifth.code}`));
  assert.equal(scope(root).selectedOptions[0].textContent, 'Fifth');
  assert.match(text(root.querySelector('.league-card')), /Welcome to Fifth/);
  assert.match(text(root.querySelector('.leagues-desk')), /You’re in 5 of the 5 leagues/);
  assert.match(text(root.querySelector('.leagues-desk')), /Leave a league to found or join another/);
  assert.equal(detailsNamed(root, 'Found a league'), undefined, 'no forms at the limit');
});

test('without a name, the leagues section asks for one first', async () => {
  const { root, app } = newApp();
  app.start();
  await settle();
  await openRoll(root);
  assert.match(text(root.querySelector('.leagues-desk')), /Sign the roll above to found or join a league/);
  assert.equal(detailsNamed(root, 'Found a league'), undefined);
});

test('the end screen: a line per league, “Office League: 2nd of 9 today”, opening its board', async () => {
  const server = new FakeServer();
  const storage = new MemoryStorage();
  const store = new mod.LocalStore(() => TODAY, storage as unknown as Storage);
  const me = store.playerId()!;
  server.names.set(me, 'Finisher');
  const ada = server.person('Ada');
  const others = Array.from({ length: 7 }, (_, i) => server.person(`Clerk_${i + 1}`));
  server.league(ada, 'Office League', [me, ...others, server.person('Absent')]);
  server.league(me, 'Home');
  server.scores.set(ada, 6500);
  others.forEach((p, i) => server.scores.set(p, 1000 + i * 100));
  server.scores.set(me, 4900); // 7 × 700, as the finished game below
  const { root, app } = newApp({ server, storage, finished: true });
  app.start();
  await settle();

  assert.equal(root.dataset.phase, 'results');
  const lines = Array.from(root.querySelectorAll('.league-standings li')).map(text);
  assert.deepEqual(lines, ['Home: 1st of 1 today', 'Office League: 2nd of 9 today'], 'by league name; Absent hasn’t played, so isn’t counted');
  const standings = root.querySelector('.league-standings')!;
  assert.ok(standings.compareDocumentPosition(root.querySelector('.breakdown')!) & Node.DOCUMENT_POSITION_FOLLOWING, 'above the breakdown');

  await click(root, 'Office League: 2nd of 9 today');
  assert.equal(root.dataset.phase, 'honours');
  assert.equal(scope(root).selectedOptions[0].textContent, 'Office League');
  await click(root.querySelector('.panel-honours')!, 'Close');
  assert.equal(root.dataset.phase, 'results');
});

test('no leagues, no lines; and nothing league-shaped without the service', async () => {
  const server = new FakeServer();
  const storage = new MemoryStorage();
  const { root, app } = newApp({ server, storage, finished: true });
  app.start();
  await settle();
  assert.equal(root.querySelector<HTMLElement>('.league-standings')!.hidden, true);

  document.body.innerHTML = '<div id="app"></div>';
  const bare = document.getElementById('app')!;
  const store = new mod.LocalStore(() => TODAY, new MemoryStorage() as unknown as Storage);
  const puzzle: Puzzle = { ...mod.dailyPuzzle(bank, schedule, TODAY), archive: false, mode: 'play' };
  const plain = new mod.App(bare, new FakeMap() as unknown as GlobeView, puzzle, store, clock, () => Promise.resolve(null), server.stats(), null, null, null, { joinCode: 'ABC123', notice: null });
  plain.start();
  await settle();
  assert.equal(bare.dataset.phase, 'start', 'a join link without leagues is ignored');
  await openRoll(bare);
  assert.equal(bare.querySelector('#honours-scope'), null);
  assert.equal(bare.querySelector('.leagues-desk'), null);
});
