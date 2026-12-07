-- Chronomap: a player's own daily results, for "Your Almanac".
--
-- Run daily-stats.sql first (once; it has the hints column this reads), then paste this whole file into the
-- Supabase SQL Editor and run it. It is safe to run again.
--
-- What it sets up:
--   * my_results(player_id): every daily result recorded for that player
--     id, oldest first, each with how the day went for everyone (players and
--     percentile), so the Almanac shows the same games on every device the
--     player has restored their recovery code on.
--
-- As with my_profile(), holding the player id is the proof that the results
-- are yours: the id is a random UUID kept in the player's own browser (and
-- shown to them as a recovery code), never returned by any function, and
-- the table itself stays unreadable through the API. The function returns
-- only that id's rows, and never a player id.

-- A player's results by date (also created by profiles-leaderboards.sql).
create index if not exists daily_results_player on public.daily_results (player_id, puzzle_date);

-- Returns a JSON array, oldest first:
--   [{"date": "2026-11-06", "total": 4210, "rounds": [900, …] (Q1 … Q7),
--     "hints": [0, 1, …] or null (results from before hints),
--     "players": 37, "percentile": 64.86}, …]
-- where percentile is the share of that day's players (0–100) who scored
-- less, as daily_stats() works it out. An unknown id gives [].
create or replace function public.my_results(p_player_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'date', m.puzzle_date,
        'total', m.total,
        'rounds', to_jsonb(m.rounds),
        'hints', to_jsonb(m.hints),
        'players', s.players,
        'percentile', round(100.0 * s.below / s.players, 2)
      )
      order by m.puzzle_date
    ),
    '[]'::jsonb
  )
  from public.daily_results m
  cross join lateral (
    select count(*) as players, count(*) filter (where o.total < m.total) as below
    from public.daily_results o
    where o.puzzle_date = m.puzzle_date
  ) s
  where m.player_id = p_player_id;
$$;

revoke all on function public.my_results(uuid) from public, anon, authenticated;
grant execute on function public.my_results(uuid) to anon, authenticated;
