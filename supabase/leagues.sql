-- Chronomap: private friend leagues.
--
-- Run daily-stats.sql and profiles-leaderboards.sql first (once each), then
-- paste this whole file into the Supabase SQL Editor and run it. It is safe
-- to run again: it creates what is missing and replaces the functions, so
-- re-running it is also how to change the limits below.
--
-- What it sets up:
--   * leagues and league_members. A league has a name, a 6-character join
--     code and an owner (the player who founded it). Members are players
--     with a username; only their daily results count, as on the main roll.
--   * The join code is the only way in. Nothing lists leagues, and no
--     function returns a player id or another member's leagues.
--   * Every read and write goes through a SECURITY DEFINER function with an
--     empty search_path, authorised by the player id (the secret the browser
--     holds, shown to its player as a recovery code). The tables themselves
--     are unreadable and unwritable through the API.
--
-- A league is referred to by its id: a random UUID that names the league and
-- grants nothing (every call checks the caller is a member, or the owner).

-- ------------------------------------------------------------- settings ---
-- Change them here and re-run the file. The game shows the limits from
-- src/game/leagues.ts; tests/leaguesSql.test.ts checks the two agree.

-- Leagues a player may belong to, those they founded included.
create or replace function public.league_max_per_player()
returns integer language sql immutable set search_path = '' as $$ select 5 $$;

-- Members a league may have, its owner included.
create or replace function public.league_max_members()
returns integer language sql immutable set search_path = '' as $$ select 50 $$;

-- Daily games a member needs to appear on a league's Best average.
create or replace function public.league_min_average_games()
returns integer language sql immutable set search_path = '' as $$ select 5 $$;

revoke all on function public.league_max_per_player() from public, anon, authenticated;
revoke all on function public.league_max_members() from public, anon, authenticated;
revoke all on function public.league_min_average_games() from public, anon, authenticated;

-- --------------------------------------------------------------- tables ---

create table if not exists public.leagues (
  -- Names the league in calls from the game. Not a secret, and not the way in.
  id uuid primary key default gen_random_uuid(),
  name text not null,
  -- Six characters of Crockford base32 (no I, L, O or U). The only way in.
  join_code text not null,
  -- The founder: may rename, change the code, remove members and delete.
  -- Deleting the owner's username deletes their leagues too (see the admin
  -- notes at the end to hand a league to someone else first).
  owner_id uuid not null references public.profiles (player_id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- The format only: league_name_problem() checks the blocklist, so an admin
  -- can still set any name by hand.
  constraint leagues_name_length check (char_length(name) between 3 and 30),
  constraint leagues_join_code_format check (join_code ~ '^[0-9A-HJKMNP-TV-Z]{6}$')
);

comment on table public.leagues is
  'Chronomap private leagues. Never readable through the API; see the league_* functions.';

create unique index if not exists leagues_join_code on public.leagues (join_code);
create index if not exists leagues_owner on public.leagues (owner_id);

create table if not exists public.league_members (
  league_id uuid not null references public.leagues (id) on delete cascade,
  -- A member needs a username; deleting it takes them out of every league.
  player_id uuid not null references public.profiles (player_id) on delete cascade,
  joined_at timestamptz not null default now(),
  primary key (league_id, player_id)
);

comment on table public.league_members is
  'Chronomap league memberships. Never readable through the API.';

create index if not exists league_members_player on public.league_members (player_id);

alter table public.leagues enable row level security;
alter table public.league_members enable row level security;
-- No policies and no grants: only the functions below touch these tables.
revoke all on table public.leagues from anon, authenticated;
revoke all on table public.league_members from anon, authenticated;

-- ------------------------------------------------------------ the rules ---

-- The name as it is kept: runs of spaces become one, none at either end.
-- Mirrors normaliseLeagueName() in src/game/leagues.ts.
create or replace function public.league_name_normalise(p_name text)
returns text
language sql
immutable
set search_path = ''
as $$ select btrim(regexp_replace(coalesce(p_name, ''), '[ \t\r\n]+', ' ', 'g')) $$;

revoke all on function public.league_name_normalise(text) from public, anon, authenticated;

-- The problem with a (normalised) league name, or null if it will do:
-- 'length', 'characters', 'letter' or 'unsuitable'. The game checks the same
-- rules as the player types (src/game/leagues.ts), and a test runs both on
-- the same names and checks the word lists match username_problem()'s.
create or replace function public.league_name_problem(p_name text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  -- The same lists as username_problem() in profiles-leaderboards.sql.
  rude_anywhere text[] := array[
    'bastard', 'bellend', 'bitch', 'bollock', 'cunt', 'dildo', 'faggot', 'fuck', 'fuk', 'hitler', 'jizz',
    'kkk', 'nigga', 'nigger', 'paedophile', 'pedophile', 'penis', 'porn', 'retard', 'shit', 'slut', 'tosser',
    'tranny', 'twat', 'vagina', 'wank', 'whore'
  ];
  rude_words text[] := array[
    'anal', 'arse', 'ass', 'boob', 'boobs', 'bugger', 'chink', 'clit', 'cock', 'coon', 'crap', 'cum', 'dick',
    'dyke', 'fag', 'gook', 'heil', 'homo', 'kike', 'knob', 'minge', 'nazi', 'nonce', 'paedo', 'paki', 'pedo',
    'piss', 'prick', 'rape', 'sex', 'shag', 'spaz', 'spic', 'tit', 'tits', 'wog'
  ];
  innocent text[] := array['scunthorpe', 'penistone', 'shiitake'];

  lowered text;
  pass integer;
  parts text[];
  tokens text[] := '{}';
  run text;
  w text;
  t text;
begin
  if p_name is null or char_length(p_name) < 3 or char_length(p_name) > 30 then
    return 'length';
  end if;
  if p_name !~ '^[A-Za-z0-9 ''’&.,!?()-]+$' then
    return 'characters';
  end if;
  if p_name !~ '[A-Za-z]' then
    return 'letter';
  end if;

  -- Each word is checked on its own, so the end of one and the start of the
  -- next never make a rude word between them ("Swan Kings"). Runs of single
  -- letters are joined first, so spelling one out ("F U C K") doesn't help.
  -- Twice: once with letters alone, once with digits read as letters
  -- (0→o, 1→i, 3→e, 4→a, 5→s, 7→t, 8→b, 9→g).
  lowered := lower(p_name);
  for pass in 1..2 loop
    if pass = 1 then
      parts := regexp_split_to_array(lowered, '[^a-z]+');
    else
      parts := regexp_split_to_array(translate(lowered, '01345789', 'oieastbg'), '[^a-z0-9]+');
    end if;
    run := '';
    foreach w in array parts loop
      if char_length(w) = 1 then
        run := run || w;
      else
        if run <> '' then
          tokens := tokens || run;
          run := '';
        end if;
        if w <> '' then
          tokens := tokens || w;
        end if;
      end if;
    end loop;
    if run <> '' then
      tokens := tokens || run;
    end if;
  end loop;

  foreach t in array tokens loop
    if t = any (rude_words) then
      return 'unsuitable';
    end if;
    foreach w in array innocent loop
      t := replace(t, w, '');
    end loop;
    foreach w in array rude_anywhere loop
      if strpos(t, w) > 0 then
        return 'unsuitable';
      end if;
    end loop;
  end loop;
  return null;
end;
$$;

revoke all on function public.league_name_problem(text) from public, anon, authenticated;

-- A typed or pasted code as it is stored: upper case, without spaces or
-- dashes, with O read as 0 and I or L as 1. Mirrors normaliseJoinCode().
create or replace function public.league_code_normalise(p_code text)
returns text
language sql
immutable
set search_path = ''
as $$ select translate(upper(regexp_replace(coalesce(p_code, ''), '[\s–—-]+', '', 'g')), 'OIL', '011') $$;

revoke all on function public.league_code_normalise(text) from public, anon, authenticated;

-- A fresh join code nobody else has: six characters from strong random bytes.
create or replace function public.league_new_code()
returns text
language plpgsql
volatile
set search_path = ''
as $$
declare
  alphabet constant text := '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  bytes bytea;
  code text;
  i integer;
begin
  loop
    bytes := uuid_send(gen_random_uuid());
    code := '';
    -- The first six bytes of a version 4 UUID are all random; 32 letters
    -- divide 256 evenly, so each is equally likely.
    for i in 0..5 loop
      code := code || substr(alphabet, (get_byte(bytes, i) % 32) + 1, 1);
    end loop;
    exit when not exists (select 1 from public.leagues l where l.join_code = code);
  end loop;
  return code;
end;
$$;

revoke all on function public.league_new_code() from public, anon, authenticated;

-- ------------------------------------------------------------- helpers ---

-- A league as its members see it: id, name, code, whether you own it, the
-- owner's name and the member count. Never a player id.
create or replace function public.league_summary(p_league_id uuid, p_player_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', l.id,
    'name', l.name,
    'code', l.join_code,
    'owner', l.owner_id = p_player_id,
    'ownerName', (select p.username from public.profiles p where p.player_id = l.owner_id),
    'members', (select count(*) from public.league_members m where m.league_id = l.id)
  )
  from public.leagues l
  where l.id = p_league_id;
$$;

revoke all on function public.league_summary(uuid, uuid) from public, anon, authenticated;

-- ------------------------------------------------------- your leagues ---

-- Every league the player belongs to, by name:
--   {"leagues": [summary, …], "max": 5, "maxMembers": 50}
create or replace function public.my_leagues(p_player_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'leagues', coalesce((
      select jsonb_agg(public.league_summary(l.id, p_player_id) order by lower(l.name), l.created_at)
      from public.leagues l
      join public.league_members m on m.league_id = l.id
      where m.player_id = p_player_id
    ), '[]'::jsonb),
    'max', public.league_max_per_player(),
    'maxMembers', public.league_max_members()
  );
$$;

revoke all on function public.my_leagues(uuid) from public, anon, authenticated;
grant execute on function public.my_leagues(uuid) to anon, authenticated;

-- Founds a league, with its founder as owner and first member. Returns
-- {"ok": true, "league": summary} or {"ok": false, "reason": …}, where reason
-- is one of league_name_problem()'s, 'no-name' (no username yet) or 'limit'
-- (already in league_max_per_player() leagues).
create or replace function public.create_league(p_player_id uuid, p_name text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_name text := public.league_name_normalise(p_name);
  problem text;
  new_id uuid;
begin
  if p_player_id is null then
    raise exception 'A player id is required' using errcode = '22023';
  end if;
  -- Locks the player's profile, so two calls at once can't pass the limit.
  perform 1 from public.profiles p where p.player_id = p_player_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'no-name');
  end if;
  problem := public.league_name_problem(v_name);
  if problem is not null then
    return jsonb_build_object('ok', false, 'reason', problem);
  end if;
  if (select count(*) from public.league_members m where m.player_id = p_player_id) >= public.league_max_per_player() then
    return jsonb_build_object('ok', false, 'reason', 'limit');
  end if;

  insert into public.leagues (name, join_code, owner_id)
  values (v_name, public.league_new_code(), p_player_id)
  returning id into new_id;
  insert into public.league_members (league_id, player_id) values (new_id, p_player_id);
  return jsonb_build_object('ok', true, 'league', public.league_summary(new_id, p_player_id));
end;
$$;

revoke all on function public.create_league(uuid, text) from public, anon, authenticated;
grant execute on function public.create_league(uuid, text) to anon, authenticated;

-- What a join link leads to, before joining: {"name", "members", "full"},
-- or null for a code no league has. Only for someone who holds the code.
create or replace function public.league_by_code(p_code text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'name', l.name,
    'members', n.members,
    'full', n.members >= public.league_max_members()
  )
  from public.leagues l
  cross join lateral (select count(*) as members from public.league_members m where m.league_id = l.id) n
  where l.join_code = public.league_code_normalise(p_code);
$$;

revoke all on function public.league_by_code(text) from public, anon, authenticated;
grant execute on function public.league_by_code(text) to anon, authenticated;

-- Joins the league with this code. Returns {"ok": true, "league": summary,
-- "already": bool} or {"ok": false, "reason": …}: 'no-name', 'not-found',
-- 'full' (league_max_members()) or 'limit' (league_max_per_player()).
create or replace function public.join_league(p_player_id uuid, p_code text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_league uuid;
begin
  if p_player_id is null then
    raise exception 'A player id is required' using errcode = '22023';
  end if;
  perform 1 from public.profiles p where p.player_id = p_player_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'no-name');
  end if;
  -- Locks the league, so two joins at once can't pass the member limit.
  select l.id into v_league
  from public.leagues l
  where l.join_code = public.league_code_normalise(p_code)
  for update;
  if v_league is null then
    return jsonb_build_object('ok', false, 'reason', 'not-found');
  end if;
  if exists (select 1 from public.league_members m where m.league_id = v_league and m.player_id = p_player_id) then
    return jsonb_build_object('ok', true, 'already', true, 'league', public.league_summary(v_league, p_player_id));
  end if;
  if (select count(*) from public.league_members m where m.league_id = v_league) >= public.league_max_members() then
    return jsonb_build_object('ok', false, 'reason', 'full');
  end if;
  if (select count(*) from public.league_members m where m.player_id = p_player_id) >= public.league_max_per_player() then
    return jsonb_build_object('ok', false, 'reason', 'limit');
  end if;

  insert into public.league_members (league_id, player_id) values (v_league, p_player_id);
  return jsonb_build_object('ok', true, 'already', false, 'league', public.league_summary(v_league, p_player_id));
end;
$$;

revoke all on function public.join_league(uuid, text) from public, anon, authenticated;
grant execute on function public.join_league(uuid, text) to anon, authenticated;

-- Leaves a league. Returns {"ok": true} or {"ok": false, "reason": …}:
-- 'not-member', or 'owner' (an owner deletes the league instead).
create or replace function public.leave_league(p_player_id uuid, p_league_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.leagues l where l.id = p_league_id and l.owner_id = p_player_id) then
    return jsonb_build_object('ok', false, 'reason', 'owner');
  end if;
  delete from public.league_members m where m.league_id = p_league_id and m.player_id = p_player_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not-member');
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.leave_league(uuid, uuid) from public, anon, authenticated;
grant execute on function public.leave_league(uuid, uuid) to anon, authenticated;

-- The members of a league, for any member: {"league": summary,
-- "members": [{"username", "owner", "you"}, …]} by name; null for anyone else.
create or replace function public.league_members_list(p_player_id uuid, p_league_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'league', public.league_summary(l.id, p_player_id),
    'members', (
      select jsonb_agg(
        jsonb_build_object('username', p.username, 'owner', p.player_id = l.owner_id, 'you', p.player_id = p_player_id)
        order by lower(p.username)
      )
      from public.league_members m
      join public.profiles p on p.player_id = m.player_id
      where m.league_id = l.id
    )
  )
  from public.leagues l
  where l.id = p_league_id
    and exists (select 1 from public.league_members m where m.league_id = l.id and m.player_id = p_player_id);
$$;

revoke all on function public.league_members_list(uuid, uuid) from public, anon, authenticated;
grant execute on function public.league_members_list(uuid, uuid) to anon, authenticated;

-- ------------------------------------------------------ owner's powers ---
-- Each returns {"ok": false, "reason": "not-owner"} unless p_player_id owns
-- the league (which also covers a league that no longer exists).

-- Renames a league: {"ok": true, "league": summary}, or a name problem.
create or replace function public.rename_league(p_player_id uuid, p_league_id uuid, p_name text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_name text := public.league_name_normalise(p_name);
  problem text;
begin
  if not exists (select 1 from public.leagues l where l.id = p_league_id and l.owner_id = p_player_id) then
    return jsonb_build_object('ok', false, 'reason', 'not-owner');
  end if;
  problem := public.league_name_problem(v_name);
  if problem is not null then
    return jsonb_build_object('ok', false, 'reason', problem);
  end if;
  update public.leagues l set name = v_name, updated_at = now() where l.id = p_league_id;
  return jsonb_build_object('ok', true, 'league', public.league_summary(p_league_id, p_player_id));
end;
$$;

revoke all on function public.rename_league(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.rename_league(uuid, uuid, text) to anon, authenticated;

-- A new join code; the old one stops working at once. Members stay.
create or replace function public.regenerate_league_code(p_player_id uuid, p_league_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.leagues l where l.id = p_league_id and l.owner_id = p_player_id) then
    return jsonb_build_object('ok', false, 'reason', 'not-owner');
  end if;
  update public.leagues l set join_code = public.league_new_code(), updated_at = now() where l.id = p_league_id;
  return jsonb_build_object('ok', true, 'league', public.league_summary(p_league_id, p_player_id));
end;
$$;

revoke all on function public.regenerate_league_code(uuid, uuid) from public, anon, authenticated;
grant execute on function public.regenerate_league_code(uuid, uuid) to anon, authenticated;

-- Takes a member out by username (case ignored). The owner can't remove
-- themselves: 'not-member' for a name that isn't in the league, 'owner' for
-- the owner's own.
create or replace function public.remove_league_member(p_player_id uuid, p_league_id uuid, p_username text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_member uuid;
begin
  if not exists (select 1 from public.leagues l where l.id = p_league_id and l.owner_id = p_player_id) then
    return jsonb_build_object('ok', false, 'reason', 'not-owner');
  end if;
  select m.player_id into v_member
  from public.league_members m
  join public.profiles p on p.player_id = m.player_id
  where m.league_id = p_league_id and lower(p.username) = lower(btrim(p_username));
  if v_member is null then
    return jsonb_build_object('ok', false, 'reason', 'not-member');
  end if;
  if v_member = p_player_id then
    return jsonb_build_object('ok', false, 'reason', 'owner');
  end if;
  delete from public.league_members m where m.league_id = p_league_id and m.player_id = v_member;
  return jsonb_build_object('ok', true, 'league', public.league_summary(p_league_id, p_player_id));
end;
$$;

revoke all on function public.remove_league_member(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.remove_league_member(uuid, uuid, text) to anon, authenticated;

-- Deletes the league and every membership of it. Results are untouched.
create or replace function public.delete_league(p_player_id uuid, p_league_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  delete from public.leagues l where l.id = p_league_id and l.owner_id = p_player_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not-owner');
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.delete_league(uuid, uuid) from public, anon, authenticated;
grant execute on function public.delete_league(uuid, uuid) to anon, authenticated;

-- -------------------------------------------------------- leaderboards ---

-- One board for one league, for a member: the same four boards and the same
-- ranking rules as leaderboard() in profiles-leaderboards.sql, among the
-- league's members only, with league_min_average_games() for Best average.
-- A league is small (league_max_members()), so every ranked member is listed.
--   {"board", "date", "minGames", "league": summary,
--    "rows": [{"rank", "username", "value", "games", "date"}],
--    "you": the caller's own row (rank and value null if not on this board)}
-- Null for anyone who isn't a member (or a league that no longer exists).
create or replace function public.league_leaderboard(p_league_id uuid, p_board text, p_player_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  today date := (now() at time zone 'Europe/London')::date;
  min_games integer := public.league_min_average_games();
  result jsonb;
begin
  if p_board is null or p_board not in ('today', 'total', 'best', 'average') then
    raise exception 'Unknown leaderboard' using errcode = '22023';
  end if;
  if not exists (select 1 from public.league_members m where m.league_id = p_league_id and m.player_id = p_player_id) then
    return null;
  end if;

  with members as (
    select p.player_id, p.username
    from public.league_members m
    join public.profiles p on p.player_id = m.player_id
    where m.league_id = p_league_id
  ),
  entries as (
    select p.player_id, p.username, d.total::numeric as value, null::bigint as games,
           null::date as day, null::timestamptz as made_at
    from members p
    join public.daily_results d on d.player_id = p.player_id and d.puzzle_date = today
    where p_board = 'today'
    union all
    select p.player_id, p.username, sum(d.total)::numeric, count(*), null, null
    from members p
    join public.daily_results d on d.player_id = p.player_id
    where p_board = 'total'
    group by p.player_id, p.username
    union all
    select b.player_id, b.username, b.total::numeric, null, b.puzzle_date, b.created_at
    from (
      select distinct on (p.player_id) p.player_id, p.username, d.total, d.puzzle_date, d.created_at
      from members p
      join public.daily_results d on d.player_id = p.player_id
      where p_board = 'best'
      order by p.player_id, d.total desc, d.puzzle_date, d.created_at
    ) b
    union all
    select p.player_id, p.username, avg(d.total), count(*), null, null
    from members p
    join public.daily_results d on d.player_id = p.player_id
    where p_board = 'average'
    group by p.player_id, p.username
    having count(*) >= min_games
  ),
  ranked as (
    select e.*,
      row_number() over (order by e.value desc, e.day nulls last, e.made_at nulls last, lower(e.username)) as pos,
      rank() over (order by e.value desc) as shared_rank
    from entries e
  ),
  shaped as (
    select r.player_id, r.pos,
      jsonb_build_object(
        'rank', case when p_board = 'best' then r.pos else r.shared_rank end,
        'username', r.username,
        'value', round(r.value),
        'games', r.games,
        'date', r.day
      ) as entry
    from ranked r
  )
  select jsonb_build_object(
    'board', p_board,
    'date', today,
    'minGames', min_games,
    'league', public.league_summary(p_league_id, p_player_id),
    'rows', coalesce((select jsonb_agg(f.entry order by f.pos) from shaped f), '[]'::jsonb),
    'you', coalesce(
      (select f.entry || jsonb_build_object('games', (
                select count(*) from public.daily_results d where d.player_id = p_player_id))
       from shaped f where f.player_id = p_player_id),
      (select jsonb_build_object(
                'rank', null, 'username', p.username, 'value', null, 'date', null,
                'games', (select count(*) from public.daily_results d where d.player_id = p_player_id))
       from public.profiles p where p.player_id = p_player_id)
    )
  )
  into result;

  return result;
end;
$$;

revoke all on function public.league_leaderboard(uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.league_leaderboard(uuid, text, uuid) to anon, authenticated;

-- Where the player stands today in each of their leagues, for the end screen:
--   [{"id", "name", "rank" (null without a result today), "tied",
--     "players" (members with a result today), "members"}, …] by name.
-- Ranks as Today's board does: equal scores share a rank.
create or replace function public.my_league_standings(p_player_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with today as (select (now() at time zone 'Europe/London')::date as d),
  mine as (
    select l.id, l.name, l.created_at
    from public.leagues l
    join public.league_members m on m.league_id = l.id
    where m.player_id = p_player_id
  ),
  scores as (
    select mine.id as league_id, m.player_id, r.total
    from mine
    join public.league_members m on m.league_id = mine.id
    join public.daily_results r on r.player_id = m.player_id and r.puzzle_date = (select d from today)
  ),
  you as (
    select s.league_id, s.total from scores s where s.player_id = p_player_id
  )
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', mine.id,
      'name', mine.name,
      'rank', case when y.total is null then null
                   else 1 + (select count(*) from scores s where s.league_id = mine.id and s.total > y.total) end,
      'tied', coalesce((select count(*) > 1 from scores s where s.league_id = mine.id and s.total = y.total), false),
      'players', (select count(*) from scores s where s.league_id = mine.id),
      'members', (select count(*) from public.league_members m where m.league_id = mine.id)
    )
    order by lower(mine.name), mine.created_at
  ), '[]'::jsonb)
  from mine
  left join you y on y.league_id = mine.id;
$$;

revoke all on function public.my_league_standings(uuid) from public, anon, authenticated;
grant execute on function public.my_league_standings(uuid) to anon, authenticated;

-- ---------------------------------------------------- admin (run by hand) ---
--
-- Find a league by name or code (shows its id, owner and member count):
--   select l.id, l.name, l.join_code, p.username as owner,
--          (select count(*) from public.league_members m where m.league_id = l.id) as members
--   from public.leagues l join public.profiles p on p.player_id = l.owner_id
--   where lower(l.name) = lower('Office League') or l.join_code = upper('ABC123');
--
-- Rename a league (3–30 characters; check a name with
-- select public.league_name_problem('New Name'); null means fine):
--   update public.leagues set name = 'New Name', updated_at = now()
--   where join_code = upper('ABC123');
--
-- Delete a league (its memberships go with it; everyone's results stay):
--   delete from public.leagues where join_code = upper('ABC123');
--
-- Hand a league to another member (they must already be in it):
--   update public.leagues l set owner_id = p.player_id, updated_at = now()
--   from public.profiles p
--   where l.join_code = upper('ABC123') and lower(p.username) = lower('NewOwner')
--     and exists (select 1 from public.league_members m where m.league_id = l.id and m.player_id = p.player_id);
--
-- Take someone out of a league:
--   delete from public.league_members m using public.leagues l, public.profiles p
--   where m.league_id = l.id and m.player_id = p.player_id
--     and l.join_code = upper('ABC123') and lower(p.username) = lower('BadName');
--
-- Two leagues can share a name, so the snippets pick one by its join code.
