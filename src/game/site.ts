/**
 * Production or preview: where the game is running decides whether it may
 * write to the shared database.
 *
 * Only the production site (GitHub Pages, PRODUCTION_HOST) records
 * anything: results, usernames, leagues. Everywhere else (Netlify deploy
 * previews, `npm run dev` on localhost, `npm run preview`, any other host)
 * is a preview: it may still read (stats, leaderboards, a player's own
 * results), but never writes, and says so with a small banner. This is
 * decided from the hostname at runtime, so the same build behaves correctly
 * wherever it is served.
 *
 * Writes are stopped in one place, the Supabase caller (statsApi.ts
 * `createCaller`), which in a preview only lets through the functions listed
 * in READ_ONLY_PATHS. Anything not on that list is treated as a write and
 * never sent, so a new feature is safe in previews by default: add a
 * function here only if it truly changes nothing.
 */

/** The production site's host. Change this if the game moves (a custom domain, say). */
export const PRODUCTION_HOST = 'tomwoodall98-hue.github.io';

/** What the preview banner says. */
export const PREVIEW_BANNER = 'Preview: scores are not saved to leaderboards';

/** True only on the production site. Hostnames are compared without case or a trailing dot. */
export function isProductionHost(hostname: string): boolean {
  return hostname.trim().toLowerCase().replace(/\.$/, '') === PRODUCTION_HOST;
}

/**
 * REST paths a preview may call: read-only functions, which change nothing
 * in the database. Everything else (inserting a result, claiming a name,
 * creating, joining, leaving or managing a league, and any function added
 * later) is a write and is refused in a preview.
 */
export const READ_ONLY_PATHS: ReadonlySet<string> = new Set([
  'rpc/daily_stats',
  'rpc/my_profile',
  'rpc/leaderboard',
  'rpc/my_results',
  'rpc/my_leagues',
  'rpc/league_by_code',
  'rpc/league_members_list',
  'rpc/league_leaderboard',
  'rpc/my_league_standings',
]);

/** Whether a preview may make this call. */
export const allowedInPreview = (path: string) => READ_ONLY_PATHS.has(path);
