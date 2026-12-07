# Chronomap: notes for Claude

A daily history geography game: Vite + TypeScript, no framework. See README.md
for everything; the essentials:

- `npm run check` (type-check, tests, question validation) must pass before
  committing. Tests are `tests/*.test.ts` run with `tsx --test`; UI tests drive
  the real `App` in happy-dom at 390px wide.
- Game logic lives in `src/game/` (pure, tested), the page in `src/ui/`
  (built with the `h()` helper in `src/ui/dom.ts`), styles in
  `src/styles/main.css`. British English in all player-facing text, with
  typographic quotes and apostrophes.

## "What's new" announcements

The notice returning players see is data only: `src/data/whatsNew.json`
(`version`, `showUntil`, `heading`, `intro`, `items` with `title`,
`description`, `howTo`, optional `action` {`label`, `target`} and `showIf`).
To announce new features:

1. Edit that file: a **new `version` id** (otherwise players who dismissed the
   last one never see it), a new `showUntil` (last day it opens by itself,
   London time) and the items.
2. Write `howTo` from the real UI: use the exact button and heading labels
   players will see, and check them in `src/ui/`.
3. `action.target` is one of `start-league`, `almanac`, `claim-username`,
   `archive`; `showIf` is `no-username`. Anything new needs adding to
   `NOTICE_ACTIONS`/`NOTICE_CONDITIONS` in `src/game/whatsNew.ts` and to
   `App.canOpen`/`App.openFeature`.
4. Update the content assertions in `tests/whatsNew.test.ts` and run
   `npm run check`.

Other UI tests pass `{ notice: null }` to the App so the notice never covers
what they test.
