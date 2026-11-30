/**
 * Heuristics for event text a player can't decode. Every event must let a
 * well-read history enthusiast name the specific event from the text alone:
 * a description that names the key people and what happened ("Pizarro
 * captures the Inca emperor Atahualpa"), or else the event's recognised name
 * ("The Battle of Edson’s Ridge (Guadalcanal campaign)"), followed by a vivid
 * detail where there is one ("The Battle of Fontenoy: “Gentlemen of the French
 * Guard, fire first!”"). Never a quotation, a line that fits many events or a
 * riddle on its own.
 *
 * These checks only catch the likely cases. npm run validate fails on each
 * one unless data/event-text-allowlist.json lists the question with a reason.
 */

/** Opening quotation marks, straight and curly, single and double, and guillemets. */
const QUOTE_RE = /^["'“”‘’«»„‚]/;
/** Words, keeping apostrophes, hyphens and dots inside them ("Ögedei", "Ichi-no-Tani", "St."). */
const WORD_RE = /[\p{L}\p{N}][\p{L}\p{M}\p{N}'’.\-–]*/gu;

/** Starts with a quotation mark: usually a quotation or slogan standing in for the event. */
export function startsWithQuote(event: string): boolean {
  return QUOTE_RE.test(event.trim());
}

/**
 * Has a capitalised word after the first, i.e. likely a proper noun. Text
 * without one ("A battle fought in a snowstorm") may fit many events.
 */
export function hasProperNoun(event: string): boolean {
  return (event.match(WORD_RE) ?? []).slice(1).some((word) => /^\p{Lu}/u.test(word));
}

/** The checks, by the names data/event-text-allowlist.json uses for them. */
export const EVENT_TEXT_CHECKS = {
  startsWithQuote: {
    fails: startsWithQuote,
    message: 'event starts with a quotation mark; give the event’s name instead of a quotation',
  },
  noProperNoun: {
    fails: (event: string) => !hasProperNoun(event),
    message: 'event has no capitalised word after the first, so it may fit many events; name the people or the event',
  },
} as const;

export type EventTextCheck = keyof typeof EVENT_TEXT_CHECKS;

/** data/event-text-allowlist.json: for each check, question id → a one-line reason it is fine. */
export type EventTextAllowlist = Partial<Record<EventTextCheck, Record<string, string>>>;
