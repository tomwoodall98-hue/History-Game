import type { GlobeView } from '../map/GlobeView';
import { cartoucheSVG, compassRoseSVG } from '../map/ornaments';
import type { LngLat, Question, Puzzle, SavedGame, Persistence, Clock, PastDay, PlayedGame, PuzzleMode, RoundResult } from '../game/types';
import { archiveDays, formatDateLabel, puzzleNumber, LAUNCH_DATE } from '../game/daily';
import {
  ROUNDS,
  MAX_SCORE,
  scoreGuess,
  gradeFor,
  emojiFor,
  formatDistance,
  formatNumber,
  type Units,
} from '../game/scoring';
import { cardData, cardDescription, shareMessage, type CardData, type CardKind } from '../game/scoreCard';
import { renderCard, type CardRenderer, type RenderedCard } from './scoreCard';
import { ShareCard, ShareSheet } from './share';
import type { CountryLookup } from '../game/countries';
import type { StatsService } from '../game/statsApi';
import { betterThan, hardestQuestion, isEarlyDays, topPercent, type DayStats } from '../game/stats';
import { statsPlateSVG } from './statsPlate';
import { ReadMore } from '../game/readMore';
import type { SummaryCache } from '../game/wikipedia';
import type { ReadingList } from '../game/reading';
import { Gazetteer, type EntryOptions } from './gazetteer';
import { RollOfHonour } from './honours';
import { JoinInvitation } from './leagues';
import type { LeagueService } from '../game/leagueApi';
import { standingLines, type Standing } from '../game/leagues';
import { AlmanacPage, type AlmanacBank } from './almanac';
import type { GuessDot } from '../game/almanac';
import { shortDay } from '../game/leaderboard';
import { claimForm } from './claimForm';
import { projectedRank, projectionText, type Leaderboard } from '../game/leaderboard';
import { claimPromptDue, MAX_SNOOZES, SNOOZE_DAYS } from '../game/claimPrompt';
import { routeQuery } from '../game/route';
import { h, roman, countUp } from './dom';
import { WhatsNew } from './whatsNew';
import { noticeDue, parseNotice, type Notice, type NoticeAction } from '../game/whatsNew';
import {
  HINTS_PER_GAME,
  HINTS_PER_ROUND,
  HINT_CIRCLE_TEXT,
  circleOutline,
  continentHintText,
  hintButtonLabel,
  hintCircle,
  hintCost,
  hintedScore,
  hintsLeft,
  nextHint,
  takeHint,
  type HintLevel,
} from '../game/hints';
import { PREVIEW_BANNER } from '../game/site';
import whatsNewData from '../data/whatsNew.json';

/** The notice in src/data/whatsNew.json; null (and a warning) if the file doesn't check out. */
function defaultNotice(): Notice | null {
  try {
    return parseNotice(whatsNewData);
  } catch (err) {
    console.warn(err);
    return null;
  }
}

type Phase = 'start' | 'guess' | 'reveal' | 'results' | 'review' | 'ledger' | 'honours' | 'almanac' | 'almanac-map' | 'join';

/** Optional extras for the App. */
export interface AppExtras {
  /** Private leagues; null or left out when they aren't available. */
  leagues?: LeagueService | null;
  /** The "What's new" notice; left out for src/data/whatsNew.json, null for none. */
  notice?: Notice | null;
  /** The code a join link (?join=CODE) opened the page with. */
  joinCode?: string | null;
  /**
   * Not the production site (see game/site.ts): nothing is submitted, and a
   * banner says scores aren't saved. The services are read-only too.
   */
  preview?: boolean;
  /** Draws score cards; left out for the real canvas, null for none (the message is shared alone). */
  cards?: CardRenderer | null;
}

const PIPS = 7;
/** Longest wait for the country outlines before scoring on distance alone. */
const COUNTRIES_WAIT_MS = 8000;

const floorNote = (floor: number, hints = 0) =>
  `Right country, so at least ${formatNumber(floor)} points${hints ? ` before ${hints === 1 ? 'the hint' : 'the hints'}` : ''}.`;

/** The light-bulbs for a round's hints. */
const bulbs = (hints: number) => '💡'.repeat(hints);

/** "Hint used: continent (−25%)", "Hints used: continent and region (−50%)". */
const hintsUsedText = (hints: number) =>
  `${hints === 1 ? 'Hint' : 'Hints'} used: ${hints >= 2 ? 'continent and region' : 'continent'} (${hintCost(Math.min(hints, 2) as HintLevel)})`;

/** Link to a day (played, reviewed or practised), or (with no day) back to today's puzzle. */
const dayHref = (dateKey?: string, mode?: PuzzleMode) => `${location.pathname}${routeQuery(dateKey, mode)}`;

const monthLabel = (dateKey: string) => formatDateLabel(dateKey).split(' ').slice(2).join(' '); // "November 2026"
const shortDate = (dateKey: string) => formatDateLabel(dateKey).split(' ').slice(0, 3).join(' '); // "Monday 9 November"

/** Children for replaceChildren, skipping the ones left out (null). */
const nodes = (...xs: (Node | null | (Node | null)[])[]): Node[] => xs.flat().filter((x): x is Node => x != null);

/** The red rubber stamp that marks an archive, practice or review game. */
const archiveStamp = (label = 'Archive') => h('span', { class: 'archive-stamp' }, label);

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const knownDistance = (r: RoundResult) => r.guess != null && Number.isFinite(r.distanceKm);

/**
 * The rounds to review: the original in full, or (for a daily game saved
 * before guesses were kept) its scores alone, with no marks.
 */
function reviewRounds(played: PlayedGame, ids: string[]): RoundResult[] {
  return played.rounds ?? played.scores.map((score, i) => ({ questionId: ids[i] ?? '', guess: null, distanceKm: NaN, score }));
}

export class App {
  private phase: Phase = 'start';
  private game: SavedGame;
  private units: Units;
  private readonly slip: HTMLElement;
  private readonly panelVeil: HTMLElement;
  private readonly panel: HTMLElement;
  private readonly header: HTMLElement;
  private readonly live: HTMLElement;
  private readonly compass: HTMLElement;
  private primary: HTMLButtonElement | null = null;
  private countdownTimer = 0;
  private revealToken = 0;
  /** Last input type, so keyboard users get focus moved for them. */
  private keyboardMode = false;
  private confirming = false;
  /** The day's anonymous stats, as last fetched; null if unavailable. */
  private dayStats: DayStats | null = null;
  private statsState: 'loading' | 'ready' | 'unavailable' = 'loading';
  private statsFetchedAt = 0;
  private statsToken = 0;
  /** One submission attempt per visit: the finish, or a retry when the page is next opened. */
  private submitTried = false;
  /** Where the results screen shows stats, while it is open. */
  private statsSlot: HTMLElement | null = null;
  private averageCells: { cell: HTMLElement; row: HTMLElement; label: string }[] = [];
  /** Wikipedia, reachable only for questions already answered. */
  private readonly readMore: ReadMore;
  private readonly gazetteer: Gazetteer;
  /** The leaderboards, made the first time they are opened. */
  private honours: RollOfHonour | null = null;
  /** "Your Almanac", made the first time it is opened. */
  private almanac: AlmanacPage | null = null;
  /** The marks on the map of past guesses, newest first. */
  private almanacDots: GuessDot[] = [];
  /** Where the Almanac page was scrolled to, for coming back from its map. */
  private almanacScroll = 0;
  private readonly summaries: SummaryCache | null;
  private readonly reading: ReadingList | null;
  /** Played (the default), practice (never scored) or review (read-only). */
  private readonly mode: PuzzleMode;
  /** The day's original result, in practice and review. */
  private readonly original: PlayedGame | null;
  /** Reviewing a day whose guesses weren't kept, only its scores. */
  private readonly guessesMissing: boolean;
  /** The question shown in the step-by-step review, while it is open. */
  private stepAt: number | null = null;
  /** The player's name on the roll: undefined until known (or without stats), null for none. */
  private username: string | null | undefined = undefined;
  /** "Claim a username" under the masthead, for players without one. */
  private readonly claimLink: HTMLButtonElement;
  /** Where the results screen asks for a username, while it is open. */
  private claimSlot: HTMLElement | null = null;
  private claimRank: HTMLElement | null = null;
  private claimView: 'ask' | 'form' | 'done' | 'off' = 'ask';
  /** Today's board, for where the player would rank. */
  private todayBoard: Leaderboard | null = null;
  private boardRequested = false;
  /** Private leagues; null when they aren't available. */
  private readonly leagues: LeagueService | null;
  /** A join link to answer before anything else; cleared once shown. */
  private joinCode: string | null;
  /** Where the results screen lists the player's league standings, while it is open. */
  private standingsSlot: HTMLElement | null = null;
  /** The player's place today in each league, as last fetched. */
  private standings: Standing[] | null = null;
  private standingsFetchedAt = 0;
  private standingsToken = 0;
  /** Today's result going to the server (once a visit), for whatever needs it in first. */
  private submission: Promise<void> | null = null;
  /** "What's new", if there is a notice. */
  private readonly whatsNew: WhatsNew | null;
  /** Not the production site: never submits, and says so. */
  private readonly preview: boolean;
  /** Draws a score card. */
  private readonly drawCard: CardRenderer;
  /** The end screen's card, drawn once for what it shows and reused until that changes. */
  private card: { key: string; promise: Promise<RenderedCard | null> } | null = null;
  /** The card and its buttons on the results screen, while it is open. */
  private shareCard: ShareCard | null = null;
  private cardTimer = 0;
  /** A past day's card, from "Share" in the list of past puzzles. */
  private shareSheet: ShareSheet | null = null;

  constructor(
    private readonly root: HTMLElement,
    private readonly map: GlobeView,
    private readonly puzzle: Puzzle,
    private readonly store: Persistence,
    private readonly clock: Clock,
    /** Country outlines for the same-country floor (scoring only); null if unavailable. */
    private readonly countries: () => Promise<CountryLookup | null>,
    /** Anonymous daily stats; null when not configured. */
    private readonly statsService: StatsService | null = null,
    /** Wikipedia summaries for "Read more"; null to offer the note and link alone. */
    summaries: SummaryCache | null = null,
    /** "Further reading" books for Read more; null to leave them out. */
    reading: ReadingList | null = null,
    /** The whole question bank and schedule, for "Your Almanac"; null to leave it out. */
    private readonly bank: AlmanacBank | null = null,
    extras: AppExtras = {},
  ) {
    // Leagues sit on the roll, so they need the stats service too.
    this.leagues = statsService ? (extras.leagues ?? null) : null;
    this.preview = extras.preview === true;
    this.drawCard = extras.cards === undefined ? renderCard : (extras.cards ?? (() => Promise.resolve(null)));
    this.joinCode = this.leagues ? (extras.joinCode ?? null) : null;
    this.summaries = summaries;
    this.reading = reading;
    this.units = store.getUnits();
    const ids = puzzle.questions.map((q) => q.id);
    const fresh = (): SavedGame => ({ dateKey: puzzle.dateKey, puzzle: puzzle.number, questionIds: ids, rounds: [], pendingGuess: null, finished: false });
    const fits = (g: SavedGame | null) => (g && g.puzzle === puzzle.number && g.questionIds.join() === ids.join() ? g : null);
    const original = puzzle.mode === 'practice' || puzzle.mode === 'review' ? store.playedGame(puzzle.dateKey) : null;
    // There is nothing to review without an original result.
    this.mode = puzzle.mode === 'review' && !original ? 'play' : (puzzle.mode ?? 'play');
    this.original = original;
    this.guessesMissing = this.mode === 'review' && !original?.rounds;
    if (this.mode === 'review') {
      this.game = { ...fresh(), rounds: reviewRounds(original!, ids), finished: true };
    } else if (this.mode === 'practice') {
      // Each Replay is a fresh attempt; only one left unfinished carries on.
      const saved = fits(store.loadPracticeGame(puzzle.dateKey));
      this.game = saved && !saved.finished ? saved : fresh();
    } else {
      this.game = fits(puzzle.archive ? store.loadArchiveGame(puzzle.dateKey) : store.loadGame(puzzle.dateKey)) ?? fresh();
    }

    const label = this.mode === 'practice' ? 'Practice' : this.mode === 'review' ? 'Review' : puzzle.archive ? 'Archive' : null;
    this.header = h('header', { class: 'masthead' });
    this.header.innerHTML = cartoucheSVG({
      title: 'Chronomap',
      subtitle: label ? `${label} · No. ${puzzle.number}` : `No. ${puzzle.number}`,
      idPrefix: 'mh',
    });
    if (label) {
      this.header.append(archiveStamp(label));
      root.dataset.mode = label.toLowerCase();
    }
    this.claimLink = h('button', { class: 'claim-link masthead-link', type: 'button', hidden: true, onclick: () => this.openClaim() }, 'Claim a username');
    this.header.append(
      h(
        'div',
        { class: 'masthead-links' },
        bank ? h('button', { class: 'almanac-link masthead-link', type: 'button', onclick: () => this.showAlmanac(this.resumeScreen()) }, 'Your Almanac') : null,
        this.claimLink,
      ),
    );
    const notice = extras.notice === undefined ? defaultNotice() : extras.notice;
    this.whatsNew = notice
      ? new WhatsNew(root, {
          notice,
          context: () => ({ username: this.username, available: (t) => this.canOpen(t) }),
          onClose: (version) => this.store.dismissNotice(version),
          onAction: (target) => this.openFeature(target),
        })
      : null;
    if (this.whatsNew) {
      this.header.querySelector('.masthead-links')!.append(
        h('button', { class: 'whats-new-link masthead-link', type: 'button', 'aria-haspopup': 'dialog', onclick: () => this.whatsNew?.open() }, 'What’s new'),
      );
    }
    this.compass = h('div', { class: 'compass', 'aria-hidden': 'true', html: compassRoseSVG() });
    this.slip = h('section', { class: 'slip', 'aria-label': 'Question', hidden: true });
    this.panel = h('section', { class: 'panel', role: 'dialog', 'aria-modal': 'false' });
    this.panelVeil = h('div', { class: 'panel-veil', hidden: true }, this.panel);
    this.live = h('div', { class: 'sr-only', 'aria-live': 'polite', 'aria-atomic': 'true' });
    root.append(this.compass, this.header, this.slip, this.panelVeil, this.live);
    if (this.preview) root.append(h('p', { class: 'preview-banner', role: 'note' }, PREVIEW_BANNER));
    // After the page itself, like the gazetteer: it sits above everything.
    if (this.whatsNew) root.append(this.whatsNew.element);
    this.readMore = new ReadMore(puzzle.questions, () => this.game.rounds, summaries, reading);
    this.gazetteer = new Gazetteer(root);

    map.onPick((p) => this.onPick(p));
    new ResizeObserver(() => this.updateInsets()).observe(this.slip);
    new ResizeObserver(() => this.updateInsets()).observe(this.header);
    window.addEventListener('resize', () => this.updateInsets());
    document.addEventListener('keydown', (e) => this.onKey(e));
    document.addEventListener('keydown', () => (this.keyboardMode = true), true);
    document.addEventListener('pointerdown', () => (this.keyboardMode = false), true);
    if (statsService) void this.loadProfile();
  }

  /** Decide where to begin: a join link's invitation first, then intro, mid-game, today's results, or the first question to review. */
  start(): void {
    if (this.joinCode) {
      const code = this.joinCode;
      this.joinCode = null;
      this.showJoin(code);
      return;
    }
    if (this.mode === 'review') this.showStep(0);
    else if (this.game.finished) this.showResults(false);
    else if (this.game.rounds.length > 0 || this.game.pendingGuess || this.game.pendingHints) this.beginRound();
    else this.showStart();
    this.showNoticeIfDue();
  }

  // --------------------------------------------------------- what's new ---

  /** Opens "What's new" over the first screen for a returning player, once per version and device, until it expires. */
  private showNoticeIfDue(): void {
    const w = this.whatsNew;
    if (!w || w.isOpen) return;
    const notice = w.notice;
    const due = noticeDue(notice, {
      todayKey: this.clock.todayKey(),
      returning: this.store.hasPastResults(),
      dismissed: this.store.noticeDismissed(notice.version),
    });
    if (due) w.open();
  }

  /** Whether this build has the screen an item's button opens. */
  private canOpen(target: NoticeAction): boolean {
    switch (target) {
      case 'start-league':
        return this.leagues != null;
      case 'claim-username':
        return this.statsService != null;
      case 'almanac':
        return this.bank != null;
      case 'archive':
      case 'play-today':
        return true;
    }
  }

  /** An item's button: the notice is closed; open its feature, returning to what was on screen. */
  private openFeature(target: NoticeAction): void {
    const back = this.resumeScreen();
    switch (target) {
      case 'start-league':
        // A player with no name claims one first; the form to found a league opens once they have.
        this.showHonours(back, this.username === null, null, true);
        break;
      case 'claim-username':
        this.showHonours(back, true);
        break;
      case 'almanac':
        this.showAlmanac(back);
        break;
      case 'archive':
        this.showLedger(back);
        break;
      case 'play-today':
        // Today's daily: its card is at the top of the results once it's finished.
        if (this.puzzle.archive || this.mode !== 'play') location.assign(dayHref());
        else if (this.game.finished) this.showResults(false);
        else if (this.phase === 'start') this.begin();
        else back();
        break;
    }
  }

  // ------------------------------------------------------------- layout ---

  /**
   * Tell the map which parts of it are covered by the slip and masthead, so
   * the whole-world view and fly-tos land in the visible area.
   */
  private updateInsets(): void {
    const mapRect = this.map.element.getBoundingClientRect();
    if (!mapRect.height) return;
    const gap = 10;
    let bottom = 0;
    let right = 0;
    if (!this.slip.hidden) {
      const r = this.slip.getBoundingClientRect();
      // The stylesheet docks the slip at the bottom, or on the right on
      // short landscape screens; it says which via --slip-dock.
      const dock = getComputedStyle(this.slip).getPropertyValue('--slip-dock').trim();
      if (dock === 'right') right = Math.max(0, mapRect.right - r.left + gap);
      else bottom = Math.max(0, mapRect.bottom - r.top + gap);
    }
    // Lets the zoom buttons sit just above the slip on phones.
    this.root.style.setProperty('--slip-clearance', `${Math.round(bottom)}px`);
    // Reserve the masthead's band only if the whole-world view would run
    // underneath it (portrait screens); on wide screens it sits in the margin.
    let top = 0;
    const hr = this.header.getBoundingClientRect();
    if (hr.height && getComputedStyle(this.header).visibility !== 'hidden') {
      const sheet = this.map.fitRectFor({ top: 0, bottom, right });
      const overlaps = sheet.left < hr.right && sheet.right > hr.left && sheet.top < hr.bottom;
      if (overlaps) top = Math.max(0, hr.bottom - mapRect.top + gap);
    }
    this.map.setInsets({ top, bottom, right });
  }

  private setPhase(phase: Phase): void {
    // Leaving the map of past guesses takes its marks away with it.
    if (this.phase === 'almanac-map' && phase !== 'almanac-map') {
      this.map.clearDots();
      this.map.clearMarkers();
    }
    this.phase = phase;
    this.root.dataset.phase = phase;
  }

  private announce(text: string): void {
    this.live.textContent = '';
    window.setTimeout(() => (this.live.textContent = text), 50);
  }

  /** Saves progress where this mode keeps it. A review saves nothing; practice never touches a result. */
  private save(): void {
    if (this.mode === 'review') return;
    if (this.mode === 'practice') this.store.savePracticeGame(this.game);
    else if (this.puzzle.archive) this.store.saveArchiveGame(this.game);
    else this.store.saveGame(this.game);
  }

  private get originalTotal(): number | null {
    return this.original ? sum(this.original.scores) : null;
  }

  private get roundIndex(): number {
    return this.game.rounds.length;
  }

  private get total(): number {
    return this.game.rounds.reduce((s, r) => s + r.score, 0);
  }

  private question(i: number): Question {
    return this.puzzle.questions[i];
  }

  // ------------------------------------------------------------ screens ---

  private showStart(): void {
    this.setPhase('start');
    this.slip.hidden = true;
    this.map.setPickEnabled(false);
    this.map.clearMarkers();
    this.panel.className = 'panel panel-start';
    const practice = this.mode === 'practice';
    this.panel.setAttribute(
      'aria-label',
      practice ? `Chronomap practice, puzzle number ${this.puzzle.number}` : this.puzzle.archive ? `Chronomap archive, puzzle number ${this.puzzle.number}` : 'Chronomap',
    );
    const begin = h('button', { class: 'ink-button big', type: 'button', onclick: () => this.begin() }, practice ? 'Begin practice' : 'Begin');
    const original = this.originalTotal;
    this.primary = begin;
    this.panel.replaceChildren(
      ...nodes(
        h('div', { class: 'start-cartouche', html: cartoucheSVG({ title: 'Chronomap', subtitle: 'A Daily Atlas of History', idPrefix: 'st' }) }),
        practice ? h('p', { class: 'start-stamp' }, archiveStamp('Practice')) : this.puzzle.archive ? h('p', { class: 'start-stamp' }, archiveStamp()) : null,
        h('p', { class: 'start-date' }, this.puzzle.dateLabel),
        h('p', { class: 'start-number' }, `Puzzle No. ${this.puzzle.number}`),
        h('div', { class: 'rule', 'aria-hidden': 'true' }),
        h(
          'p',
          { class: 'start-blurb' },
          'Seven events from history, each with its date. Mark on the globe where each one took place: the nearer your mark, the more points you score, up to 1,000 a round. The questions grow harder as you go.',
        ),
        practice
          ? h(
              'p',
              { class: 'archive-note practice-note' },
              h('strong', null, 'Practice: not scored. '),
              `Your original result${original != null ? ` of ${formatNumber(original)}` : ''} stays as it is. This replay never counts towards your streak, averages or the leaderboards.`,
            )
          : this.puzzle.archive
            ? h('p', { class: 'archive-note' }, `From the archive: this game is kept apart from your daily results and doesn't count towards your streak.`)
            : null,
        this.helpList(),
        begin,
        this.archiveLinks(() => this.showStart()),
      ),
    );
    this.panelVeil.hidden = false;
    this.updateInsets();
    this.map.resetView(0);
    requestAnimationFrame(() => begin.focus());
  }

  /**
   * "Past puzzles", the Roll of Honour and "Claim a username" (with stats
   * on), and away from today's daily, "Today's puzzle" (and its review, once
   * it is played).
   */
  private archiveLinks(back: () => void): HTMLElement {
    const awayFromToday = this.puzzle.archive || this.mode !== 'play';
    const today = this.clock.todayKey();
    const reviewingToday = this.mode === 'review' && this.puzzle.dateKey === today;
    const todayPlayed = awayFromToday && !reviewingToday && this.store.playedGame(today) != null;
    return h(
      'p',
      { class: 'archive-links' },
      this.bank ? h('button', { class: 'ink-button subtle', type: 'button', onclick: () => this.showAlmanac(back) }, 'Your Almanac') : null,
      h('button', { class: 'ink-button subtle', type: 'button', onclick: () => this.showLedger(back) }, 'Past puzzles'),
      this.statsService
        ? h('button', { class: 'ink-button subtle', type: 'button', onclick: () => this.showHonours(back) }, 'Roll of Honour')
        : null,
      this.statsService
        ? h(
            'button',
            { class: 'ink-button subtle claim-open', type: 'button', hidden: this.username !== null, onclick: () => this.showHonours(back, true) },
            'Claim a username',
          )
        : null,
      awayFromToday ? h('a', { class: 'ink-button subtle', href: dayHref() }, 'Today’s puzzle') : null,
      this.whatsNew
        ? h('button', { class: 'ink-button subtle whats-new-open', type: 'button', 'aria-haspopup': 'dialog', onclick: () => this.whatsNew?.open() }, 'What’s new')
        : null,
      todayPlayed ? h('a', { class: 'ink-button subtle', href: dayHref(today, 'review') }, 'Review today’s puzzle') : null,
    );
  }

  /** How-to-play notes; folded away once the player has seen them. */
  private helpList(): HTMLElement {
    const list = h(
      'ul',
      { class: 'start-help' },
      h('li', null, 'Drag to turn the globe; scroll, pinch or use the buttons to zoom.'),
      h('li', null, 'Click or tap to place your mark, then confirm.'),
      h('li', null, 'Keyboard: arrows turn, + and − zoom, Space marks the centre, Enter confirms.'),
    );
    if (!this.store.hasSeenIntro()) return list;
    return h('details', { class: 'start-details' }, h('summary', null, 'How to play'), list);
  }

  private begin(): void {
    this.store.setSeenIntro();
    this.beginRound();
  }

  private beginRound(): void {
    const i = this.roundIndex;
    if (i >= ROUNDS) {
      this.finish();
      return;
    }
    this.revealToken++;
    this.setPhase('guess');
    this.panelVeil.hidden = true;
    this.map.clearReview();
    this.map.clearMarkers();
    const q = this.question(i);
    const confirm = h(
      'button',
      { class: 'ink-button primary', type: 'button', disabled: true, onclick: () => void this.confirm() },
      'Confirm',
    );
    this.primary = confirm;
    const hint = h('p', { class: 'slip-hint' }, 'Click or tap the globe to place your mark.');
    this.slip.className = 'slip slip-question';
    this.slip.replaceChildren(
      this.slipHeader(i),
      h(
        'div',
        { class: 'slip-body' },
        h('h2', { class: 'event', id: 'event-title' }, q.event),
        h('p', { class: 'event-date' }, q.dateDisplay),
        this.hintPanel(i),
      ),
      h('div', { class: 'slip-actions' }, hint, confirm),
    );
    this.slip.setAttribute('aria-labelledby', 'event-title');
    this.slip.hidden = false;
    this.map.setPickEnabled(true);
    if (this.game.pendingGuess) this.onPick(this.game.pendingGuess);
    this.updateInsets();
    // Coming back to a round with the region hint taken: the circle again, in view.
    if ((this.game.pendingHints ?? 0) >= 2) this.showHintCircle(i, i === 0 ? 0 : 700);
    else this.map.resetView(i === 0 ? 0 : 700);
    this.announce(`Round ${i + 1} of ${ROUNDS}. ${q.event}, ${q.dateDisplay}. Place your mark on the map.`);
    // Keyboard players land on the map, ready to pan and press Space.
    if (this.keyboardMode) requestAnimationFrame(() => this.map.element.focus({ preventScroll: true }));
  }

  private pips(i: number): HTMLElement {
    return h(
      'span',
      { class: 'pips', role: 'img', 'aria-label': `Difficulty ${i + 1} of ${PIPS}` },
      ...Array.from({ length: PIPS }, (_, p) => h('span', { class: p <= i ? 'pip on' : 'pip' })),
    );
  }

  private slipHeader(i: number): HTMLElement {
    return h(
      'div',
      { class: 'slip-header' },
      h('span', { class: 'round-label' }, `${this.mode === 'practice' ? 'Practice · ' : ''}Round ${roman(i + 1)} of ${roman(ROUNDS)}`),
      this.pips(i),
      h(
        'span',
        { class: 'running-total', 'aria-label': `Score so far ${formatNumber(this.total)}` },
        h('span', { class: 'running-label', 'aria-hidden': 'true' }, 'Score '),
        formatNumber(this.total),
      ),
    );
  }

  // -------------------------------------------------------------- hints ---

  /**
   * The round's hints, under the event while it is in play: what has been
   * revealed so far, the button for the next (with its cost) and how many
   * the game has left.
   */
  private hintPanel(i: number): HTMLElement {
    const q = this.question(i);
    const taken = this.game.pendingHints ?? 0;
    const next = nextHint(this.game, ROUNDS);
    const left = hintsLeft(this.game);
    const line = (text: string, cls = '') =>
      h('p', { class: `hint-text${cls}` }, h('span', { class: 'hint-bulb', 'aria-hidden': 'true' }, '💡'), ' ', text);
    const button =
      taken < HINTS_PER_ROUND
        ? h(
            'button',
            {
              class: 'ink-button subtle small hint-button',
              type: 'button',
              disabled: next == null,
              title: next == null ? 'No hints left in this game' : null,
              onclick: () => this.useHint(),
            },
            hintButtonLabel((taken + 1) as 1 | 2),
          )
        : null;
    return h(
      'div',
      { class: 'hints' },
      taken >= 1 ? line(continentHintText(q)) : null,
      taken >= 2 ? line(HINT_CIRCLE_TEXT, ' hint-circle-text') : null,
      h('p', { class: 'hint-bar' }, button, h('span', { class: 'hints-left' }, `Hints left: ${left}`)),
    );
  }

  /** Takes the next hint for the round in play: it is saved at once, so a reload can't take it back. */
  private useHint(): void {
    if (this.phase !== 'guess' || this.confirming) return;
    const i = this.roundIndex;
    const level = takeHint(this.game, ROUNDS);
    if (level == null) return;
    this.save();
    const q = this.question(i);
    const panel = this.hintPanel(i);
    this.slip.querySelector('.hints')?.replaceWith(panel);
    if (level === 2) this.showHintCircle(i, 800);
    this.announce(
      level === 1
        ? `Hint: ${continentHintText(q)}. This round now scores three quarters of its points.`
        : `Hint: a circle is shaded on the globe. ${HINT_CIRCLE_TEXT} This round now scores half its points.`,
    );
    // Keep the keyboard where it was: on the next hint, or on the map once there are no more.
    const nextButton = panel.querySelector<HTMLButtonElement>('.hint-button:not([disabled])');
    if (nextButton) nextButton.focus({ preventScroll: true });
    else if (this.keyboardMode) this.map.element.focus({ preventScroll: true });
  }

  /** Shades the round's circle and turns the globe to it. */
  private showHintCircle(i: number, duration: number): void {
    const circle = hintCircle(this.question(i));
    this.map.setHintCircle(circle);
    void this.map.fitPoints(circleOutline(circle, 12), duration, 12);
  }

  /** "💡 Hint used: continent (−25%)" on the reveal and review; null with no hints. */
  private hintNote(hints: number | undefined): HTMLElement | null {
    if (!hints) return null;
    return h('p', { class: 'hint-note' }, h('span', { class: 'hint-bulb', 'aria-hidden': 'true' }, bulbs(hints)), ' ', hintsUsedText(hints));
  }

  private onPick(p: LngLat): void {
    if (this.phase !== 'guess') return;
    this.map.setGuess(p);
    this.game.pendingGuess = p;
    this.save();
    if (this.primary) this.primary.disabled = false;
    const hint = this.slip.querySelector('.slip-hint');
    if (hint) hint.textContent = 'Click elsewhere to move your mark.';
  }

  private async confirm(): Promise<void> {
    if (this.phase !== 'guess' || this.confirming) return;
    const guess = this.map.getGuess();
    if (!guess) return;
    // The outlines normally arrived while the map was being read; if not, wait
    // for them (within reason) so the same-country floor isn't missed.
    this.confirming = true;
    this.map.setPickEnabled(false);
    if (this.primary) this.primary.disabled = true;
    for (const b of this.slip.querySelectorAll<HTMLButtonElement>('.hint-button')) b.disabled = true;
    const countries = await Promise.race([
      this.countries(),
      new Promise<null>((resolve) => window.setTimeout(() => resolve(null), COUNTRIES_WAIT_MS)),
    ]);
    this.confirming = false;
    const i = this.roundIndex;
    const q = this.question(i);
    const { distanceKm, score, countryFloor } = scoreGuess(q, guess, countries);
    // Hints are settled as the mark is confirmed: the round keeps them, and the next starts with none.
    const hints = this.game.pendingHints ?? 0;
    this.game.rounds.push({
      questionId: q.id,
      guess,
      distanceKm,
      score: hintedScore(score, hints),
      ...(countryFloor ? { countryFloor } : {}),
      ...(hints ? { hints } : {}),
    });
    this.game.pendingGuess = null;
    delete this.game.pendingHints;
    if (this.game.rounds.length >= ROUNDS) this.game.finished = true;
    this.save();
    this.showReveal(i, true);
  }

  private showReveal(i: number, animate: boolean): void {
    this.setPhase('reveal');
    this.map.setPickEnabled(false);
    const q = this.question(i);
    const r = this.game.rounds[i];
    const answer: LngLat = [q.lng, q.lat];
    const last = i === ROUNDS - 1;
    const next = h(
      'button',
      { class: 'ink-button primary', type: 'button', onclick: () => (last ? this.finish() : this.beginRound()) },
      last ? 'See results' : 'Next',
    );
    this.primary = next;
    const points = h('span', { class: 'points-value' }, animate ? '0' : formatNumber(r.score));
    const distance = h('span', { class: 'distance-value' }, formatDistance(r.distanceKm, this.units));
    const grade = gradeFor(r.score);
    this.slip.className = `slip slip-reveal grade-${grade}`;
    this.slip.replaceChildren(
      this.slipHeader(i),
      h(
        'div',
        { class: 'slip-body' },
        h('h2', { class: 'event small', id: 'event-title' }, q.event, h('span', { class: 'event-date-inline' }, ` — ${q.dateDisplay}`)),
        h(
          'div',
          { class: 'result-line' },
          h('span', { class: `grade-chip grade-${grade}`, 'aria-hidden': 'true' }, emojiFor(r.score)),
          h('span', { class: 'points' }, points, ' points'),
          h('span', { class: 'sep', 'aria-hidden': 'true' }, '·'),
          h('span', { class: 'distance' }, distance, ' away'),
          this.unitToggle(() => (distance.textContent = formatDistance(r.distanceKm, this.units))),
        ),
        this.hintNote(r.hints),
        r.countryFloor ? h('p', { class: 'floor-note' }, floorNote(r.countryFloor, r.hints)) : null,
        h('p', { class: 'note' }, q.note),
      ),
      h(
        'div',
        { class: 'slip-actions' },
        this.readMoreButton(i, { label: last ? 'See results' : 'Next question', go: () => next.click() }) ?? h('span'),
        next,
      ),
    );
    this.slip.hidden = false;
    this.updateInsets();
    // The circle stays on the reveal, so the answer can be seen inside it.
    this.map.setHintCircle((r.hints ?? 0) >= 2 ? hintCircle(q) : null);
    // The guess is locked in, so the entry can be fetched while the reveal plays.
    this.readMore.prefetch(i);
    const token = ++this.revealToken;
    const pts: LngLat[] = r.guess ? [r.guess, answer] : [answer];
    this.map.fitPoints(pts, animate ? 850 : 0, 12);
    if (animate) {
      countUp(points, r.score, formatNumber, 800);
      window.setTimeout(() => {
        if (token === this.revealToken) void this.map.showAnswer(answer, r.guess, true);
      }, 650);
    } else {
      void this.map.showAnswer(answer, r.guess, false);
    }
    this.announce(
      `${formatNumber(r.score)} points. Your mark was ${formatDistance(r.distanceKm, this.units)} from the answer. ${r.hints ? `${hintsUsedText(r.hints)}. ` : ''}${r.countryFloor ? `${floorNote(r.countryFloor, r.hints)} ` : ''}${q.note}`,
    );
    requestAnimationFrame(() => next.focus({ preventScroll: true }));
  }

  private unitToggle(onChange: () => void): HTMLElement {
    const make = (u: Units, label: string) =>
      h(
        'button',
        {
          type: 'button',
          class: this.units === u ? 'unit on' : 'unit',
          'aria-pressed': String(this.units === u),
          onclick: (e: Event) => {
            this.units = u;
            this.store.setUnits(u);
            const group = (e.currentTarget as HTMLElement).parentElement!;
            for (const b of Array.from(group.children) as HTMLElement[]) {
              const on = b.dataset.unit === u;
              b.classList.toggle('on', on);
              b.setAttribute('aria-pressed', String(on));
            }
            onChange();
          },
          dataset: { unit: u },
        },
        label,
      );
    return h('span', { class: 'unit-toggle', role: 'group', 'aria-label': 'Distance units' }, make('km', 'km'), make('mi', 'mi'));
  }

  private finish(): void {
    this.game.finished = true;
    this.save();
    this.showResults(true);
  }

  private showResults(animate: boolean): void {
    this.setPhase('results');
    this.stepAt = null;
    this.slip.hidden = true;
    this.map.setPickEnabled(false);
    this.map.clearMarkers();
    const rounds = this.game.rounds;
    const scores = rounds.map((r) => r.score);
    const hintsTaken = rounds.reduce((n, r) => n + (r.hints ?? 0), 0);
    this.map.showReview(this.reviewItems());

    const mode = this.mode;
    const archive = this.puzzle.archive;
    const playing = mode === 'play';
    const todayDaily = playing && !archive;
    const practice = mode === 'practice';

    const totalEl = h('span', { class: 'total-value' }, animate ? '0' : formatNumber(this.total));
    const step = h(
      'button',
      { class: playing ? 'ink-button subtle' : 'ink-button primary', type: 'button', onclick: () => this.showStep(0) },
      todayDaily ? 'Review today’s puzzle' : mode === 'review' ? 'Step through again' : 'Review question by question',
    );
    // The score card: the end screen's centrepiece; in a review, a smaller one to share the day again.
    const reviewing = mode === 'review';
    const data = this.cardDataNow();
    const shareCard = new ShareCard({
      size: reviewing ? 'compact' : 'hero',
      animate,
      shareLabel: reviewing ? 'Share' : 'Share your result',
      message: () => shareMessage(this.cardDataNow(), location.href),
      describe: () => cardDescription(this.cardDataNow()),
    });
    shareCard.setCard(this.cardFor(data));
    this.shareCard = shareCard;
    this.primary = reviewing ? step : shareCard.shareButton;

    this.averageCells = [];
    const table = h(
      'ol',
      { class: 'breakdown' },
      ...rounds.map((r, i) => {
        const q = this.question(i);
        const dist = knownDistance(r) ? formatDistance(r.distanceKm, this.units) : null;
        const hintsLabel = r.hints ? `, with ${r.hints === 1 ? 'a hint' : `${r.hints} hints`}` : '';
        const label = `Round ${i + 1}: ${q.event}, ${formatNumber(r.score)} points${dist ? `, ${dist} away` : ''}${hintsLabel}`;
        const average = h('span', { class: 'b-avg', 'aria-hidden': 'true' });
        const row = h(
          'button',
          { type: 'button', class: 'breakdown-row', 'aria-label': `${label}. Review it on the map.`, onclick: () => this.showStep(i) },
          h('span', { class: 'b-num' }, roman(i + 1)),
          h('span', { class: 'b-title' }, q.event),
          h('span', { class: 'b-dist' }, dist ?? '—'),
          h(
            'span',
            { class: 'b-score' },
            r.hints ? h('span', { class: 'b-hints', title: hintsUsedText(r.hints) }, bulbs(r.hints)) : null,
            formatNumber(r.score),
          ),
          h('span', { class: 'b-emoji', 'aria-hidden': 'true' }, emojiFor(r.score)),
        );
        this.averageCells.push({ cell: average, row, label });
        const more = this.readMoreButton(i);
        more?.setAttribute('aria-label', `Read more about ${q.event}`);
        if (more) more.className = 'b-more';
        return h('li', { class: 'breakdown-item' }, row, h('span', { class: 'b-sub' }, h('span', { class: 'b-date' }, q.dateDisplay), more), average);
      }),
    );
    this.statsSlot = this.statsService && playing ? h('section', { class: 'day-stats', 'aria-label': 'How everyone else did', 'aria-live': 'polite' }) : null;
    this.claimSlot = this.statsService && todayDaily ? h('section', { class: 'claim-prompt', 'aria-labelledby': 'claim-title', hidden: true }) : null;
    this.claimRank = this.claimSlot ? h('p', { class: 'claim-rank', hidden: true }) : null;
    this.standingsSlot = this.leagues && todayDaily ? h('ul', { class: 'league-standings', 'aria-label': 'Your leagues today', hidden: true }) : null;

    const stats = this.store.stats();
    const countdown = h('span', { class: 'countdown-value' }, '');
    const original = this.originalTotal;
    const stampLabel = practice ? 'Practice' : mode === 'review' ? 'Review' : archive ? 'Archive' : null;
    this.panel.className = `panel panel-results${practice ? ' panel-practice' : ''}`;
    this.panel.setAttribute(
      'aria-label',
      `${practice ? 'Practice results' : mode === 'review' ? 'Review of' : 'Results for'} ${archive && playing ? 'archive ' : ''}puzzle number ${this.puzzle.number}`,
    );
    this.panel.replaceChildren(
      ...nodes(
        reviewing ? null : shareCard.element,
        stampLabel ? h('p', { class: 'start-stamp' }, archiveStamp(stampLabel)) : null,
        h('p', { class: 'results-kicker' }, `Puzzle No. ${this.puzzle.number} · ${this.puzzle.dateLabel}`),
        h('h2', { class: 'results-title' }, practice ? 'Practice: not scored' : 'Your Atlas'),
        h('p', { class: 'total' }, totalEl, h('span', { class: 'total-max' }, ` / ${formatNumber(MAX_SCORE)}`)),
        practice && original != null
          ? h('p', { class: 'practice-compare' }, `Original: ${formatNumber(original)} · Practice: ${formatNumber(this.total)}`)
          : null,
        h('p', { class: 'emoji-row', 'aria-hidden': 'true' }, scores.map(emojiFor).join('')),
        hintsTaken
          ? h(
              'p',
              { class: 'results-hints' },
              h('span', { class: 'hint-bulb', 'aria-hidden': 'true' }, '💡'),
              ` ${hintsTaken} of ${HINTS_PER_GAME} hints used`,
            )
          : null,
        reviewing ? shareCard.element : null,
        this.standingsSlot,
        this.claimSlot,
        table,
        this.statsSlot,
        todayDaily
          ? [
              h(
                'dl',
                { class: 'stats' },
                h('div', null, h('dt', null, 'Played'), h('dd', null, String(stats.played))),
                h('div', null, h('dt', null, 'Streak'), h('dd', null, String(stats.currentStreak))),
                h('div', null, h('dt', null, 'Best streak'), h('dd', null, String(stats.maxStreak))),
                h('div', null, h('dt', null, 'Average'), h('dd', null, formatNumber(stats.averageScore))),
              ),
              h('p', { class: 'countdown' }, 'Next puzzle in ', countdown),
            ]
          : null,
        practice
          ? h('p', { class: 'archive-note' }, 'Practice games are never scored: your original result, streak, averages and the leaderboards are untouched.')
          : null,
        mode === 'review' && this.guessesMissing
          ? h('p', { class: 'archive-note' }, 'Your guesses weren’t recorded for this day, only your scores. The answers are all on the globe.')
          : null,
        playing && archive
          ? h('p', { class: 'archive-note' }, 'Archive games are kept apart from your daily results and don’t count towards your streak.')
          : null,
        h('p', { class: 'archive-links' }, step, h('button', { class: 'ink-button subtle', type: 'button', onclick: () => this.showExplore() }, 'Explore the globe')),
        this.archiveLinks(() => this.showResults(false)),
      ),
    );
    this.panelVeil.hidden = false;
    this.updateInsets();
    this.map.resetView(animate ? 700 : 0);
    if (animate) countUp(totalEl, this.total, formatNumber, 1100);
    if (todayDaily) this.startCountdown(countdown);
    this.renderClaimPrompt();
    // Fresh stats each time the results are opened (they fill up through the day).
    if (Date.now() - this.statsFetchedAt > 30_000) void this.refreshStats();
    else this.renderStats();
    if (Date.now() - this.standingsFetchedAt > 30_000) void this.refreshStandings();
    else this.renderStandings();
    this.announce(
      practice
        ? `Practice finished, not scored. ${formatNumber(this.total)} out of ${formatNumber(MAX_SCORE)}${original != null ? `; your original score was ${formatNumber(original)}` : ''}.`
        : mode === 'review'
          ? `Review of puzzle ${this.puzzle.number}: ${formatNumber(this.total)} out of ${formatNumber(MAX_SCORE)}.`
          : `Finished. ${formatNumber(this.total)} out of ${formatNumber(MAX_SCORE)}.`,
    );
    const focus = this.primary;
    requestAnimationFrame(() => focus?.focus({ preventScroll: true }));
  }

  /** Every round's mark and answer, for the review map. */
  private reviewItems(): { guess: LngLat | null; answer: LngLat }[] {
    return this.game.rounds.map((r, i) => ({ guess: r.guess, answer: [this.question(i).lng, this.question(i).lat] as LngLat }));
  }

  // ---------------------------------------------------------- score card ---

  /** A daily game played on the day, an archive game, or a practice replay; a review shows the original. */
  private cardKind(): CardKind {
    if (this.mode === 'practice') return 'practice';
    if (this.mode === 'review') return this.original?.via === 'archive' ? 'archive' : 'daily';
    return this.puzzle.archive ? 'archive' : 'daily';
  }

  /** What this game's card shows, as things stand: the percentile and leagues arrive after the finish. */
  private cardDataNow(): CardData {
    const stats = this.statsState === 'ready' ? this.dayStats : null;
    return cardData({
      puzzle: this.puzzle.number,
      dateKey: this.puzzle.dateKey,
      kind: this.cardKind(),
      today: this.puzzle.dateKey === this.clock.todayKey(),
      rounds: this.game.rounds,
      topPercent: stats ? topPercent(stats) : null,
      standings: this.standings,
      username: this.username ?? null,
    });
  }

  /** The card for this data: drawn once, then the same image until what it shows changes. */
  private cardFor(data: CardData): Promise<RenderedCard | null> {
    const key = JSON.stringify(data);
    if (this.card?.key === key) return this.card.promise;
    const previous = this.card?.promise;
    const promise = this.drawCard(data);
    this.card = { key, promise };
    // The old image goes once the new one is up.
    if (previous) void promise.then(() => previous.then((c) => c && window.setTimeout(() => URL.revokeObjectURL(c.url), 2000)));
    return promise;
  }

  /** The percentile, a league place or the player's name came in: redraw the card if it now says more. */
  private refreshCard(): void {
    if (!this.shareCard?.element.isConnected) return;
    window.clearTimeout(this.cardTimer);
    // Stats and standings usually land together: one redraw for both.
    this.cardTimer = window.setTimeout(() => {
      const card = this.shareCard;
      if (!card?.element.isConnected) return;
      const data = this.cardDataNow();
      if (this.card?.key !== JSON.stringify(data)) card.setCard(this.cardFor(data));
    }, 150);
  }

  /** "Share" for a finished past day, from the list of past puzzles: its card in a sheet of its own. */
  private openShareSheet(dateKey: string): void {
    const played = this.store.playedGame(dateKey);
    if (!played || this.shareSheet) return;
    const data = cardData({
      puzzle: played.puzzle,
      dateKey,
      kind: played.via === 'archive' ? 'archive' : 'daily',
      today: dateKey === this.clock.todayKey(),
      rounds: played.rounds ?? played.scores.map((score) => ({ score })),
      username: this.username ?? null,
    });
    const drawn = this.drawCard(data);
    const card = new ShareCard({
      size: 'compact',
      animate: false,
      shareLabel: 'Share',
      message: () => shareMessage(data, location.href),
      describe: () => cardDescription(data),
    });
    card.setCard(drawn);
    this.shareSheet = new ShareSheet(this.root, `Share No. ${played.puzzle}`, card, () => {
      this.shareSheet = null;
      void drawn.then((c) => c && window.setTimeout(() => URL.revokeObjectURL(c.url), 30_000));
    });
    this.shareSheet.open();
  }

  // -------------------------------------------------------- claim prompt ---

  /** Fetches the player's name, to know whether to offer one. Never throws. */
  private async loadProfile(): Promise<void> {
    const id = this.store.playerId();
    if (!id || !this.statsService) return; // a name couldn't be kept in this browser
    const profile = await this.statsService.profile(id);
    if (profile) this.setUsername(profile.username);
  }

  private setUsername(name: string | null): void {
    this.username = name;
    this.claimLink.hidden = name !== null;
    for (const el of this.root.querySelectorAll<HTMLElement>('.claim-open')) el.hidden = name !== null;
    this.renderClaimPrompt();
    this.refreshCard();
    if (this.whatsNew?.isOpen) this.whatsNew.refresh();
  }

  /** "Claim a username" from the masthead: the roll, then back to whatever was on screen. */
  private openClaim(): void {
    this.showHonours(this.resumeScreen(), true);
  }

  /** How to get back to the screen showing now. */
  private resumeScreen(): () => void {
    switch (this.phase) {
      case 'start':
        return () => this.showStart();
      case 'guess':
        return () => this.beginRound();
      case 'reveal': {
        const i = this.roundIndex - 1;
        return () => this.showReveal(i, false);
      }
      case 'review': {
        const i = this.stepAt;
        return i != null ? () => this.showStep(i) : () => this.showResults(false);
      }
      case 'ledger':
      case 'honours':
      case 'almanac':
      case 'almanac-map':
      case 'join':
        return this.closeLedger ?? (() => this.start());
      default:
        return () => this.showResults(false);
    }
  }

  /**
   * Whether the end screen asks for a username: a finished daily, today,
   * from a player known to have no name, unless they put it off recently.
   */
  private claimEligible(): boolean {
    if (!this.statsService || this.mode !== 'play' || this.puzzle.archive || !this.game.finished) return false;
    if (this.claimView === 'done') return true;
    if (this.claimView === 'off' || this.username !== null) return false; // undefined: not known yet
    const today = this.clock.todayKey();
    if (this.game.dateKey !== today) return false;
    return this.claimView === 'form' || claimPromptDue(this.store.claimPrompt(), today);
  }

  private renderClaimPrompt(): void {
    const slot = this.claimSlot;
    if (!slot?.isConnected) return;
    if (!this.claimEligible()) {
      slot.hidden = true;
      slot.replaceChildren();
      return;
    }
    slot.hidden = false;
    const title = h('h3', { class: 'claim-title', id: 'claim-title', tabindex: '-1' }, 'Claim your place on the leaderboard');
    if (this.claimView === 'done') {
      const roll = h('button', { class: 'ink-button subtle', type: 'button', onclick: () => this.showHonours(() => this.showResults(false)) }, 'See the Roll of Honour');
      slot.replaceChildren(
        h('h3', { class: 'claim-title', id: 'claim-title' }, 'Your name is on the roll'),
        h('p', { class: 'claim-blurb' }, 'Today’s score, and every daily game you’ve played in this browser, now count under ', h('strong', null, this.username ?? ''), '.'),
        h('p', { class: 'claim-actions' }, roll),
      );
      return;
    }
    if (!this.boardRequested) void this.loadTodayBoard();
    this.updateClaimRank();
    const rank = this.claimRank!;
    if (this.claimView === 'form') {
      if (slot.querySelector('form')) return; // already open: leave what is being typed alone
      const form = claimForm({
        service: this.statsService!,
        playerId: () => this.store.playerId(),
        current: null,
        id: 'claim-name',
        onCancel: () => {
          this.claimView = 'ask';
          this.renderClaimPrompt();
          slot.querySelector<HTMLElement>('.claim-choose')?.focus();
        },
        onClaimed: (name) => {
          this.claimView = 'done';
          this.honours?.named(name);
          this.setUsername(name);
          this.announce(`Your name, ${name}, is on the roll.`);
          slot.querySelector<HTMLElement>('button')?.focus();
        },
      });
      slot.replaceChildren(title, rank, form);
      form.querySelector('input')?.focus();
      return;
    }
    const choose = h(
      'button',
      {
        class: 'ink-button primary claim-choose',
        type: 'button',
        onclick: () => {
          this.claimView = 'form';
          this.renderClaimPrompt();
        },
      },
      'Choose a username',
    );
    const later = h('button', { class: 'ink-button subtle', type: 'button', onclick: () => this.snoozeClaim() }, 'Not now');
    slot.replaceChildren(
      title,
      rank,
      h('p', { class: 'claim-blurb' }, 'Choose a name for the Roll of Honour. No email, no password.'),
      h('p', { class: 'claim-actions' }, choose, later),
    );
  }

  /** "Not now": hidden for a few days; after a few of those, for good. */
  private snoozeClaim(): void {
    const today = this.clock.todayKey();
    this.store.snoozeClaimPrompt(today);
    this.claimView = 'off';
    this.renderClaimPrompt();
    const final = this.store.claimPrompt().snoozes >= MAX_SNOOZES;
    this.announce(
      final
        ? 'We won’t ask again. You can claim a username any time from the links below.'
        : `We’ll ask again in ${SNOOZE_DAYS} days. You can claim a username any time from the links below.`,
    );
    this.primary?.focus({ preventScroll: true });
  }

  private async loadTodayBoard(): Promise<void> {
    if (!this.statsService) return;
    this.boardRequested = true;
    const lb = await this.statsService.leaderboard('today', null);
    if (lb && lb.date === this.game.dateKey) this.todayBoard = lb;
    this.updateClaimRank();
  }

  /** "You'd be 4th of 37 today", once the board (or the day's stats) are in. */
  private updateClaimRank(): void {
    const el = this.claimRank;
    if (!el) return;
    const better = this.statsState === 'ready' && this.dayStats ? betterThan(this.dayStats) : null;
    const p = projectedRank(this.total, this.todayBoard, better);
    el.textContent = p ? projectionText(p) : '';
    el.hidden = !p;
  }

  // -------------------------------------------------------------- stats ---

  /** Submits today's result if it is due, then fetches the day's stats. Never throws. */
  private async refreshStats(): Promise<void> {
    if (!this.statsService || !this.game.finished || this.mode !== 'play') return;
    const token = ++this.statsToken;
    if (!this.dayStats) this.statsState = 'loading';
    this.renderStats();
    await this.submitOnce();
    const stats = await this.statsService.stats(this.puzzle.dateKey, this.total);
    if (token !== this.statsToken) return;
    // Keep what we had if a refresh fails; say "unavailable" only with nothing to show.
    if (stats || !this.dayStats) {
      this.dayStats = stats;
      this.statsState = stats ? 'ready' : 'unavailable';
    }
    this.statsFetchedAt = Date.now();
    this.renderStats();
    this.updateClaimRank();
  }

  /** Submits today's result if it is due, once a visit; every caller waits for the same attempt. */
  private submitOnce(): Promise<void> {
    return (this.submission ??= this.submitIfDue());
  }

  // ------------------------------------------------------------ leagues ---

  /**
   * "Office League: 2nd of 9 today", one line per league, under today's
   * score. Fetched once today's result is in, so it counts. Never throws.
   */
  private async refreshStandings(): Promise<void> {
    const service = this.leagues;
    if (!service || !this.standingsSlot || this.game.dateKey !== this.clock.todayKey()) return;
    const token = ++this.standingsToken;
    await this.submitOnce();
    const id = this.store.playerId();
    if (!id) return;
    const standings = await service.standings(id);
    if (token !== this.standingsToken) return;
    if (standings) {
      this.standings = standings;
      this.standingsFetchedAt = Date.now();
    }
    this.renderStandings();
  }

  private renderStandings(): void {
    this.refreshCard();
    const slot = this.standingsSlot;
    if (!slot?.isConnected) return;
    const lines = this.standings ? standingLines(this.standings) : [];
    slot.hidden = lines.length === 0;
    slot.replaceChildren(
      ...lines.map((line) =>
        h(
          'li',
          null,
          h(
            'button',
            { type: 'button', class: 'league-standing', onclick: () => this.showHonours(() => this.showResults(false), false, line.id) },
            line.text,
          ),
        ),
      ),
    );
  }

  /** The player's leagues changed: the end screen's lines need fetching again. */
  private leaguesChanged(): void {
    this.standingsFetchedAt = 0;
    this.standings = null;
  }

  /** What a join link opens: the invitation, then on to the puzzle. */
  private showJoin(code: string): void {
    const leagues = this.leagues;
    if (!leagues || !this.statsService) return this.start();
    this.setPhase('join');
    window.clearInterval(this.countdownTimer);
    this.slip.hidden = true;
    this.map.setPickEnabled(false);
    const carryOn = () => this.start();
    const invitation = new JoinInvitation({
      code,
      leagues,
      stats: this.statsService,
      playerId: () => this.store.playerId(),
      onNamed: (name) => {
        this.honours?.named(name);
        this.setUsername(name);
      },
      onJoined: () => {
        this.leaguesChanged();
        this.announce('You’ve joined the league.');
      },
      onView: (league) => this.showHonours(carryOn, false, league.id),
      onClose: carryOn,
    });
    this.primary = null;
    this.closeLedger = carryOn;
    this.panel.className = 'panel panel-honours panel-join';
    this.panel.setAttribute('aria-label', 'An invitation to join a league');
    this.panel.replaceChildren(
      h('p', { class: 'results-kicker' }, 'An invitation'),
      h('h2', { class: 'results-title' }, 'A Private League'),
      h('div', { class: 'rule', 'aria-hidden': 'true' }),
      invitation.element,
    );
    this.panelVeil.hidden = false;
    this.panelVeil.scrollTop = 0;
    this.updateInsets();
    this.map.resetView(0);
    void invitation.open();
  }

  /**
   * Today's daily result goes to the stats once: when it is finished, or, if
   * that failed, on the next visit. Archive games never submit.
   */
  private async submitIfDue(): Promise<void> {
    const service = this.statsService;
    if (!service || this.preview || this.submitTried || this.mode !== 'play' || this.puzzle.archive || !this.game.finished || this.game.rounds.length !== ROUNDS) return;
    const date = this.game.dateKey;
    if (date !== this.clock.todayKey()) return; // the database takes only today's results
    const state = this.store.submission(date);
    if (state.done || state.tries >= 2) return;
    const playerId = this.store.playerId();
    if (!playerId) return;
    this.submitTried = true;
    const rounds = this.game.rounds.map((r) => r.score);
    const hints = this.game.rounds.map((r) => r.hints ?? 0);
    const ok = await service.submit({ playerId, date, total: rounds.reduce((a, b) => a + b, 0), rounds, hints });
    this.store.recordSubmission(date, ok);
  }

  private renderStats(): void {
    this.refreshCard();
    const slot = this.statsSlot;
    if (!slot?.isConnected) return;
    const stats = this.statsState === 'ready' ? this.dayStats : null;
    const archive = this.puzzle.archive;
    const title = h('h3', { class: 'day-stats-title' }, archive ? 'That Day’s Returns' : 'The Day’s Returns');

    for (const [i, { cell, row, label }] of this.averageCells.entries()) {
      const avg = stats?.players ? stats.questionAverages[i] : null;
      cell.textContent = avg != null ? `avg ${formatNumber(avg)}` : '';
      row.setAttribute('aria-label', `${label}${avg != null ? `; everyone's average ${formatNumber(avg)}` : ''}. Show on map.`);
    }

    if (!stats) {
      const text = this.statsState === 'loading' ? 'Consulting the ledgers…' : 'Stats unavailable.';
      slot.replaceChildren(title, h('p', { class: 'day-stats-note' }, text));
      return;
    }
    if (stats.players === 0) {
      const text = archive ? 'No results were recorded for this day.' : 'No results in yet, so check back later.';
      slot.replaceChildren(title, h('p', { class: 'day-stats-note' }, text));
      return;
    }

    const n = stats.players;
    const explorers = `${formatNumber(n)} ${n === 1 ? 'explorer' : 'explorers'}`;
    const pct = betterThan(stats);
    const hardest = hardestQuestion(stats);
    const plate = h('div', { class: 'stats-plate', html: statsPlateSVG(stats, this.total, `plate${this.puzzle.number}`) });
    slot.replaceChildren(
      ...nodes(
        title,
        h(
          'p',
          { class: 'day-stats-line' },
          `${explorers} ${archive ? 'that day' : 'today'}`,
          h('span', { class: 'sep', 'aria-hidden': 'true' }, ' · '),
          `average ${formatNumber(stats.average ?? 0)}`,
        ),
        pct != null
          ? h('p', { class: 'day-stats-rank' }, archive ? 'You’d have scored better than ' : 'You scored better than ', h('strong', null, `${pct}%`), ' of players.')
          : null,
        plate,
        hardest != null && n > 1
          ? h('p', { class: 'day-stats-note' }, `Hardest question: ${roman(hardest + 1)}, averaging ${formatNumber(stats.questionAverages[hardest] ?? 0)}.`)
          : null,
        isEarlyDays(stats)
          ? h(
              'p',
              { class: 'day-stats-note' },
              archive ? `Only ${explorers} played that day.` : `Early days: only ${explorers} so far, so check back later.`,
            )
          : null,
        archive ? h('p', { class: 'day-stats-note' }, 'Archive games are compared, never counted.') : null,
      ),
    );
  }

  private startCountdown(node: HTMLElement): void {
    window.clearInterval(this.countdownTimer);
    const tick = () => {
      const ms = this.clock.msUntilNext();
      if (ms <= 0 || this.clock.todayKey() !== this.puzzle.dateKey) {
        window.clearInterval(this.countdownTimer);
        node.replaceChildren(
          h('button', { class: 'ink-button subtle', type: 'button', onclick: () => location.reload() }, 'Play the new puzzle'),
        );
        return;
      }
      const s = Math.floor(ms / 1000);
      const pad = (n: number) => String(n).padStart(2, '0');
      node.textContent = `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
    };
    tick();
    this.countdownTimer = window.setInterval(tick, 1000);
  }

  /** Results map view: every guess and answer, with a slip to go back. */
  private showExplore(): void {
    this.setPhase('review');
    this.stepAt = null;
    this.panelVeil.hidden = true;
    const back = h('button', { class: 'ink-button primary', type: 'button', onclick: () => this.closeReview() }, 'Back to results');
    this.primary = back;
    this.slip.className = 'slip slip-review';
    this.slip.replaceChildren(
      h(
        'div',
        { class: 'slip-body' },
        h(
          'p',
          { class: 'slip-hint' },
          this.guessesMissing
            ? 'Where history happened. Your guesses weren’t recorded for this day.'
            : 'Every mark you made, and where history happened. Turn and zoom the globe to explore.',
        ),
      ),
      h('div', { class: 'slip-actions' }, h('span'), back),
    );
    this.slip.hidden = false;
    this.updateInsets();
    this.map.setHintCircle(null);
    this.map.highlightReview(null);
    requestAnimationFrame(() => back.focus({ preventScroll: true }));
  }

  /**
   * The review, one question at a time: the event and its date, the mark
   * and the answer with the arc between them, distance, score and Read more.
   */
  private showStep(i: number): void {
    const rounds = this.game.rounds;
    if (!rounds[i]) return;
    const entering = this.phase !== 'review';
    this.setPhase('review');
    this.stepAt = i;
    window.clearInterval(this.countdownTimer);
    this.panelVeil.hidden = true;
    this.map.setPickEnabled(false);
    // The marks and arcs are drawn once, on the way in; each step then turns to its own.
    if (entering) this.map.showReview(this.reviewItems());

    const n = rounds.length;
    const q = this.question(i);
    const r = rounds[i];
    const last = i === n - 1;
    const prev = h(
      'button',
      { class: 'ink-button subtle step-prev', type: 'button', disabled: i === 0, 'aria-label': 'Previous question', title: 'Previous question', onclick: () => this.showStep(i - 1) },
      '‹',
    );
    const next = h(
      'button',
      { class: 'ink-button primary', type: 'button', onclick: () => (last ? this.closeReview() : this.showStep(i + 1)) },
      last ? 'Done' : 'Next',
    );
    this.primary = next;
    const close = h('button', { class: 'step-close', type: 'button', 'aria-label': 'Close the review', onclick: () => this.closeReview() }, 'Close');
    const known = knownDistance(r);
    const distance = h('span', { class: 'distance-value' }, known ? formatDistance(r.distanceKm, this.units) : '');
    const grade = gradeFor(r.score);
    const missing = this.guessesMissing ? 'Your guesses weren’t recorded for this day.' : 'No mark was recorded for this question.';

    this.slip.className = `slip slip-reveal slip-step grade-${grade}`;
    this.slip.replaceChildren(
      h(
        'div',
        { class: 'slip-header' },
        h('span', { class: 'round-label' }, `${this.mode === 'practice' ? 'Practice' : 'Review'} · ${roman(i + 1)} of ${roman(n)}`),
        this.pips(i),
        close,
      ),
      h(
        'div',
        { class: 'slip-body' },
        h('h2', { class: 'event small', id: 'event-title' }, q.event, h('span', { class: 'event-date-inline' }, ` — ${q.dateDisplay}`)),
        h(
          'div',
          { class: 'result-line' },
          h('span', { class: `grade-chip grade-${grade}`, 'aria-hidden': 'true' }, emojiFor(r.score)),
          h('span', { class: 'points' }, formatNumber(r.score), ' points'),
          known
            ? [
                h('span', { class: 'sep', 'aria-hidden': 'true' }, '·'),
                h('span', { class: 'distance' }, distance, ' away'),
                this.unitToggle(() => (distance.textContent = formatDistance(r.distanceKm, this.units))),
              ]
            : null,
        ),
        known ? null : h('p', { class: 'missing-note' }, missing),
        this.hintNote(r.hints),
        r.countryFloor ? h('p', { class: 'floor-note' }, floorNote(r.countryFloor, r.hints)) : null,
        h('p', { class: 'note' }, q.note),
      ),
      h(
        'div',
        { class: 'slip-actions' },
        this.readMoreButton(i, { label: last ? 'Done' : 'Next question', go: () => next.click() }) ?? h('span'),
        h('span', { class: 'step-nav' }, prev, next),
      ),
    );
    this.slip.setAttribute('aria-labelledby', 'event-title');
    this.slip.hidden = false;
    this.updateInsets();
    this.map.highlightReview(i);
    this.map.setHintCircle((r.hints ?? 0) >= 2 ? hintCircle(q) : null);
    this.announce(
      `Question ${i + 1} of ${n}. ${q.event}, ${q.dateDisplay}. ${formatNumber(r.score)} points${known ? `, ${formatDistance(r.distanceKm, this.units)} away` : `. ${missing}`}. ${r.hints ? `${hintsUsedText(r.hints)}. ` : ''}${q.note}`,
    );
    requestAnimationFrame(() => next.focus({ preventScroll: true }));
  }

  // ------------------------------------------------------------- ledger ---

  /** The almanac of past puzzles, like a page from a ledger. */
  private showLedger(back: () => void): void {
    this.setPhase('ledger');
    window.clearInterval(this.countdownTimer);
    this.slip.hidden = true;
    this.map.setPickEnabled(false);
    const today = this.clock.todayKey();
    const days = archiveDays(today);
    const past = this.store.pastDays(today);
    const close = h('button', { class: 'ink-button primary', type: 'button', onclick: () => back() }, 'Close');
    this.primary = close;
    this.closeLedger = back;

    const months: HTMLElement[] = [];
    let list: HTMLElement | null = null;
    let month = '';
    for (const d of days) {
      if (monthLabel(d) !== month) {
        month = monthLabel(d);
        list = h('ol', { class: 'ledger' });
        months.push(h('section', { class: 'ledger-month', 'aria-label': month }, h('h3', null, month), list));
      }
      list!.append(h('li', null, this.ledgerRow(d, past[d])));
    }

    this.panel.className = 'panel panel-ledger';
    this.panel.setAttribute('aria-label', 'Past puzzles');
    this.panel.replaceChildren(
      h('p', { class: 'results-kicker' }, `Every puzzle since ${formatDateLabel(LAUNCH_DATE).split(' ').slice(1).join(' ')}`),
      h('h2', { class: 'results-title' }, 'The Almanac'),
      h('div', { class: 'rule', 'aria-hidden': 'true' }),
      days.length
        ? h('div', { class: 'ledger-pages' }, months)
        : h('p', { class: 'archive-note' }, 'Nothing here yet: each day’s puzzle joins the almanac the day after.'),
      h('p', { class: 'archive-note' }, 'Today’s puzzle joins the almanac tomorrow. Archive games don’t count towards your streak.'),
      close,
    );
    this.panelVeil.hidden = false;
    this.panelVeil.scrollTop = 0;
    requestAnimationFrame(() => (this.panel.querySelector<HTMLElement>('a.ledger-row') ?? close).focus({ preventScroll: true }));
  }

  private closeLedger: (() => void) | null = null;

  // ------------------------------------------------------ roll of honour ---

  /** The leaderboards and the player's name, on a ledger page. */
  private showHonours(back: () => void, focusName = false, league: string | null = null, foundLeague = false): void {
    if (!this.statsService) return;
    this.setPhase('honours');
    window.clearInterval(this.countdownTimer);
    this.slip.hidden = true;
    this.map.setPickEnabled(false);
    const honours = (this.honours ??= new RollOfHonour(
      this.statsService,
      this.store,
      (name) => this.setUsername(name),
      this.leagues,
      () => this.leaguesChanged(),
    ));
    const close = h('button', { class: 'ink-button primary', type: 'button', onclick: () => back() }, 'Close');
    this.primary = close;
    this.closeLedger = back;
    this.panel.className = 'panel panel-honours';
    this.panel.setAttribute('aria-label', 'Roll of Honour');
    this.panel.replaceChildren(
      h('p', { class: 'results-kicker' }, 'Daily games, played on the day'),
      h('h2', { class: 'results-title' }, 'Roll of Honour'),
      h('div', { class: 'rule', 'aria-hidden': 'true' }),
      honours.element,
      close,
    );
    honours.open({ focusName, league, foundLeague });
    this.panelVeil.hidden = false;
    this.panelVeil.scrollTop = 0;
    // From "Claim a username", the name field takes focus once the profile is in;
    // from "Start a league", the league's name field does.
    if (!focusName && !foundLeague) requestAnimationFrame(() => honours.focusTarget.focus({ preventScroll: true }));
  }

  // -------------------------------------------------------- your almanac ---

  /** The player's own record, on a ledger page. */
  private showAlmanac(back: () => void, restoreScroll = false): void {
    if (!this.bank) return;
    this.setPhase('almanac');
    window.clearInterval(this.countdownTimer);
    this.slip.hidden = true;
    this.map.setPickEnabled(false);
    const almanac = (this.almanac ??= new AlmanacPage(this.store, this.statsService, this.bank, () => this.clock.todayKey(), (dots) => this.showAlmanacMap(dots)));
    const close = h('button', { class: 'ink-button primary', type: 'button', onclick: () => back() }, 'Close');
    this.primary = close;
    this.closeLedger = back;
    this.panel.className = 'panel panel-almanac';
    this.panel.setAttribute('aria-label', 'Your Almanac');
    this.panel.replaceChildren(
      h('p', { class: 'results-kicker' }, 'A record of your own games'),
      h('h2', { class: 'results-title' }, 'Your Almanac'),
      h('div', { class: 'rule', 'aria-hidden': 'true' }),
      almanac.element,
      close,
    );
    almanac.open();
    this.panelVeil.hidden = false;
    this.panelVeil.scrollTop = restoreScroll ? this.almanacScroll : 0;
    if (!restoreScroll) requestAnimationFrame(() => almanac.focusTarget.focus({ preventScroll: true }));
  }

  private backToAlmanac(): void {
    const back = this.closeLedger ?? (() => this.start());
    this.slip.hidden = true;
    this.showAlmanac(back, true);
    requestAnimationFrame(() => this.panel.querySelector<HTMLElement>('.almanac-map-button')?.focus({ preventScroll: true }));
  }

  /** The globe with every past mark as a small dot in its score's colour; newest first when stepping through. */
  private showAlmanacMap(dots: GuessDot[]): void {
    if (!dots.length) return;
    this.almanacScroll = this.panelVeil.scrollTop;
    this.almanacDots = [...dots].sort((a, b) => (a.dateKey === b.dateKey ? a.index - b.index : a.dateKey < b.dateKey ? 1 : -1));
    this.setPhase('almanac-map');
    this.panelVeil.hidden = true;
    this.map.setPickEnabled(false);
    this.map.clearReview();
    this.map.clearMarkers();
    this.map.showDots(
      this.almanacDots.map((d) => ({ p: d.guess, grade: gradeFor(d.score) })),
      (i) => this.showAlmanacMark(i),
    );
    this.showAlmanacMark(null);
    void this.map.fitPoints(
      this.almanacDots.map((d) => d.guess),
      800,
      4,
    );
  }

  /** One past mark on the map of guesses (null: none, just the key). */
  private showAlmanacMark(i: number | null): void {
    const dots = this.almanacDots;
    if (i != null && !dots[i]) return;
    const n = dots.length;
    const back = h('button', { class: 'step-close', type: 'button', 'aria-label': 'Back to your almanac', onclick: () => this.backToAlmanac() }, 'Close');
    const prev = h(
      'button',
      { class: 'ink-button subtle step-prev', type: 'button', disabled: i == null || i === 0, 'aria-label': 'Newer mark', title: 'Newer mark', onclick: () => this.showAlmanacMark((i ?? 0) - 1) },
      '‹',
    );
    const next = h(
      'button',
      { class: 'ink-button primary', type: 'button', disabled: i === n - 1, onclick: () => this.showAlmanacMark(i == null ? 0 : i + 1) },
      i == null ? 'Latest mark' : 'Older',
    );
    this.primary = next;
    const legend = h(
      'span',
      { class: 'dot-key', 'aria-hidden': 'true' },
      ...[
        ['great', '900+'],
        ['good', '600+'],
        ['fair', '300+'],
        ['poor', 'under 300'],
      ].map(([g, label]) => h('span', { class: `dot-swatch grade-${g}` }, label)),
    );

    let body: HTMLElement;
    let readMore: HTMLElement | null = null;
    let spoken: string;
    const d = i == null ? null : dots[i];
    const q = d ? this.bank?.questions.find((x) => x.id === d.questionId) : undefined;
    if (d && q) {
      const grade = gradeFor(d.score);
      const distance = h('span', { class: 'distance-value' }, formatDistance(d.distanceKm, this.units));
      body = h(
        'div',
        { class: 'slip-body' },
        h('p', { class: 'mark-kicker' }, `Puzzle No. ${puzzleNumber(d.dateKey)} · ${shortDay(d.dateKey)} · Round ${roman(d.index + 1)}`),
        h('h2', { class: 'event small', id: 'event-title' }, q.event, h('span', { class: 'event-date-inline' }, ` — ${q.dateDisplay}`)),
        h(
          'div',
          { class: 'result-line' },
          h('span', { class: `grade-chip grade-${grade}`, 'aria-hidden': 'true' }, emojiFor(d.score)),
          h('span', { class: 'points' }, formatNumber(d.score), ' points'),
          h('span', { class: 'sep', 'aria-hidden': 'true' }, '·'),
          h('span', { class: 'distance' }, distance, ' away'),
          this.unitToggle(() => (distance.textContent = formatDistance(d.distanceKm, this.units))),
        ),
      );
      readMore = h(
        'button',
        { class: 'ink-button subtle read-more', type: 'button', 'aria-haspopup': 'dialog', onclick: () => this.openAlmanacEntry(q, d.index) },
        'Read more',
      );
      spoken = `Mark ${i! + 1} of ${n}: ${q.event}, ${q.dateDisplay}. ${formatNumber(d.score)} points, ${formatDistance(d.distanceKm, this.units)} away.`;
      this.map.selectDot(i);
      void this.map.showAnswer([q.lng, q.lat], d.guess, false);
      void this.map.fitPoints([d.guess, [q.lng, q.lat]], 800, 12);
    } else {
      body = h(
        'div',
        { class: 'slip-body' },
        h('p', { class: 'slip-hint' }, `${formatNumber(n)} ${n === 1 ? 'mark' : 'marks'} from your games. Tap a dot to see the event, or step through them.`),
      );
      spoken = `Your guesses: ${n} ${n === 1 ? 'mark' : 'marks'} on the globe. Tap a dot, or use Latest mark to step through them.`;
      this.map.selectDot(null);
      this.map.clearMarkers();
    }

    this.slip.className = 'slip slip-review slip-marks';
    this.slip.replaceChildren(
      h('div', { class: 'slip-header' }, h('span', { class: 'round-label' }, i == null ? 'Your guesses' : `Your guesses · ${i + 1} of ${n}`), legend, back),
      body,
      h('div', { class: 'slip-actions' }, readMore ?? h('span'), h('span', { class: 'step-nav' }, prev, next)),
    );
    if (d && q) this.slip.setAttribute('aria-labelledby', 'event-title');
    else this.slip.removeAttribute('aria-labelledby');
    this.slip.hidden = false;
    this.updateInsets();
    this.announce(spoken);
    requestAnimationFrame(() => (next.disabled ? prev : next).focus({ preventScroll: true }));
  }

  /** Read more for a past mark: its question has been played, so nothing is given away. */
  private openAlmanacEntry(q: Question, index: number): void {
    this.gazetteer.open({
      question: q,
      index,
      articleUrl: q.source,
      summary: this.summaries ? this.summaries.get(q.source) : Promise.resolve(null),
      books: this.reading ? this.reading.books(q) : Promise.resolve([]),
    });
  }

  private ledgerRow(dateKey: string, day: PastDay | undefined): HTMLElement {
    const total = day ? day.scores.reduce((a, b) => a + b, 0) : 0;
    const label = `No. ${puzzleNumber(dateKey)}`;
    const date = shortDate(dateKey);
    let entry: HTMLElement;
    let spoken: string;
    if (!day) {
      entry = h('span', { class: 'ledger-entry unplayed' }, 'Unplayed');
      spoken = 'not played';
    } else if (!day.finished) {
      entry = h('span', { class: 'ledger-entry unplayed' }, `In progress · ${day.scores.length} of ${ROUNDS}`);
      spoken = `in progress, ${day.scores.length} of ${ROUNDS} rounds`;
    } else {
      entry = h(
        'span',
        { class: 'ledger-entry' },
        h('span', { class: 'ledger-squares', 'aria-hidden': 'true' }, day.scores.map(emojiFor).join('')),
        h('span', { class: 'ledger-score' }, formatNumber(total)),
      );
      spoken = `${formatNumber(total)} points${day.via === 'daily' ? ', played on the day' : ', from the archive'}`;
    }
    const cells = [
      h('span', { class: 'ledger-no' }, label),
      h('span', { class: 'ledger-date' }, date, day?.via === 'daily' && day.finished ? h('span', { class: 'ledger-ontheday' }, ' · on the day') : null),
      h('span', { class: 'ledger-leader', 'aria-hidden': 'true' }),
      entry,
    ];
    // A finished day is in the books: review it, or replay it as practice. Everything else opens in the archive.
    if (day?.finished) {
      const actions = h(
        'span',
        { class: 'ledger-actions' },
        h('a', { class: 'ledger-action', href: dayHref(dateKey, 'review'), 'aria-label': `Review ${label}, ${date}` }, 'Review'),
        h('a', { class: 'ledger-action', href: dayHref(dateKey, 'practice'), 'aria-label': `Replay ${label}, ${date}, as practice (not scored)` }, 'Replay'),
        h(
          'button',
          { class: 'ledger-action ledger-share', type: 'button', 'aria-haspopup': 'dialog', 'aria-label': `Share your result for ${label}, ${date}`, onclick: () => this.openShareSheet(dateKey) },
          'Share',
        ),
      );
      return h('div', { class: 'ledger-row done', role: 'group', 'aria-label': `${label}, ${date}: ${spoken}` }, cells, actions);
    }
    return h('a', { class: 'ledger-row', href: dayHref(dateKey), 'aria-label': `${label}, ${date}: ${spoken}. Open in the archive.` }, cells);
  }

  private closeReview(): void {
    this.slip.hidden = true;
    this.map.setHintCircle(null);
    this.map.highlightReview(null);
    this.showResults(false);
  }

  // ---------------------------------------------------------- read more ---

  /** "Read more" for an answered question; nothing for one still to play. */
  private readMoreButton(i: number, next?: EntryOptions['next']): HTMLButtonElement | null {
    if (!this.readMore.unlocked(i)) return null;
    return h(
      'button',
      { class: 'ink-button subtle read-more', type: 'button', 'aria-haspopup': 'dialog', onclick: () => this.openEntry(i, next) },
      'Read more',
    );
  }

  private openEntry(i: number, next?: EntryOptions['next']): void {
    const articleUrl = this.readMore.articleUrl(i);
    if (!articleUrl) return;
    this.gazetteer.open({
      question: this.question(i),
      index: i,
      articleUrl,
      summary: this.readMore.summary(i),
      books: this.readMore.books(i),
      next,
    });
  }

  // ----------------------------------------------------------- keyboard ---

  private onKey(e: KeyboardEvent): void {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
    // The open entry and the notice handle their own keys (Escape closes them).
    if (this.gazetteer.isOpen || this.whatsNew?.isOpen || this.shareSheet?.isOpen) return;
    const target = e.target as HTMLElement | null;
    const tag = target?.tagName;
    const onControl = tag === 'BUTTON' || tag === 'A' || tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
    if (e.key === 'Enter' && !onControl && this.primary && !this.primary.disabled && this.primary.isConnected) {
      e.preventDefault();
      this.primary.click();
    } else if ((e.key === 'n' || e.key === 'N') && this.phase === 'reveal' && !onControl) {
      this.primary?.click();
    } else if (e.key === 'Escape' && this.phase === 'review') {
      this.closeReview();
    } else if (e.key === 'Escape' && (this.phase === 'ledger' || this.phase === 'honours' || this.phase === 'almanac' || this.phase === 'join')) {
      this.closeLedger?.();
    } else if (e.key === 'Escape' && this.phase === 'almanac-map') {
      this.backToAlmanac();
    }
  }
}
