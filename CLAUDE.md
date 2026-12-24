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

- `"oneOff": true` on a question (`src/data/questions.json`) keeps it out of
  the pools, so `extendSchedule`/`refreshSchedule` never draw it. Place it by
  hand in its special day's row of `src/data/schedule.json`; a
  `schedule:extend -- --refresh` run more than a day before that day would
  redraw the row.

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
   `archive`, `play-today`; `showIf` is `no-username`. Anything new needs adding to
   `NOTICE_ACTIONS`/`NOTICE_CONDITIONS` in `src/game/whatsNew.ts` and to
   `App.canOpen`/`App.openFeature`.
4. Update the content assertions in `tests/whatsNew.test.ts` and run
   `npm run check`.

Other UI tests pass `{ notice: null }` to the App so the notice never covers
what they test.

## Preview safety (applies to every feature)

Only the production site (GitHub Pages: `PRODUCTION_HOST` in
`src/game/site.ts`, decided from `location.hostname` at runtime) may write to
Supabase. Everywhere else (Netlify deploy previews, localhost) is a preview:
it never submits results, claims usernames or creates/joins/manages leagues,
and shows the banner "Preview: scores are not saved to leaderboards".
Read-only calls (stats, leaderboards) are fine.

- The guard is the Supabase caller (`createCaller` in `src/game/statsApi.ts`,
  `readOnly`): in a preview it sends only paths in `READ_ONLY_PATHS`
  (`site.ts`) and refuses everything else without a request. A new Supabase
  call is therefore blocked in previews by default; add it to
  `READ_ONLY_PATHS` only if its SQL function is `stable` (a test checks).
- Any new write must go through that caller, never a raw `fetch`, and the
  App should also skip it when `preview` is set (as `submitIfDue` does).
- Changes to the live database go in `supabase/migrations/` and must be
  backwards-compatible (run before merging); keep the setup scripts in step.
