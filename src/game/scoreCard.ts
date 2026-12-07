/**
 * The shareable score card: what it says, and the message sent with it.
 * No DOM here (the drawing is in ui/scoreCard.ts), so it is easy to test.
 *
 * No spoilers. Friends who see a card may not have played the day yet, so
 * a card is built from the round scores and hints alone: never an event, a
 * date in history, a place, a note or a mark. `cardData` copies just those
 * two numbers from each round, and everything drawn comes from `cardText`,
 * which sees nothing else.
 */
import { formatDateLabel } from './daily';
import { ordinal } from './leaderboard';
import type { Standing } from './leagues';
import { routeQuery } from './route';
import { MAX_SCORE, emojiFor, formatNumber, gradeFor, type Grade } from './scoring';

/** The card's size in pixels: portrait 4:5, which WhatsApp and Instagram show whole. */
export const CARD_WIDTH = 1080;
export const CARD_HEIGHT = 1350;

/** A daily game played on the day, a past day from the archive, or a practice replay. */
export type CardKind = 'daily' | 'archive' | 'practice';

/** The player's best place in a league today. */
export interface CardLeague {
  name: string;
  rank: number;
  tied: boolean;
}

/** Everything a card shows, and nothing about the questions. */
export interface CardData {
  puzzle: number;
  /** The puzzle's day, YYYY-MM-DD (London). */
  dateKey: string;
  kind: CardKind;
  /** The puzzle is today's: the card invites friends to today's puzzle rather than the archive. */
  today: boolean;
  /** Round scores, Q1 … Q7. */
  scores: number[];
  /** Hints taken in each round (0–2). */
  hints: number[];
  /** "Top X%" (see stats.topPercent), or null. */
  topPercent: number | null;
  league: CardLeague | null;
  username: string | null;
}

/**
 * The card's data from a game. Only each round's score and hints are read,
 * whatever else the rounds carry.
 */
export function cardData(o: {
  puzzle: number;
  dateKey: string;
  kind: CardKind;
  today: boolean;
  rounds: readonly { score: number; hints?: number }[];
  topPercent?: number | null;
  standings?: readonly Standing[] | null;
  username?: string | null;
}): CardData {
  const practice = o.kind === 'practice';
  return {
    puzzle: o.puzzle,
    dateKey: o.dateKey,
    kind: o.kind,
    today: o.today,
    scores: o.rounds.map((r) => r.score),
    hints: o.rounds.map((r) => r.hints ?? 0),
    // A practice replay is never compared or ranked.
    topPercent: practice ? null : (o.topPercent ?? null),
    league: practice || !o.today ? null : bestLeague(o.standings ?? null),
    username: o.username ?? null,
  };
}

/**
 * The player's best place today among their leagues: the highest rank, then
 * the league with more players. Leagues where they are alone are left out.
 */
export function bestLeague(standings: readonly Standing[] | null): CardLeague | null {
  let best: Standing | null = null;
  for (const s of standings ?? []) {
    if (s.rank == null || s.players < 2) continue;
    if (!best || s.rank < best.rank! || (s.rank === best.rank && s.players > best.players)) best = s;
  }
  return best ? { name: best.name, rank: best.rank!, tied: best.tied } : null;
}

/** "2nd in Office League", "Joint 1st in The Fellows". */
export const leagueLine = (l: CardLeague) => `${l.tied ? 'Joint ' : ''}${ordinal(l.rank)} in ${l.name}`;

/** One round's row. */
export interface CardRow {
  /** I … VII. */
  numeral: string;
  /** The round's difficulty, 1–7 (round n is tier n). */
  tier: number;
  score: string;
  grade: Grade;
  hints: number;
}

/** Every piece of text (and mark) on a card. */
export interface CardText {
  title: string;
  /** "No. 42 · 7 December 2026", "Archive · No. 3 · 9 November 2026". */
  subtitle: string;
  /** The rubber stamp: "Archive" or "Practice"; null for a daily game. */
  stamp: string | null;
  total: string;
  outOf: string;
  /** "Charted by Ada", or null without a username. */
  signature: string | null;
  rows: CardRow[];
  /** "Top 20% today", "2nd in Office League", or "Practice: not scored". */
  honours: string[];
  invite: string;
}

const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];

/** "7 December 2026". */
const dayLabel = (dateKey: string) => formatDateLabel(dateKey).split(' ').slice(1).join(' ');

export const kindLabel = (kind: CardKind) => (kind === 'archive' ? 'Archive' : kind === 'practice' ? 'Practice' : null);

/** What the card says. */
export function cardText(d: CardData): CardText {
  const total = d.scores.reduce((a, b) => a + b, 0);
  const label = kindLabel(d.kind);
  const honours: string[] = [];
  if (d.kind === 'practice') honours.push('Practice: not scored');
  if (d.topPercent != null) honours.push(`Top ${d.topPercent}% ${d.today ? 'today' : 'that day'}`);
  if (d.league) honours.push(leagueLine(d.league));
  return {
    title: 'Chronomap',
    subtitle: `${label ? `${label} · ` : ''}No. ${d.puzzle} · ${dayLabel(d.dateKey)}`,
    stamp: label,
    total: formatNumber(total),
    outOf: `/ ${formatNumber(MAX_SCORE)}`,
    signature: d.username ? `Charted by ${d.username}` : null,
    rows: d.scores.map((score, i) => ({
      numeral: ROMAN[i] ?? String(i + 1),
      tier: i + 1,
      score: formatNumber(score),
      grade: gradeFor(score),
      hints: Math.max(0, Math.min(2, d.hints[i] ?? 0)),
    })),
    honours,
    invite: d.today && d.kind === 'daily' ? 'Can you beat me? Play today’s puzzle' : `Can you beat me? Play No. ${d.puzzle} in the archive`,
  };
}

/** The page friends are sent to: today's puzzle, or the card's day in the archive. */
export function challengeLink(d: CardData, page: string): string {
  const base = page.split('#')[0].split('?')[0];
  return d.today && d.kind === 'daily' ? base : `${base}${routeQuery(d.dateKey)}`;
}

/**
 * The message sent with the card (or alone, where images can't be shared):
 *
 *   Chronomap #42 — 5,830/7,000 💡×2 🟩🟩🟨🟩🟧🟨🟥 · Top 20%
 *   Can you beat me? https://…
 *
 * "· Archive" or "· Practice" follows the number for those games.
 */
export function shareMessage(d: CardData, page: string): string {
  const total = d.scores.reduce((a, b) => a + b, 0);
  const hints = d.hints.reduce((a, b) => a + b, 0);
  const label = kindLabel(d.kind);
  const line =
    `Chronomap #${d.puzzle}${label ? ` · ${label}` : ''} — ${formatNumber(total)}/${formatNumber(MAX_SCORE)}` +
    `${hints > 0 ? ` 💡×${hints}` : ''} ${d.scores.map(emojiFor).join('')}${d.topPercent != null ? ` · Top ${d.topPercent}%` : ''}`;
  return `${line}\nCan you beat me? ${challengeLink(d, page)}`;
}

/** The image's file name: chronomap-42.png, chronomap-3-archive.png. */
export const cardFileName = (d: CardData) => `chronomap-${d.puzzle}${d.kind === 'daily' ? '' : `-${d.kind}`}.png`;

/** What a screen reader hears for the card. */
export function cardDescription(d: CardData): string {
  const t = cardText(d);
  const hints = d.hints.reduce((a, b) => a + b, 0);
  return [
    `Score card: ${t.subtitle}`,
    `${t.total} out of ${formatNumber(MAX_SCORE)}`,
    hints ? `${hints} ${hints === 1 ? 'hint' : 'hints'} used` : null,
    ...t.honours,
    t.signature,
  ]
    .filter(Boolean)
    .join('. ');
}
