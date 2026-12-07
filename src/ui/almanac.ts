/**
 * "Your Almanac": the player's own record on a ledger page. The headline
 * figures, two engraved plates (the spread of their totals and their form
 * over time), breakdowns by difficulty, era and region with the strongest
 * and weakest of each, and a way into the map of their guesses.
 *
 * The data and arithmetic live in game/almanac.ts; this is the DOM. Only
 * games the player has finished are ever read, so nothing here gives away
 * a question still to be played.
 */
import type { Persistence, Question, Tier } from '../game/types';
import type { ServerResult, StatsService } from '../game/statsApi';
import {
  MIN_CALLOUT_ROUNDS,
  barShare,
  mergeGames,
  selectGames,
  summarise,
  type AlmanacGame,
  type AlmanacSummary,
  type Breakdown,
  type Callouts,
  type GuessDot,
} from '../game/almanac';
import { ERA_LABELS, ERA_SPANS, REGION_LABELS, type Era, type Region } from '../game/regions';
import type { HintLevel } from '../game/hints';
import { formatNumber } from '../game/scoring';
import { ordinal, shortDay } from '../game/leaderboard';
import { spreadPlateSVG, trendPlateSVG } from './almanacCharts';
import { h, roman } from './dom';

/** The question bank and schedule, to know which questions a day had. */
export interface AlmanacBank {
  questions: readonly Question[];
  /** A day's question ids, Q1 … Q7; null outside the schedule. */
  scheduledIds: (dateKey: string) => string[] | null;
}

/** The server's copy is fetched again after this long. */
const FRESH_MS = 60_000;

type ServerState = 'off' | 'loading' | 'ready' | 'unavailable';

/** Children for replaceChildren, skipping the ones left out (null). */
const nodes = (...xs: (Node | null | (Node | null)[])[]): Node[] => xs.flat().filter((x): x is Node => x != null);

const perRound = (b: Breakdown<string | number>) => (b.average == null ? '—' : formatNumber(Math.round(b.average)));
const plural = (n: number, one: string, many = `${one}s`) => `${formatNumber(n)} ${n === 1 ? one : many}`;

export class AlmanacPage {
  readonly element: HTMLElement;
  private readonly body: HTMLElement;
  private readonly status: HTMLElement;
  private readonly toggle: { daily: HTMLButtonElement; all: HTMLButtonElement };
  private includeArchive = false;
  private server: ServerResult[] | null = null;
  private serverState: ServerState;
  private fetchedAt = 0;
  private token = 0;
  private readonly byId: Map<string, Question>;
  /** The latest summary drawn, for the map. */
  private summary: AlmanacSummary | null = null;

  constructor(
    private readonly store: Persistence,
    private readonly service: StatsService | null,
    private readonly bank: AlmanacBank,
    private readonly todayKey: () => string,
    /** Opens the map of the player's guesses. */
    private readonly onMap: (dots: GuessDot[]) => void,
  ) {
    this.byId = new Map(bank.questions.map((q) => [q.id, q]));
    this.serverState = service ? 'loading' : 'off';
    const option = (label: string, archive: boolean) =>
      h('button', { type: 'button', class: 'almanac-option', 'aria-pressed': String(archive === this.includeArchive), onclick: () => this.setArchive(archive) }, label);
    this.toggle = { daily: option('Daily only', false), all: option('Include archive', true) };
    this.status = h('p', { class: 'almanac-status', role: 'status' });
    this.body = h('div', { class: 'almanac-body' });
    this.element = h(
      'div',
      { class: 'almanac' },
      h('div', { class: 'almanac-toggle', role: 'group', 'aria-label': 'Which games to count' }, this.toggle.daily, this.toggle.all),
      this.status,
      this.body,
    );
  }

  /** The control to focus when the page opens. */
  get focusTarget(): HTMLElement {
    return this.includeArchive ? this.toggle.all : this.toggle.daily;
  }

  /** Call each time the page is shown: draws what this device knows, and asks the server if it's stale. */
  open(): void {
    this.render();
    if (this.service && Date.now() - this.fetchedAt > FRESH_MS) void this.refresh();
  }

  /** The games counted with the toggle as it stands. */
  games(): AlmanacGame[] {
    return selectGames(this.allGames(), this.includeArchive);
  }

  private allGames(): AlmanacGame[] {
    return mergeGames(this.store.playedGames(), this.server, this.bank.scheduledIds);
  }

  private async refresh(): Promise<void> {
    const id = this.store.playerId();
    if (!this.service || !id) {
      this.serverState = 'off';
      this.render();
      return;
    }
    const token = ++this.token;
    if (!this.server) this.serverState = 'loading';
    this.renderStatus();
    const results = await this.service.myResults(id);
    if (token !== this.token) return;
    this.fetchedAt = Date.now();
    if (results) {
      this.server = results;
      this.serverState = 'ready';
    } else if (!this.server) this.serverState = 'unavailable';
    if (this.element.isConnected) this.render();
  }

  private setArchive(on: boolean): void {
    if (on === this.includeArchive) return;
    this.includeArchive = on;
    this.toggle.daily.setAttribute('aria-pressed', String(!on));
    this.toggle.all.setAttribute('aria-pressed', String(on));
    this.render();
  }

  private renderStatus(): void {
    const daily = this.includeArchive ? 'Daily and archive games' : 'Daily games, played on the day';
    const where: Record<ServerState, string> = {
      off: 'from this device.',
      loading: 'from this device; consulting the ledgers for your other devices…',
      ready: 'from every device that shares your recovery code.',
      unavailable: 'from this device only: the ledgers couldn’t be reached.',
    };
    // Archive games are only ever kept on the device they were played on.
    const archiveNote = this.includeArchive && this.serverState === 'ready' ? ' (Archive games: this device’s only.)' : '';
    this.status.textContent = `${daily}, ${where[this.serverState]}${archiveNote} Practice replays never count.`;
  }

  private render(): void {
    this.renderStatus();
    const all = this.allGames();
    const games = selectGames(all, this.includeArchive);
    const s = summarise(games, this.byId, this.todayKey(), all);
    this.summary = s;
    if (!s.played) {
      const archiveOnly = !this.includeArchive && all.length > 0;
      this.body.replaceChildren(
        h(
          'p',
          { class: 'almanac-empty' },
          archiveOnly
            ? 'No daily games yet, only archive ones. Choose “Include archive” to see them, or play today’s puzzle.'
            : 'Your almanac is empty for now. Finish a puzzle and its scores are entered here.',
        ),
      );
      return;
    }
    this.body.replaceChildren(
      ...nodes(
        this.headline(s),
        this.section('The spread of your scores', h('div', { class: 'stats-plate', html: spreadPlateSVG(s) })),
        this.section('Your form', h('div', { class: 'stats-plate', html: trendPlateSVG(s.trend) })),
        this.section('Strengths and weaknesses', this.callouts(s)),
        this.hintsSection(s),
        this.section(
          'By difficulty',
          this.table('Average points a round by difficulty, Round I easiest', s.byTier, (t: Tier) => `Round ${roman(t)}`),
        ),
        this.section(
          'By era',
          this.table('Average points a round by era', s.byEra, (e: Era) => ERA_LABELS[e], (e: Era) => ERA_SPANS[e]),
        ),
        this.section('By region', this.table('Average points a round by region', s.byRegion, (r: Region) => REGION_LABELS[r])),
        this.mapSection(s),
      ),
    );
  }

  private section(title: string, ...content: (Node | null)[]): HTMLElement {
    return h('section', { class: 'almanac-section' }, h('h3', { class: 'almanac-heading' }, title), ...content);
  }

  private headline(s: AlmanacSummary): HTMLElement {
    const cell = (term: string, value: string, sub: string | null = null) =>
      h('div', null, h('dt', null, term), h('dd', null, value, sub ? [' ', h('small', null, sub)] : null));
    const pct = s.percentile;
    const pctSub = pct
      ? `on average, over ${plural(pct.days, 'day')}`
      : this.serverState === 'off'
        ? 'needs the online ledgers'
        : this.serverState === 'ready'
          ? 'once others play your days'
          : 'from the online ledgers';
    return h(
      'dl',
      { class: 'almanac-headline' },
      cell('Played', formatNumber(s.played)),
      cell('Average', s.average == null ? '—' : formatNumber(Math.round(s.average))),
      cell('Best', s.best ? formatNumber(s.best.total) : '—', s.best ? shortDay(s.best.dateKey) : null),
      cell('Streak', formatNumber(s.currentStreak), s.currentStreak === 1 ? 'day running' : 'days running'),
      cell('Longest', formatNumber(s.longestStreak), s.longestStreak === 1 ? 'day' : 'days'),
      // Percentiles are rounded down, as on the end screen: nobody is told they beat a share they didn't.
      cell('Percentile', pct ? ordinal(Math.floor(pct.average + 1e-9)) : '—', pctSub),
    );
  }

  private callouts(s: AlmanacSummary): HTMLElement {
    const line = <K extends string>(what: string, c: Callouts<K> | null, label: (k: K) => string): HTMLElement[] => {
      if (!c) {
        return [
          h(
            'p',
            { class: 'callout callout-wait' },
            `Your strongest and weakest ${what} appear once two ${what === 'era' ? 'eras' : 'regions'} have ${MIN_CALLOUT_ROUNDS} rounds or more each.`,
          ),
        ];
      }
      const row = (kind: 'strongest' | 'weakest', b: Breakdown<K>) =>
        h(
          'p',
          { class: `callout callout-${kind}` },
          h('span', { class: 'callout-label' }, `Your ${kind} ${what}`),
          h('strong', { class: 'callout-name' }, label(b.key)),
          h('span', { class: 'callout-figure' }, `${perRound(b)} a round · ${plural(b.rounds, 'round')}`),
        );
      return [row('strongest', c.strongest), row('weakest', c.weakest)];
    };
    return h(
      'div',
      { class: 'callouts' },
      ...line<Region>('region', s.regionCallouts, (r) => REGION_LABELS[r]),
      ...line<Era>('era', s.eraCallouts, (e) => ERA_LABELS[e]),
    );
  }

  private table<K extends string | number>(caption: string, rows: Breakdown<K>[], label: (k: K) => string, sub?: (k: K) => string): HTMLElement {
    return h(
      'table',
      { class: 'almanac-table' },
      h('caption', { class: 'sr-only' }, caption),
      h(
        'thead',
        null,
        h('tr', null, h('th', { scope: 'col' }, h('span', { class: 'sr-only' }, 'Group')), h('td', { 'aria-hidden': 'true' }), h('th', { scope: 'col' }, 'A round'), h('th', { scope: 'col' }, 'Rounds')),
      ),
      h(
        'tbody',
        null,
        ...rows.map((r) =>
          h(
            'tr',
            { class: r.rounds ? undefined : 'none' },
            h('th', { scope: 'row' }, label(r.key), sub ? h('small', null, sub(r.key)) : null),
            h('td', { class: 'bar-cell', 'aria-hidden': 'true' }, h('span', { class: 'bar', style: `width:${(barShare(r.average) * 100).toFixed(1)}%` })),
            h('td', { class: 'num' }, perRound(r)),
            h('td', { class: 'num rounds' }, formatNumber(r.rounds)),
          ),
        ),
      ),
    );
  }

  /** Hints used, and how games and rounds went with and without them. */
  private hintsSection(s: AlmanacSummary): HTMLElement {
    const { used, withHints, withoutHints, byHints } = s.hints;
    if (!used) {
      return this.section('Hints', h('p', { class: 'almanac-note' }, 'No hints used yet. Every game has three, each costing part of a round’s points.'));
    }
    const average = (g: { games: number; average: number | null }) => (g.average == null ? '—' : formatNumber(Math.round(g.average)));
    const labels: Record<HintLevel, string> = { 0: 'No hints', 1: 'Continent', 2: 'Continent and region' };
    return this.section(
      'Hints',
      h(
        'dl',
        { class: 'almanac-headline almanac-hints' },
        h('div', null, h('dt', null, 'Hints used'), h('dd', null, formatNumber(used), ' ', h('small', null, `in ${plural(withHints.games, 'game')}`))),
        h('div', null, h('dt', null, 'With hints'), h('dd', null, average(withHints), ' ', h('small', null, `average of ${plural(withHints.games, 'game')}`))),
        h(
          'div',
          null,
          h('dt', null, 'Without'),
          h('dd', null, average(withoutHints), ' ', h('small', null, `average of ${plural(withoutHints.games, 'game')}`)),
        ),
      ),
      this.table('Average points a round by hints taken', byHints, (k: HintLevel) => labels[k]),
    );
  }

  private mapSection(s: AlmanacSummary): HTMLElement {
    const n = s.guesses.length;
    const button = h(
      'button',
      { class: 'ink-button primary almanac-map-button', type: 'button', disabled: n === 0, onclick: () => this.summary && this.onMap(this.summary.guesses) },
      'Your guesses on the globe',
    );
    const missing =
      s.unplaced > 0
        ? `${plural(s.unplaced, 'round')} ${n ? 'aren’t on the map: older games, and games from other devices, kept' : 'kept'} only ${s.unplaced === 1 ? 'its score' : 'their scores'}, not where you marked.`
        : null;
    return this.section(
      'Your guesses',
      h('p', { class: 'almanac-note' }, n ? `${plural(n, 'mark')} on the globe, each in the colour of its score. Tap one to see the event.` : 'No marks recorded yet.'),
      button,
      missing ? h('p', { class: 'almanac-note' }, missing) : null,
    );
  }
}
