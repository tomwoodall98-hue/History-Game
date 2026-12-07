/**
 * "What's new": a notice for returning players about recent features.
 *
 * The content lives in src/data/whatsNew.json alone: a version id, the last
 * day it shows by itself, a heading, an intro and a list of items. A new
 * announcement is a new version id (so it shows again to everyone who
 * dismissed the last one) and new items; nothing here needs to change
 * unless an item wants an action or a condition that doesn't exist yet.
 *
 * The rules:
 * - It opens by itself only for returning players (at least one past result
 *   kept on this device), never for first-time players.
 * - Only up to and including `showUntil` (a London date key).
 * - Only until it is closed, by any means, on this device: once closed, that
 *   version never opens by itself there again.
 * - The "What's new" link reopens it at any time, whatever the date.
 */

/** Where an item's button goes. Each is a screen the App can open. */
export const NOTICE_ACTIONS = ['start-league', 'almanac', 'claim-username', 'archive', 'play-today'] as const;
export type NoticeAction = (typeof NOTICE_ACTIONS)[number];

/** When an item shows. Items without one always show (if their action is available). */
export const NOTICE_CONDITIONS = ['no-username'] as const;
export type NoticeCondition = (typeof NOTICE_CONDITIONS)[number];

export interface NoticeItem {
  /** Unique within the notice. */
  id: string;
  title: string;
  description: string;
  /** One or two sentences on where to find it, with the real button labels. */
  howTo: string;
  /** An optional button that closes the notice and opens the feature. */
  action?: { label: string; target: NoticeAction };
  /** Show the item only when this holds. */
  showIf?: NoticeCondition;
}

export interface Notice {
  /** Changes with every announcement; dismissals are kept per version. */
  version: string;
  /** The last London day (YYYY-MM-DD) the notice opens by itself. */
  showUntil: string;
  heading: string;
  intro: string;
  items: NoticeItem[];
}

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;
const text = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;

/** Checks the data file; throws, naming the problem, if anything is off (the tests run it on the real file). */
export function parseNotice(raw: unknown): Notice {
  const r = raw as Partial<Notice> | null;
  if (!r || typeof r !== 'object') throw new Error('What’s new: not an object');
  if (!text(r.version)) throw new Error('What’s new: version is missing');
  if (typeof r.showUntil !== 'string' || !DATE_KEY.test(r.showUntil) || Number.isNaN(Date.parse(r.showUntil))) {
    throw new Error('What’s new: showUntil must be a date, YYYY-MM-DD');
  }
  if (!text(r.heading) || !text(r.intro)) throw new Error('What’s new: heading and intro are required');
  if (!Array.isArray(r.items) || r.items.length === 0) throw new Error('What’s new: items must be a non-empty list');
  const ids = new Set<string>();
  const items = r.items.map((item, i): NoticeItem => {
    const it = item as Partial<NoticeItem>;
    const where = `What’s new item ${i + 1}`;
    if (!it || !text(it.id) || !text(it.title) || !text(it.description) || !text(it.howTo)) {
      throw new Error(`${where}: id, title, description and howTo are required`);
    }
    if (ids.has(it.id)) throw new Error(`${where}: duplicate id ${it.id}`);
    ids.add(it.id);
    if (it.action !== undefined && (!text(it.action?.label) || !NOTICE_ACTIONS.includes(it.action.target))) {
      throw new Error(`${where}: action needs a label and a target, one of ${NOTICE_ACTIONS.join(', ')}`);
    }
    if (it.showIf !== undefined && !NOTICE_CONDITIONS.includes(it.showIf)) {
      throw new Error(`${where}: showIf must be one of ${NOTICE_CONDITIONS.join(', ')}`);
    }
    return {
      id: it.id,
      title: it.title,
      description: it.description,
      howTo: it.howTo,
      ...(it.action ? { action: { label: it.action.label, target: it.action.target } } : {}),
      ...(it.showIf ? { showIf: it.showIf } : {}),
    };
  });
  return { version: r.version, showUntil: r.showUntil, heading: r.heading, intro: r.intro, items };
}

/** Whether the notice opens by itself today. */
export function noticeDue(
  notice: Notice,
  o: {
    /** Today in Europe/London. */
    todayKey: string;
    /** The player has at least one past result on this device. */
    returning: boolean;
    /** This version was already closed on this device. */
    dismissed: boolean;
  },
): boolean {
  return o.returning && !o.dismissed && o.todayKey <= notice.showUntil;
}

/** What the items are shown against. */
export interface NoticeContext {
  /** The player's username: null for none, undefined while it isn't known yet. */
  username: string | null | undefined;
  /** Whether this build can open the action's screen (leagues need the server, and so on). */
  available: (target: NoticeAction) => boolean;
}

/**
 * The items to show. An item whose feature isn't available is left out, and
 * "no-username" items wait until the player is known to have no name.
 */
export function visibleItems(notice: Notice, ctx: NoticeContext): NoticeItem[] {
  return notice.items.filter((item) => {
    if (item.action && !ctx.available(item.action.target)) return false;
    if (item.showIf === 'no-username') return ctx.username === null;
    return true;
  });
}
