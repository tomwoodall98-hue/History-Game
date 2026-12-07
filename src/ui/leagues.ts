/**
 * Private leagues on the page: the "Showing" selector above the Roll of
 * Honour, the chosen league's card (its code and invite link, members, and
 * the owner's tools), the forms to found or join one, and the invitation a
 * join link opens. The rules and replies live in game/leagues.ts.
 */
import type { LeagueService } from '../game/leagueApi';
import { GONE, NOT_FOUND } from '../game/leagueApi';
import type { StatsService } from '../game/statsApi';
import {
  JOIN_CODE_LENGTH,
  LEAGUE_NAME_MAX,
  LEAGUE_NAME_MIN,
  MAX_LEAGUE_MEMBERS,
  MAX_LEAGUES_PER_PLAYER,
  isJoinCode,
  joinLink,
  leagueNameProblem,
  leagueProblemMessage,
  memberCount,
  normaliseJoinCode,
  normaliseLeagueName,
  type LeagueAction,
  type LeagueMember,
  type LeaguePreview,
  type LeagueSummary,
  type MyLeagues,
} from '../game/leagues';
import { claimForm, UNREACHABLE } from './claimForm';
import { h, copyText } from './dom';

/** Children for replaceChildren, skipping the ones left out (null). */
const nodes = (...xs: (Node | null | false)[]): Node[] => xs.filter((x): x is Node => x != null && x !== false);

/** The address of today's puzzle, to put a join code on. */
const page = () => location.href;

/** A button that copies a league's invite link, with a status line beside it. */
function inviteButton(league: LeagueSummary, primary = false): HTMLElement {
  const status = h('span', { class: 'share-status', role: 'status' });
  const link = joinLink(league.code, page());
  const button = h(
    'button',
    {
      type: 'button',
      class: `ink-button ${primary ? 'primary' : 'subtle'} league-invite-button`,
      onclick: async () => {
        const ok = await copyText(link);
        status.replaceChildren(ok ? 'Invite link copied' : 'Could not copy. Please copy it by hand: ');
        if (!ok) status.append(h('span', { class: 'league-link', translate: 'no' }, link));
        window.setTimeout(() => status.replaceChildren(), ok ? 4000 : 20000);
      },
    },
    'Copy invite link',
  );
  return h('p', { class: 'honours-field center' }, button, status);
}

/**
 * A league-name field that checks the rules as the player types. `submit`
 * asks the server; the form shows what it says if it says no.
 */
function leagueNameForm(o: {
  id: string;
  label: string;
  current?: string;
  action: string;
  busy: string;
  submit: (name: string) => Promise<LeagueAction>;
  onDone: (result: Extract<LeagueAction, { ok: true }>) => void;
  onCancel?: () => void;
}): HTMLFormElement {
  const hintId = `${o.id}-hint`;
  const hintText = `${LEAGUE_NAME_MIN}–${LEAGUE_NAME_MAX} letters, numbers, spaces and simple punctuation.`;
  const input = h('input', {
    type: 'text',
    id: o.id,
    class: 'ink-input',
    autocomplete: 'off',
    spellcheck: 'false',
    maxlength: String(LEAGUE_NAME_MAX + 10),
    'aria-describedby': hintId,
    value: o.current ?? '',
  });
  const hint = h('p', { class: 'honours-hint', id: hintId, 'aria-live': 'polite' }, hintText);
  const button = h('button', { type: 'submit', class: 'ink-button primary' }, o.action);
  let tried = false;
  const check = (): boolean => {
    const name = normaliseLeagueName(input.value);
    const problem = leagueNameProblem(name);
    const show = problem && (tried || (problem !== 'length' && name.length > 0) || name.length > LEAGUE_NAME_MAX);
    hint.textContent = show ? leagueProblemMessage(problem) : hintText;
    hint.classList.toggle('bad', !!show);
    input.setAttribute('aria-invalid', String(!!show));
    return !problem;
  };
  input.addEventListener('input', check);
  const form = h(
    'form',
    {
      class: 'honours-form',
      onsubmit: async (e: Event) => {
        e.preventDefault();
        tried = true;
        if (!check()) return input.focus();
        const name = normaliseLeagueName(input.value);
        if (o.current != null && name === o.current) return o.onCancel?.();
        button.disabled = true;
        hint.textContent = o.busy;
        hint.classList.remove('bad');
        const result = await o.submit(name);
        button.disabled = false;
        if (!result.ok) {
          hint.textContent = leagueProblemMessage(result.reason);
          hint.classList.add('bad');
          input.focus();
          return;
        }
        o.onDone(result);
      },
    },
    h('label', { for: o.id, class: 'honours-label' }, o.label),
    h('div', { class: 'honours-field' }, input, button),
    hint,
  );
  if (o.onCancel) form.append(h('button', { type: 'button', class: 'ink-button subtle small', onclick: () => o.onCancel!() }, 'Cancel'));
  return form;
}

/** "Are you sure?" in place: a line of text, a red button and Cancel. */
function confirmLine(text: string, yes: string, onYes: () => void, onNo: () => void): HTMLElement {
  return h(
    'div',
    { class: 'league-confirm', role: 'group', 'aria-label': text },
    h('p', { class: 'honours-warning' }, text),
    h(
      'p',
      { class: 'honours-field center' },
      h('button', { type: 'button', class: 'ink-button primary', onclick: onYes }, yes),
      h('button', { type: 'button', class: 'ink-button subtle', onclick: onNo }, 'Cancel'),
    ),
  );
}

type DeskState = { kind: 'loading' } | { kind: 'unavailable' } | { kind: 'ready'; mine: MyLeagues };

export interface LeagueDeskOptions {
  service: LeagueService;
  playerId: () => string | null;
  /** The board to show: a league's id, or null for everyone. */
  onScope: (leagueId: string | null) => void;
  /** The player's leagues changed (joined, left, founded, renamed…). */
  onChanged: () => void;
}

/**
 * The leagues part of the Roll of Honour. Three pieces, placed by the roll:
 * `selector` above the board, `card` below it (the chosen league), and
 * `section` below the player's name (found or join a league).
 */
export class LeagueDesk {
  readonly selector: HTMLElement;
  readonly card: HTMLElement;
  readonly section: HTMLElement;
  private readonly select: HTMLSelectElement;
  private state: DeskState = { kind: 'loading' };
  private chosen: string | null = null;
  /** undefined until the roll knows. */
  private username: string | null | undefined = undefined;
  private token = 0;
  private membersToken = 0;
  /** A league's members, once fetched for the card. */
  private members = new Map<string, LeagueMember[]>();
  /** A line for the card, after something happened to the league. */
  private cardMessage: string | null = null;

  constructor(private readonly o: LeagueDeskOptions) {
    this.select = h('select', { id: 'honours-scope', class: 'ink-input honours-scope-select' });
    this.select.addEventListener('change', () => this.choose(this.select.value || null));
    this.selector = h('div', { class: 'honours-scope', hidden: true }, h('label', { for: 'honours-scope', class: 'honours-label' }, 'Showing'), this.select);
    this.card = h('section', { class: 'league-card', hidden: true, 'aria-label': 'This league' });
    this.section = h('section', { class: 'leagues-desk', 'aria-labelledby': 'leagues-heading' });
  }

  /** The league whose boards are showing, or null for everyone. */
  get scope(): string | null {
    return this.chosen;
  }

  league(id: string | null): LeagueSummary | null {
    if (!id || this.state.kind !== 'ready') return null;
    return this.state.mine.leagues.find((l) => l.id === id) ?? null;
  }

  /**
   * Fetches the player's leagues; `league` (if one of theirs) is shown once
   * they are in. With `found`, the "Found a league" form opens (and takes
   * focus) as soon as the player has a name and room for another league.
   */
  async open(league: string | null = null, found = false): Promise<void> {
    if (league) this.chosen = league;
    if (found) this.wantFound = true;
    const id = this.o.playerId();
    const token = ++this.token;
    if (!id) {
      this.state = { kind: 'ready', mine: { leagues: [], max: MAX_LEAGUES_PER_PLAYER, maxMembers: MAX_LEAGUE_MEMBERS } };
      this.render();
      return;
    }
    if (this.state.kind !== 'ready') this.state = { kind: 'loading' };
    this.fetching = true;
    this.render();
    const mine = await this.o.service.mine(id);
    if (token !== this.token) return;
    this.fetching = false;
    if (mine) this.state = { kind: 'ready', mine };
    else if (this.state.kind !== 'ready') this.state = { kind: 'unavailable' };
    // A league the player is no longer in can't stay chosen.
    if (this.state.kind === 'ready' && this.chosen && !this.league(this.chosen)) this.choose(null);
    this.render();
  }

  setUsername(name: string | null): void {
    if (this.username === name) return;
    const had = this.username;
    this.username = name;
    // A first name, or a different one: the leagues may have changed with it (a restored code).
    if (had !== undefined) void this.open();
    else this.render();
  }

  /** A board said the player isn't in this league any more. */
  gone(id: string): void {
    this.forget(id);
    this.cardMessage = null;
    this.choose(null);
    this.sectionNote(leagueProblemMessage('not-member'));
  }

  /** A fresher copy of a league (from a board): its name, code or member count may have changed. */
  refresh(league: LeagueSummary): void {
    if (this.state.kind !== 'ready') return;
    const list = this.state.mine.leagues;
    const i = list.findIndex((l) => l.id === league.id);
    if (i < 0) return;
    const was = list[i];
    if (was.name === league.name && was.code === league.code && was.members === league.members && was.owner === league.owner) return;
    list[i] = league;
    if (was.members !== league.members) this.members.delete(league.id);
    this.render();
  }

  private choose(id: string | null, focus = false): void {
    if (id && !this.league(id)) id = null;
    const changed = id !== this.chosen;
    this.chosen = id;
    if (changed) this.cardMessage = null;
    this.renderSelector();
    this.renderCard();
    if (changed) this.o.onScope(id);
    if (focus) this.select.focus();
  }

  private forget(id: string): void {
    if (this.state.kind !== 'ready') return;
    this.state.mine.leagues = this.state.mine.leagues.filter((l) => l.id !== id);
    this.members.delete(id);
  }

  /** After an action that adds or changes a league. */
  private store(league: LeagueSummary): void {
    if (this.state.kind !== 'ready') return;
    const list = this.state.mine.leagues.filter((l) => l.id !== league.id);
    list.push(league);
    list.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
    this.state.mine.leagues = list;
    this.members.delete(league.id);
  }

  private render(): void {
    this.renderSelector();
    this.renderCard();
    this.renderSection();
  }

  // ----------------------------------------------------------- selector ---

  private renderSelector(): void {
    const leagues = this.state.kind === 'ready' ? this.state.mine.leagues : [];
    this.selector.hidden = leagues.length === 0;
    const options = [h('option', { value: '' }, 'Everyone'), ...leagues.map((l) => h('option', { value: l.id }, l.name))];
    this.select.replaceChildren(...options);
    this.select.value = this.chosen ?? '';
  }

  // --------------------------------------------------------------- card ---

  private renderCard(): void {
    const league = this.league(this.chosen);
    this.card.hidden = !league;
    if (!league) {
      this.card.replaceChildren();
      return;
    }
    const max = this.state.kind === 'ready' ? this.state.mine.maxMembers : MAX_LEAGUE_MEMBERS;
    this.card.setAttribute('aria-label', league.name);
    this.card.replaceChildren(
      ...nodes(
        h('h3', { class: 'league-name' }, league.name),
        h(
          'p',
          { class: 'league-meta' },
          league.owner ? 'Founded by you' : `Founded by ${league.ownerName}`,
          h('span', { class: 'sep', 'aria-hidden': 'true' }, ' · '),
          `${league.members} of ${max} members`,
        ),
        this.cardMessage ? h('p', { class: 'honours-note league-message', role: 'status' }, this.cardMessage) : null,
        h(
          'div',
          { class: 'league-invite' },
          h('p', { class: 'honours-label' }, 'Join code'),
          h('p', { class: 'league-code', translate: 'no' }, league.code),
          inviteButton(league, league.members === 1),
          h('p', { class: 'honours-blurb' }, 'Anyone with the code or link can join, so share it only with people you’d like in.'),
        ),
        this.membersPanel(league),
        league.owner ? this.ownerPanel(league) : this.leavePanel(league),
      ),
    );
  }

  private membersPanel(league: LeagueSummary): HTMLElement {
    const list = h('div', { class: 'league-members-slot' });
    const details = h('details', { class: 'honours-details' }, h('summary', null, `Members (${league.members})`), list);
    const fill = () => {
      const members = this.members.get(league.id);
      if (!members) {
        list.replaceChildren(h('p', { class: 'honours-note' }, 'Calling the roll…'));
        void this.loadMembers(league, list);
        return;
      }
      list.replaceChildren(this.memberList(league, members));
    };
    details.addEventListener('toggle', () => {
      if (details.open) fill();
    });
    return details;
  }

  private async loadMembers(league: LeagueSummary, slot: HTMLElement): Promise<void> {
    const id = this.o.playerId();
    if (!id) return;
    const token = ++this.membersToken;
    const got = await this.o.service.members(id, league.id);
    if (token !== this.membersToken || !slot.isConnected) return;
    if (got === GONE) return this.gone(league.id);
    if (!got) {
      slot.replaceChildren(h('p', { class: 'honours-note' }, UNREACHABLE));
      return;
    }
    this.members.set(league.id, got.members);
    this.refresh(got.league);
    slot.replaceChildren(this.memberList(this.league(league.id) ?? league, got.members));
  }

  private memberList(league: LeagueSummary, members: LeagueMember[]): HTMLElement {
    return h(
      'ul',
      { class: 'league-members' },
      members.map((m) => {
        const tag = m.owner ? h('span', { class: 'league-tag' }, 'founder') : m.you ? h('span', { class: 'league-tag' }, 'you') : null;
        const li = h('li', { class: m.you ? 'league-member you' : 'league-member' }, h('span', { class: 'league-member-name' }, m.username, tag ? ' ' : null, tag));
        if (league.owner && !m.owner) {
          const remove = h(
            'button',
            {
              type: 'button',
              class: 'ink-button subtle small',
              'aria-label': `Remove ${m.username}`,
              onclick: () => {
                li.replaceChildren(
                  confirmLine(
                    `Remove ${m.username} from ${league.name}? They can rejoin only with the code.`,
                    'Remove',
                    () => void this.removeMember(league, m.username),
                    () => {
                      const slot = li.closest('.league-members-slot');
                      slot?.replaceChildren(this.memberList(league, members));
                      slot?.querySelector<HTMLElement>(`[aria-label="Remove ${m.username}"]`)?.focus();
                    },
                  ),
                );
                li.querySelector<HTMLElement>('button')?.focus();
              },
            },
            'Remove',
          );
          li.append(remove);
        }
        return li;
      }),
    );
  }

  private ownerPanel(league: LeagueSummary): HTMLElement {
    const slot = h('div', { class: 'league-tools' });
    const menu = () =>
      slot.replaceChildren(
        h(
          'p',
          { class: 'honours-field center' },
          h('button', { type: 'button', class: 'ink-button subtle', onclick: rename }, 'Rename'),
          h('button', { type: 'button', class: 'ink-button subtle', onclick: newCode }, 'New join code'),
          h('button', { type: 'button', class: 'ink-button subtle league-danger', onclick: remove }, 'Delete league'),
        ),
      );
    const back = () => {
      menu();
      slot.querySelector<HTMLElement>('button')?.focus();
    };
    const rename = () => {
      slot.replaceChildren(
        leagueNameForm({
          id: 'league-rename',
          label: 'New name',
          current: league.name,
          action: 'Save',
          busy: 'Renaming the league…',
          submit: (name) => this.withId((id) => this.o.service.rename(id, league.id, name)),
          onDone: (r) => this.after(league, r, 'The league is renamed.'),
          onCancel: back,
        }),
      );
      slot.querySelector('input')?.focus();
    };
    const newCode = () => {
      slot.replaceChildren(
        confirmLine(
          'Make a new join code? The old code and link stop working at once. Nobody already in the league is affected.',
          'New code',
          async () => this.after(league, await this.withId((id) => this.o.service.newCode(id, league.id)), 'A new join code is ready. The old one no longer works.'),
          back,
        ),
      );
      slot.querySelector<HTMLElement>('button')?.focus();
    };
    const remove = () => {
      slot.replaceChildren(
        confirmLine(
          `Delete ${league.name} for all ${memberCount(league.members)}? Everyone’s scores stay on the main roll. This can’t be undone.`,
          'Delete league',
          async () => this.ended(league, await this.withId((id) => this.o.service.delete(id, league.id)), `${league.name} is deleted.`),
          back,
        ),
      );
      slot.querySelector<HTMLElement>('button')?.focus();
    };
    menu();
    return h('details', { class: 'honours-details' }, h('summary', null, 'Manage the league'), slot);
  }

  private leavePanel(league: LeagueSummary): HTMLElement {
    const slot = h('div', { class: 'league-tools' });
    const ask = () => {
      slot.replaceChildren(
        h('p', { class: 'honours-field center' }, h('button', { type: 'button', class: 'ink-button subtle league-danger', onclick: confirm }, 'Leave league')),
      );
    };
    const confirm = () => {
      slot.replaceChildren(
        confirmLine(
          `Leave ${league.name}? You can rejoin later with its code, if there’s room.`,
          'Leave',
          async () => this.ended(league, await this.withId((id) => this.o.service.leave(id, league.id)), `You’ve left ${league.name}.`),
          () => {
            ask();
            slot.querySelector<HTMLElement>('button')?.focus();
          },
        ),
      );
      slot.querySelector<HTMLElement>('button')?.focus();
    };
    ask();
    return slot;
  }

  private async withId(fn: (id: string) => Promise<LeagueAction>): Promise<LeagueAction> {
    const id = this.o.playerId();
    return id ? fn(id) : { ok: false, reason: 'unavailable' };
  }

  private async removeMember(league: LeagueSummary, username: string): Promise<void> {
    const r = await this.withId((id) => this.o.service.remove(id, league.id, username));
    this.after(league, r, `${username} is removed from the league.`);
    // Keep the list open, so the owner sees who is left.
    if (r.ok) this.card.querySelector('.league-members-slot')?.closest('details')?.setAttribute('open', '');
  }

  /** Moves focus to the card's message, so it is read out. */
  private focusMessage(): void {
    const msg = this.card.querySelector<HTMLElement>('.league-message');
    if (!msg) return;
    msg.tabIndex = -1;
    msg.focus();
  }

  /** After an owner's action that keeps the league: show the fresh copy, or what went wrong. */
  private after(league: LeagueSummary, r: LeagueAction, done: string): void {
    if (!r.ok && (r.reason === 'not-owner' || r.reason === 'not-member')) return this.gone(league.id);
    this.cardMessage = r.ok ? done : leagueProblemMessage(r.reason);
    if (r.ok && r.league) this.store(r.league);
    this.render();
    if (r.ok) this.o.onChanged();
    this.focusMessage();
  }

  /** After leaving or deleting: back to everyone. */
  private ended(league: LeagueSummary, r: LeagueAction, done: string): void {
    if (!r.ok && r.reason !== 'not-member' && r.reason !== 'not-owner') {
      this.cardMessage = leagueProblemMessage(r.reason);
      this.renderCard();
      return;
    }
    this.forget(league.id);
    this.choose(null);
    this.sectionNote(r.ok ? done : leagueProblemMessage('not-member'));
    this.o.onChanged();
    this.select.focus();
  }

  // ------------------------------------------------------------ section ---

  private note: string | null = null;
  /** "Start a league" from What's new: open the found form once it can be used. */
  private wantFound = false;
  /** The player's leagues are being fetched afresh, so the section will be drawn again. */
  private fetching = false;

  private sectionNote(text: string): void {
    this.note = text;
    this.renderSection();
  }

  private renderSection(): void {
    const heading = h('h3', { class: 'honours-heading', id: 'leagues-heading' }, 'Private Leagues');
    const blurb = h('p', { class: 'honours-blurb' }, 'Keep a roll among friends: found a league and share its link, or join one with a code.');
    const note = this.note ? h('p', { class: 'honours-note', role: 'status' }, this.note) : null;
    this.note = null;
    const s = this.state;
    if (this.username === null) {
      this.section.replaceChildren(heading, blurb, h('p', { class: 'honours-note' }, 'Sign the roll above to found or join a league.'));
      return;
    }
    if (this.username === undefined || s.kind === 'loading') {
      this.section.replaceChildren(heading, h('p', { class: 'honours-note' }, 'Consulting the register…'));
      return;
    }
    if (s.kind === 'unavailable') {
      this.section.replaceChildren(heading, h('p', { class: 'honours-note' }, UNREACHABLE));
      return;
    }
    const { leagues, max } = s.mine;
    const count =
      leagues.length === 0
        ? 'You aren’t in any leagues yet.'
        : `You’re in ${leagues.length} of the ${max} leagues anyone may belong to. Choose one under “Showing” to see its boards.`;
    const full = leagues.length >= max;
    const found = h('details', { class: 'honours-details league-found' }, h('summary', null, 'Found a league'), this.foundForm());
    if (this.wantFound && !full) found.open = true;
    // Focus waits for the last drawing, so the field it lands in stays on the page.
    if (this.wantFound && !this.fetching) {
      this.wantFound = false;
      if (!full) requestAnimationFrame(() => found.querySelector<HTMLInputElement>('#league-found')?.focus());
    }
    this.section.replaceChildren(
      ...nodes(
        heading,
        leagues.length === 0 ? blurb : null,
        note,
        h('p', { class: 'honours-blurb leagues-count' }, count),
        full
          ? h('p', { class: 'honours-note' }, `Leave a league to found or join another.`)
          : h(
              'div',
              { class: 'leagues-forms' },
              found,
              h('details', { class: 'honours-details' }, h('summary', null, 'Join with a code'), this.joinForm()),
            ),
      ),
    );
  }

  private foundForm(): HTMLFormElement {
    return leagueNameForm({
      id: 'league-found',
      label: 'League name',
      action: 'Found',
      busy: 'Founding the league…',
      submit: (name) => this.withId((id) => this.o.service.create(id, name)),
      onDone: (r) => this.arrived(r, (l) => `${l.name} is founded. Copy the invite link and send it to your friends.`),
    });
  }

  private joinForm(): HTMLFormElement {
    const input = h('input', {
      type: 'text',
      id: 'league-join-code',
      class: 'ink-input code league-code-input',
      autocomplete: 'off',
      autocapitalize: 'characters',
      spellcheck: 'false',
      maxlength: '12',
      placeholder: 'ABC123',
      'aria-describedby': 'league-join-hint',
    });
    const hint = h('p', { class: 'honours-hint', id: 'league-join-hint', 'aria-live': 'polite' }, `The ${JOIN_CODE_LENGTH}-character code from an invite.`);
    const button = h('button', { type: 'submit', class: 'ink-button primary' }, 'Join');
    return h(
      'form',
      {
        class: 'honours-form',
        onsubmit: async (e: Event) => {
          e.preventDefault();
          const code = normaliseJoinCode(input.value);
          if (!isJoinCode(code)) {
            hint.textContent = 'That code doesn’t look right. Codes are six letters and numbers.';
            hint.classList.add('bad');
            return input.focus();
          }
          button.disabled = true;
          hint.classList.remove('bad');
          hint.textContent = 'Looking for the league…';
          const r = await this.withId((id) => this.o.service.join(id, code));
          button.disabled = false;
          if (!r.ok) {
            hint.textContent = leagueProblemMessage(r.reason);
            hint.classList.add('bad');
            return input.focus();
          }
          this.arrived(r, (l) => (r.already ? `You’re already in ${l.name}.` : `Welcome to ${l.name}.`));
        },
      },
      h('label', { for: 'league-join-code', class: 'honours-label' }, 'Join code'),
      h('div', { class: 'honours-field' }, input, button),
      hint,
    );
  }

  /** Founded or joined: show the league. */
  private arrived(r: Extract<LeagueAction, { ok: true }>, message: (l: LeagueSummary) => string): void {
    const league = r.league;
    if (!league) return void this.open();
    this.store(league);
    this.choose(league.id);
    this.cardMessage = message(league);
    this.render();
    this.o.onChanged();
    // A new league's first job is the invite; otherwise, say where they are.
    if (league.members === 1) this.card.querySelector<HTMLElement>('.league-invite-button')?.focus();
    else this.focusMessage();
  }
}

// ---------------------------------------------------------- invitation ---

export interface InvitationOptions {
  code: string;
  leagues: LeagueService;
  stats: StatsService;
  playerId: () => string | null;
  /** The player claimed a username on the way. */
  onNamed: (username: string) => void;
  /** Joined (or found they were in already). */
  onJoined: (league: LeagueSummary) => void;
  /** "See the league": the Roll of Honour, on this league. */
  onView: (league: LeagueSummary) => void;
  /** "Not now", or carry on to the puzzle. */
  onClose: () => void;
}

/**
 * What a join link opens: the league's name and size, then Join. Joining
 * needs a username, so a player without one claims it first, right here,
 * and the join carries on as soon as they have it.
 */
export class JoinInvitation {
  readonly element: HTMLElement;
  private preview: LeaguePreview | null = null;
  private username: string | null = null;

  constructor(private readonly o: InvitationOptions) {
    this.element = h('div', { class: 'league-invitation', 'aria-live': 'polite' });
  }

  /** The control to focus once the panel is up. */
  get focusTarget(): HTMLElement | null {
    return this.element.querySelector<HTMLElement>('.ink-button.primary, input, .ink-button');
  }

  async open(): Promise<void> {
    const code = normaliseJoinCode(this.o.code);
    if (!isJoinCode(code)) return this.show(this.notFound());
    this.show(h('p', { class: 'honours-note' }, 'Consulting the register…'));
    const id = this.o.playerId();
    const [preview, profile] = await Promise.all([this.o.leagues.preview(code), id ? this.o.stats.profile(id) : Promise.resolve(null)]);
    if (preview === NOT_FOUND) return this.show(this.notFound());
    if (!preview || (id && !profile)) return this.show(...this.unreachable());
    if (!id) return this.show(h('p', { class: 'honours-note' }, 'This browser isn’t keeping data for this site, so it can’t join a league.'), this.closeButton('Carry on'));
    this.preview = preview;
    this.username = profile?.username ?? null;
    this.offer();
  }

  private show(...content: Node[]): void {
    this.element.replaceChildren(...content);
    requestAnimationFrame(() => this.focusTarget?.focus({ preventScroll: true }));
  }

  private closeButton(label = 'Not now', primary = false): HTMLButtonElement {
    return h('button', { type: 'button', class: `ink-button ${primary ? 'primary' : 'subtle'}`, onclick: () => this.o.onClose() }, label);
  }

  private notFound(): HTMLElement {
    return h(
      'div',
      null,
      h('p', { class: 'honours-entered' }, 'No league has this code.'),
      h('p', { class: 'honours-blurb' }, 'The link may be mistyped, or the league may have a new code. Ask whoever sent it for a fresh link.'),
      h('p', { class: 'honours-field center' }, this.closeButton('Carry on to the puzzle', true)),
    );
  }

  private unreachable(): Node[] {
    return [
      h('p', { class: 'honours-note' }, UNREACHABLE),
      h(
        'p',
        { class: 'honours-field center' },
        h('button', { type: 'button', class: 'ink-button primary', onclick: () => void this.open() }, 'Try again'),
        this.closeButton(),
      ),
    ];
  }

  private heading(): Node[] {
    const p = this.preview!;
    return [
      h('p', { class: 'honours-blurb' }, 'You’re invited to join'),
      h('h3', { class: 'league-name' }, p.name),
      h('p', { class: 'league-meta' }, `A private league of ${memberCount(p.members)}`),
    ];
  }

  private offer(message?: string): void {
    const p = this.preview!;
    if (p.full) {
      return this.show(...this.heading(), h('p', { class: 'honours-warning' }, leagueProblemMessage('full')), h('p', { class: 'honours-field center' }, this.closeButton('Carry on', true)));
    }
    if (this.username === null) {
      // A name first; the join carries on as soon as it is claimed.
      const form = claimForm({
        service: this.o.stats,
        playerId: this.o.playerId,
        current: null,
        id: 'join-name',
        onClaimed: (name) => {
          this.username = name;
          this.o.onNamed(name);
          void this.join();
        },
      });
      return this.show(
        ...this.heading(),
        h('h4', { class: 'honours-heading' }, 'First, sign the roll'),
        h('p', { class: 'honours-blurb' }, 'Leagues are for names on the Roll of Honour. Choose yours and you’ll join straight after. No email, no password.'),
        form,
        h('p', { class: 'honours-field center' }, this.closeButton()),
      );
    }
    const join = h('button', { type: 'button', class: 'ink-button primary', onclick: () => void this.join() }, 'Join the league');
    this.show(
      ...nodes(
        ...this.heading(),
        h('p', { class: 'honours-blurb' }, 'You’ll appear on its boards as ', h('strong', null, this.username), '. Only daily games count, as on the main roll.'),
        message ? h('p', { class: 'honours-hint bad', role: 'alert' }, message) : null,
        h('p', { class: 'honours-field center' }, join, this.closeButton()),
      ),
    );
  }

  private async join(): Promise<void> {
    const id = this.o.playerId();
    if (!id) return;
    this.show(...this.heading(), h('p', { class: 'honours-note' }, 'Entering your name…'));
    const r = await this.o.leagues.join(id, normaliseJoinCode(this.o.code));
    if (!r.ok) {
      if (r.reason === 'not-found') return this.show(this.notFound());
      if (r.reason === 'no-name') {
        this.username = null;
        return this.offer();
      }
      if (r.reason === 'full' || r.reason === 'limit') {
        return this.show(...this.heading(), h('p', { class: 'honours-warning' }, leagueProblemMessage(r.reason)), h('p', { class: 'honours-field center' }, this.closeButton('Carry on', true)));
      }
      return this.offer(leagueProblemMessage(r.reason));
    }
    const league = r.league;
    if (!league) return this.o.onClose();
    this.o.onJoined(league);
    this.show(
      h('h3', { class: 'league-name' }, league.name),
      h('p', { class: 'honours-entered' }, r.already ? 'You’re already in this league.' : 'You’ve joined the league.'),
      h('p', { class: 'league-meta' }, `Founded by ${league.owner ? 'you' : league.ownerName} · ${memberCount(league.members)}`),
      h(
        'p',
        { class: 'honours-field center' },
        h('button', { type: 'button', class: 'ink-button primary', onclick: () => this.o.onView(league) }, 'See the league'),
        this.closeButton('Carry on to the puzzle'),
      ),
    );
  }
}
