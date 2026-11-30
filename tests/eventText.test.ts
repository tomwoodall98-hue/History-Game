/**
 * The event-text heuristics npm run validate uses to flag text a player
 * can't decode: a quotation in place of the event, or no proper noun.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EVENT_TEXT_CHECKS, hasProperNoun, startsWithQuote } from '../scripts/lib/event-text.ts';

test('startsWithQuote catches straight, curly and angled opening quotes', () => {
  for (const text of [
    '“Gentlemen of the French Guard, fire first!”',
    '"Nuts!": the siege of Bastogne',
    '‘Bloody Sunday’ on the march from Selma',
    "'Remember the Raisin!'",
    '«Ils ne passeront pas»',
    '  “The shot heard round the world”',
  ]) {
    assert.equal(startsWithQuote(text), true, text);
  }
});

test('startsWithQuote allows a quotation later in the text', () => {
  assert.equal(startsWithQuote('Martin Luther King Jr. says “I have a dream”'), false);
  assert.equal(startsWithQuote('The Battle of Fontenoy (War of the Austrian Succession)'), false);
});

test('hasProperNoun looks for a capitalised word after the first', () => {
  assert.equal(hasProperNoun('The Battle of Hastings'), true);
  assert.equal(hasProperNoun('Arminius destroys three Roman legions'), true);
  assert.equal(hasProperNoun('Alexander Nevsky’s ‘Battle on the Ice’'), true, 'a word after a quote mark');
  assert.equal(hasProperNoun('The Battle of Edson’s Ridge (Guadalcanal campaign)'), true, 'a word in brackets');
  assert.equal(hasProperNoun('Ögedei Khan builds Karakorum'), true);
});

test('hasProperNoun flags generic text, and a name that is only the first word', () => {
  assert.equal(hasProperNoun('A battle fought in a snowstorm'), false);
  assert.equal(hasProperNoun('The shortest war in history'), false);
  assert.equal(hasProperNoun('Disneyland opens'), false, 'the first word is never counted');
  assert.equal(hasProperNoun('Fatima al-Fihri founds al-Qarawiyyin'), false, 'lower-case particles');
  assert.equal(hasProperNoun(''), false);
});

test('the named checks agree with the functions', () => {
  assert.equal(EVENT_TEXT_CHECKS.startsWithQuote.fails('“The Battle of Giants”'), true);
  assert.equal(EVENT_TEXT_CHECKS.noProperNoun.fails('Marines hold a ridge above the airfield'), true);
  assert.equal(EVENT_TEXT_CHECKS.noProperNoun.fails('The Battle of Edson’s Ridge (Guadalcanal campaign)'), false);
});
