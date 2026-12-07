/**
 * The score card: no spoilers anywhere (in its data, its text, what is
 * drawn on the canvas and the message sent with it), for every scheduled
 * day; the share message with and without hints, a percentile and a league;
 * the best league place; and the share's fallbacks when images (or sharing
 * at all) aren't supported.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Question, RoundResult } from '../src/game/types.ts';
import { dailyPuzzle, type Schedule } from '../src/game/schedule.ts';
import {
  CARD_HEIGHT,
  CARD_WIDTH,
  bestLeague,
  cardData,
  cardDescription,
  cardFileName,
  cardText,
  challengeLink,
  shareMessage,
  type CardData,
  type CardKind,
} from '../src/game/scoreCard.ts';
import type { Standing } from '../src/game/leagues.ts';
import { drawCard } from '../src/ui/scoreCard.ts';
import { canShareFiles, outcomeMessage, shareResult, type ShareNavigator } from '../src/ui/share.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const bank = JSON.parse(readFileSync(resolve(ROOT, 'src/data/questions.json'), 'utf8')) as Question[];
const schedule = JSON.parse(readFileSync(resolve(ROOT, 'src/data/schedule.json'), 'utf8')) as Schedule;

// ---------------------------------------------------- a canvas stand-in ---

// Path2D isn't in Node: the drawing only builds paths from SVG strings.
(globalThis as { Path2D?: unknown }).Path2D ??= class {
  constructor(readonly d?: string) {}
};

/** A 2D context that does nothing but note every piece of text drawn. */
function recordingContext() {
  const texts: string[] = [];
  let size = 10;
  const noop = () => {};
  const gradient = { addColorStop: noop };
  const state: Record<string | symbol, unknown> = {};
  const ctx = new Proxy(state, {
    get(t, prop) {
      if (prop in t) return t[prop];
      if (prop === 'fillText' || prop === 'strokeText') return (s: string) => void texts.push(s);
      if (prop === 'measureText') return (s: string) => ({ width: s.length * size * 0.5 });
      if (typeof prop === 'string' && /^create\w*Gradient$/.test(prop)) return () => gradient;
      if (prop === 'createPattern') return () => null;
      return noop;
    },
    set(t, prop, v) {
      if (prop === 'font') size = Number(/([\d.]+)px/.exec(String(v))?.[1] ?? 10);
      t[prop] = v;
      return true;
    },
  });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, texts };
}

/** Everything drawn on a card, hair spaces taken out. */
function drawnText(d: CardData, site = 'example.github.io/History-Game'): string[] {
  const { ctx, texts } = recordingContext();
  drawCard(ctx, cardText(d), { seed: d.puzzle, site });
  return texts.map((t) => t.replace(/ /g, ''));
}

/** A finished game's rounds, in full: marks, distances, the country floor and hints. */
function fullRounds(questions: Question[], hints: number[] = [0, 1, 0, 2, 0, 0, 1]): RoundResult[] {
  return questions.map((q, i) => ({
    questionId: q.id,
    guess: [q.lng + 0.5, q.lat - 0.25],
    distanceKm: 61.2 + i,
    score: [1000, 870, 655, 420, 910, 130, 300][i],
    ...(i === 2 ? { countryFloor: 500 } : {}),
    ...(hints[i] ? { hints: hints[i] } : {}),
  }));
}

const standing = (name: string, rank: number | null, players: number, tied = false): Standing => ({
  id: '10000000-0000-4000-8000-000000000001',
  name,
  rank,
  tied,
  players,
  members: players,
});

// ------------------------------------------------------------ spoilers ---

test('no card gives a question away: not in its data, its text, what is drawn or the message, on any scheduled day', () => {
  const dayKeys = scheduledDayKeys();
  assert.ok(dayKeys.length >= 60, `${dayKeys.length} days checked`);
  let checked = 0;
  for (const day of dayKeys) {
    const puzzle = dailyPuzzle(bank, schedule, day);
    const rounds = fullRounds(puzzle.questions);
    for (const kind of ['daily', 'archive', 'practice'] as CardKind[]) {
      const data = cardData({
        puzzle: puzzle.number,
        dateKey: day,
        kind,
        today: kind === 'daily',
        rounds,
        topPercent: 20,
        standings: [standing('Office League', 2, 9)],
        username: 'Ada',
      });
      // Only these fields, and only numbers from the rounds.
      assert.deepEqual(Object.keys(data).sort(), ['dateKey', 'hints', 'kind', 'league', 'puzzle', 'scores', 'today', 'topPercent', 'username']);
      assert.deepEqual(data.scores, rounds.map((r) => r.score));
      assert.deepEqual(data.hints, rounds.map((r) => r.hints ?? 0));
      const everything = [
        JSON.stringify(data),
        JSON.stringify(cardText(data)),
        shareMessage(data, 'https://example.github.io/History-Game/'),
        cardDescription(data),
        cardFileName(data),
        ...drawnText(data),
      ].join('\n');
      for (const q of puzzle.questions) {
        for (const [what, value] of [
          ['event', q.event],
          ['date', q.dateDisplay],
          ['note', q.note],
          ['id', q.id],
          ['source', q.source],
          ['latitude', q.lat.toFixed(2)],
          ['longitude', q.lng.toFixed(2)],
        ] as const) {
          assert.ok(!everything.includes(value), `day ${day}: the ${what} of ${q.id} is on the ${kind} card`);
        }
      }
      for (const r of rounds) assert.ok(!everything.includes(r.distanceKm.toFixed(1)), 'no distances');
      checked++;
    }
  }
  assert.equal(checked, dayKeys.length * 3);
});

/** Every scheduled day, from launch. */
function scheduledDayKeys(): string[] {
  const start = Date.parse(`${schedule.start}T12:00:00Z`);
  return schedule.days.map((_, i) => new Date(start + i * 86_400_000).toISOString().slice(0, 10));
}

test('cardData copies each round’s score and hints, and nothing else', () => {
  const puzzle = dailyPuzzle(bank, schedule, '2026-12-01');
  const data = cardData({ puzzle: puzzle.number, dateKey: '2026-12-01', kind: 'daily', today: true, rounds: fullRounds(puzzle.questions) });
  assert.deepEqual(data, {
    puzzle: puzzle.number,
    dateKey: '2026-12-01',
    kind: 'daily',
    today: true,
    scores: [1000, 870, 655, 420, 910, 130, 300],
    hints: [0, 1, 0, 2, 0, 0, 1],
    topPercent: null,
    league: null,
    username: null,
  });
});

// ----------------------------------------------------- what it says ---

const scores = [1000, 900, 650, 820, 300, 520, 40];
const base = (o: Partial<Parameters<typeof cardData>[0]> = {}) =>
  cardData({ puzzle: 42, dateKey: '2026-12-17', kind: 'daily', today: true, rounds: scores.map((score) => ({ score })), ...o });

test('the card: cartouche, total, the seven rows, honours and the invitation', () => {
  const t = cardText(base({ rounds: scores.map((score, i) => ({ score, hints: i === 4 ? 2 : i === 6 ? 1 : 0 })), topPercent: 20, standings: [standing('Office League', 2, 9)], username: 'Ada' }));
  assert.equal(t.title, 'Chronomap');
  assert.equal(t.subtitle, 'No. 42 · 17 December 2026');
  assert.equal(t.stamp, null);
  assert.equal(t.total, '4,230');
  assert.equal(t.outOf, '/ 7,000');
  assert.equal(t.signature, 'Charted by Ada');
  assert.deepEqual(
    t.rows.map((r) => [r.numeral, r.tier, r.score, r.grade, r.hints]),
    [
      ['I', 1, '1,000', 'great', 0],
      ['II', 2, '900', 'great', 0],
      ['III', 3, '650', 'good', 0],
      ['IV', 4, '820', 'good', 0],
      ['V', 5, '300', 'fair', 2],
      ['VI', 6, '520', 'fair', 0],
      ['VII', 7, '40', 'poor', 1],
    ],
  );
  assert.deepEqual(t.honours, ['Top 20% today', '2nd in Office League']);
  assert.equal(t.invite, 'Can you beat me? Play today’s puzzle');
  assert.equal(CARD_WIDTH, 1080);
  assert.equal(CARD_HEIGHT, 1350);

  // All of it is drawn.
  const drawn = drawnText(base({ topPercent: 20, standings: [standing('Office League', 2, 9)], username: 'Ada' }), 'example.github.io/History-Game');
  for (const s of ['Chronomap', 'No. 42 · 17 December 2026', '4,230', '/ 7,000', 'Charted by Ada', 'I', 'VII', '1,000', '40', 'Top 20% today  ·  2nd in Office League', 'Can you beat me? Play today’s puzzle', 'example.github.io/History-Game']) {
    assert.ok(drawn.includes(s), `drawn: ${s}`);
  }
});

test('archive and practice cards are stamped and labelled as such', () => {
  const archive = cardText(base({ kind: 'archive', today: false, topPercent: 12 }));
  assert.equal(archive.stamp, 'Archive');
  assert.equal(archive.subtitle, 'Archive · No. 42 · 17 December 2026');
  assert.deepEqual(archive.honours, ['Top 12% that day']);
  assert.equal(archive.invite, 'Can you beat me? Play No. 42 in the archive');
  assert.ok(drawnText(base({ kind: 'archive', today: false })).includes('ARCHIVE'), 'the stamp is drawn');

  const practice = cardData({ ...base(), puzzle: 42, dateKey: '2026-12-17', kind: 'practice', today: false, rounds: scores.map((score) => ({ score })), topPercent: 12, standings: [standing('Office League', 1, 9)] });
  assert.equal(practice.topPercent, null, 'practice is never compared…');
  assert.equal(practice.league, null, '…or ranked');
  const pt = cardText(practice);
  assert.equal(pt.stamp, 'Practice');
  assert.equal(pt.subtitle, 'Practice · No. 42 · 17 December 2026');
  assert.deepEqual(pt.honours, ['Practice: not scored']);
  assert.ok(drawnText(practice).includes('PRACTICE'));

  // A daily game shared on a later day invites friends to that day, not today's.
  assert.equal(cardText(base({ today: false })).invite, 'Can you beat me? Play No. 42 in the archive');
  assert.equal(base({ today: false, standings: [standing('Office League', 1, 9)] }).league, null, 'league places are today’s only');
});

test('the best league place: highest rank, then the bigger league; a league of one doesn’t count', () => {
  assert.equal(bestLeague(null), null);
  assert.equal(bestLeague([]), null);
  assert.equal(bestLeague([standing('Solo', 1, 1), standing('No result', null, 5)]), null);
  assert.deepEqual(bestLeague([standing('Office League', 3, 9), standing('The Fellows', 2, 4), standing('Family', 2, 6)]), { name: 'Family', rank: 2, tied: false });
  const joint = cardText(base({ standings: [standing('The Fellows', 1, 4, true)] }));
  assert.deepEqual(joint.honours, ['Joint 1st in The Fellows']);
});

// -------------------------------------------------------- the message ---

const PAGE = 'https://example.github.io/History-Game/?day=2026-12-17&mode=review#top';

test('the share message: the emoji line, then the challenge and the link', () => {
  assert.equal(shareMessage(base(), PAGE), 'Chronomap #42 — 4,230/7,000 🟩🟩🟨🟨🟧🟧🟥\nCan you beat me? https://example.github.io/History-Game/');
});

test('the share message with and without hints, a percentile and a league', () => {
  const hinted = scores.map((score, i) => ({ score, hints: i === 2 ? 2 : i === 5 ? 1 : 0 }));
  assert.equal(shareMessage(base({ rounds: hinted }), PAGE), 'Chronomap #42 — 4,230/7,000 💡×3 🟩🟩🟨🟨🟧🟧🟥\nCan you beat me? https://example.github.io/History-Game/');
  assert.equal(
    shareMessage(base({ topPercent: 20 }), PAGE),
    'Chronomap #42 — 4,230/7,000 🟩🟩🟨🟨🟧🟧🟥 · Top 20%\nCan you beat me? https://example.github.io/History-Game/',
  );
  assert.equal(
    shareMessage(base({ rounds: hinted, topPercent: 5 }), PAGE),
    'Chronomap #42 — 4,230/7,000 💡×3 🟩🟩🟨🟨🟧🟧🟥 · Top 5%\nCan you beat me? https://example.github.io/History-Game/',
  );
  // A league place is on the card, not in the message (it means nothing to friends outside the league).
  const league = base({ standings: [standing('Office League', 2, 9)] });
  assert.deepEqual(league.league, { name: 'Office League', rank: 2, tied: false });
  assert.equal(shareMessage(league, PAGE), shareMessage(base(), PAGE));
});

test('archive and practice messages are labelled, and link to their day', () => {
  assert.equal(
    shareMessage(base({ kind: 'archive', today: false, topPercent: 10 }), PAGE),
    'Chronomap #42 · Archive — 4,230/7,000 🟩🟩🟨🟨🟧🟧🟥 · Top 10%\nCan you beat me? https://example.github.io/History-Game/?day=2026-12-17',
  );
  assert.equal(
    shareMessage(base({ kind: 'practice', today: false, topPercent: 10 }), PAGE),
    'Chronomap #42 · Practice — 4,230/7,000 🟩🟩🟨🟨🟧🟧🟥\nCan you beat me? https://example.github.io/History-Game/?day=2026-12-17',
  );
  assert.equal(challengeLink(base(), 'https://x.test/?join=ABC123'), 'https://x.test/', 'nothing else in the address is passed on');
  assert.equal(cardFileName(base()), 'chronomap-42.png');
  assert.equal(cardFileName(base({ kind: 'archive' })), 'chronomap-42-archive.png');
});

// -------------------------------------------------------- the share ---

const file = new File([new Uint8Array([137, 80, 78, 71])], 'chronomap-42.png', { type: 'image/png' });

function fakeNav(o: { files?: boolean; share?: boolean; fail?: (data: ShareData) => string | null } = {}) {
  const shared: ShareData[] = [];
  const nav: ShareNavigator = {};
  if (o.share !== false) {
    nav.share = async (data) => {
      const error = o.fail?.(data);
      if (error) throw Object.assign(new Error(error), { name: error });
      shared.push(data);
    };
  }
  if (o.files !== undefined) nav.canShare = (data) => (data?.files ? o.files! : true);
  return { nav, shared };
}

const copier = (ok = true) => {
  const copied: string[] = [];
  return { copied, copy: async (t: string) => (copied.push(t), ok) };
};

test('where images can be shared, the card and the message go together', async () => {
  const { nav, shared } = fakeNav({ files: true });
  const c = copier();
  assert.equal(canShareFiles(nav, file), true);
  assert.equal(await shareResult({ nav, text: 'MSG', file, copy: c.copy }), 'shared');
  assert.deepEqual(shared, [{ files: [file], text: 'MSG' }]);
  assert.deepEqual(c.copied, []);
  assert.equal(outcomeMessage('shared', true), 'Shared!');
});

test('the fallback: where images can’t be shared, the message goes alone, and the image can be saved', async () => {
  for (const nav of [fakeNav({ files: false }), fakeNav()]) {
    // canShare saying no, or no canShare at all.
    const c = copier();
    assert.equal(canShareFiles(nav.nav, file), false);
    assert.equal(await shareResult({ nav: nav.nav, text: 'MSG', file, copy: c.copy }), 'shared-text');
    assert.deepEqual(nav.shared, [{ text: 'MSG' }], 'no files sent');
    assert.deepEqual(c.copied, []);
  }
  assert.equal(outcomeMessage('shared-text', true), 'Shared! Save the image to send your card too.');

  // No Web Share API at all (desktop Firefox): the message is copied.
  const none = fakeNav({ share: false });
  const c = copier();
  assert.equal(await shareResult({ nav: none.nav, text: 'MSG', file, copy: c.copy }), 'copied');
  assert.deepEqual(c.copied, ['MSG']);
  assert.equal(outcomeMessage('copied', true), 'Copied! Save the image to send your card too.');
  assert.equal(outcomeMessage('copied', false), 'Copied!', 'nothing to save without a card');

  // No canvas either: no file, the message alone.
  const plain = fakeNav({ files: true });
  assert.equal(await shareResult({ nav: plain.nav, text: 'MSG', file: null, copy: copier().copy }), 'shared-text');
  assert.deepEqual(plain.shared, [{ text: 'MSG' }]);
});

test('a refused image share falls back to the message; a cancelled one stops there; nothing fails silently', async () => {
  // Refused (the tap's permission ran out): the message alone.
  const refused = fakeNav({ files: true, fail: (d) => (d.files ? 'NotAllowedError' : null) });
  assert.equal(await shareResult({ nav: refused.nav, text: 'MSG', file, copy: copier().copy }), 'shared-text');
  assert.deepEqual(refused.shared, [{ text: 'MSG' }]);

  // Refused twice: copied instead.
  const blocked = fakeNav({ files: true, fail: () => 'NotAllowedError' });
  const c = copier();
  assert.equal(await shareResult({ nav: blocked.nav, text: 'MSG', file, copy: c.copy }), 'copied');
  assert.deepEqual(c.copied, ['MSG']);

  // The player closed the share sheet: no fallback, no message.
  const cancelled = fakeNav({ files: true, fail: () => 'AbortError' });
  const none = copier();
  assert.equal(await shareResult({ nav: cancelled.nav, text: 'MSG', file, copy: none.copy }), 'cancelled');
  assert.deepEqual(none.copied, []);
  assert.equal(outcomeMessage('cancelled', true), '');

  // Nothing works: said so (and the UI shows the text to copy by hand).
  assert.equal(await shareResult({ nav: {}, text: 'MSG', file, copy: copier(false).copy }), 'failed');
  assert.match(outcomeMessage('failed', true), /^Couldn’t share or copy/);

  // A canShare that throws is a no.
  assert.equal(canShareFiles({ share: async () => {}, canShare: () => { throw new TypeError('bad'); } }, file), false);
});
