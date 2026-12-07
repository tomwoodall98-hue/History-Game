-- Chronomap migration, December 2026: hints per round.
--
-- Paste this whole file into the Supabase SQL Editor and run it once. It is
-- safe to run again, and safe to run BEFORE the game code that sends hints
-- is deployed:
--
--   * daily_results gets a nullable `hints` column (smallint[]: the hints
--     taken in each of the seven rounds, 0–2 each, at most 3 in all).
--     Existing rows, and results from the current live site (which doesn't
--     send hints), simply leave it null.
--   * A new check constraint covers the new column only, and allows null.
--     The existing checks (total range, seven rounds of 0–1000, rounds that
--     sum to the total) are untouched: round scores already have any hint
--     taken off, so a hinted result satisfies them exactly as before.
--   * anon may also insert the new column. Its existing insert grant on
--     player_id, puzzle_date, total and rounds is unchanged.
--   * my_results() also returns each result's hints (null for older rows).
--     The current live site ignores the extra key.
--
-- daily-stats.sql and almanac.sql carry the same changes, so a fresh setup
-- (or re-running those files) ends up in the same place.

alter table public.daily_results add column if not exists hints smallint[];

comment on column public.daily_results.hints is
  'Hints taken in each round, Q1 … Q7 (0–2 each, at most 3 in all); null for results sent without them.';

alter table public.daily_results drop constraint if exists daily_results_hints_valid;
alter table public.daily_results add constraint daily_results_hints_valid check (
  hints is null or (
    array_ndims(hints) = 1
    and array_lower(hints, 1) = 1
    and cardinality(hints) = 7
    and array_position(hints, null) is null
    and 0 <= all (hints)
    and 2 >= all (hints)
    and hints[1] + hints[2] + hints[3] + hints[4] + hints[5] + hints[6] + hints[7] <= 3
  )
);

grant insert (hints) on table public.daily_results to anon;

-- my_results(): as in almanac.sql, now with hints.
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
