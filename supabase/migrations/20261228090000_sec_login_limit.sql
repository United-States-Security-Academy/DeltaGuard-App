-- Security review H1: a limit on wrong passwords PER ACCOUNT, and one place
-- for every rate limit.
--
--   * rate_limit_rule(action) is the ONLY place the numbers live. rate_limit_hit
--     reads them there; the numbers older functions still pass are used only for
--     an action that isn't listed.
--   * hook_password_verification_attempt: Supabase Auth's "Password Verification
--     Attempt" hook. Auth calls it for EVERY password sign-in (console, portal,
--     any app version, or someone calling the Auth API directly), so it can't be
--     bypassed. It must be turned on in the dashboard (Authentication > Hooks)
--     and needs the Supabase Team or Enterprise plan. Until then this function
--     does nothing.

/** Every rate limit: action, how many, per how many seconds. */
create function public.rate_limit_rule(p_action text)
returns table (max_hits integer, window_seconds integer)
language sql
immutable
set search_path = ''
as $$
  select r.max_hits, r.window_seconds
    from (values
      -- Sign-in and password emails (per account)
      ('login_failed',      5,   900),  -- wrong passwords, then locked for the same time
      ('password_reset',    5,  3600),  -- reset emails sent to one account
      -- Uploads (per user, all buckets together)
      ('upload',           20,  3600),
      ('upload_admin',    500,  3600),  -- a form or lesson is one image per page
      -- Server work
      ('photo_analysis',   20, 86400),  -- AI, per day (UTC)
      ('form_pdf',         30,  3600),
      ('invite',           30,  3600),
      ('export',           60,  3600),
      ('audit_event',     120,  3600),
      -- Officers
      ('sos_raise',         6,  3600),
      ('welfare_respond',  30,   300),
      ('quiz_start',       20,  3600),
      ('quiz_submit',      10,  3600),
      ('message_send',     30,    60),
      ('clock_refused',    10,  3600)   -- attempts from an unregistered phone
    ) as r (action, max_hits, window_seconds)
   where r.action = p_action
$$;
revoke execute on function public.rate_limit_rule(text) from public, anon, authenticated;

-- Same as phase 18, with the numbers taken from rate_limit_rule().
create or replace function public.rate_limit_hit(
  p_user uuid, p_action text, p_max integer, p_window_seconds integer
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_max integer := p_max;
  v_window integer := p_window_seconds;
  v_start timestamptz;
  v_hits integer;
begin
  if p_user is null then
    return;
  end if;
  select r.max_hits, r.window_seconds into v_max, v_window from public.rate_limit_rule(p_action) r;
  if not found then
    v_max := p_max;
    v_window := p_window_seconds;
  end if;
  if v_max is null or v_window is null then
    raise exception 'No rate limit is set for %', p_action using errcode = '22023';
  end if;

  v_start := to_timestamp(floor(extract(epoch from now()) / v_window) * v_window);
  delete from public.rate_limit_counters
   where user_id = p_user and action = p_action and window_start < v_start;
  select hits into v_hits from public.rate_limit_counters
   where user_id = p_user and action = p_action and window_start = v_start;
  if coalesce(v_hits, 0) >= v_max then
    raise exception 'Too many requests. Wait a few minutes and try again'
      using errcode = 'DG429', hint = p_action;
  end if;
  insert into public.rate_limit_counters (user_id, action, window_start, hits)
  values (p_user, p_action, v_start, 1)
  on conflict (user_id, action, window_start) do update set hits = public.rate_limit_counters.hits + 1;
end;
$$;

-- ---------------------------------------------------------------------------
-- Wrong passwords
-- ---------------------------------------------------------------------------

create table public.password_failures (
  user_id uuid primary key references auth.users (id) on delete cascade,
  failed_count integer not null,
  first_failed_at timestamptz not null,
  locked_until timestamptz
);
comment on table public.password_failures is
  'Wrong passwords per account. Written only by hook_password_verification_attempt().';
alter table public.password_failures enable row level security;
revoke all on public.password_failures from anon, authenticated;
create policy "password_failures: no API access" on public.password_failures
  for all to authenticated using (false) with check (false);
grant all on public.password_failures to service_role;

/**
 * Auth hook: {user_id, valid} -> {decision: continue} or an error (HTTP 429).
 * After 5 wrong passwords in 15 minutes the account can't sign in with a
 * password for 15 minutes, even with the right one (otherwise the answer would
 * tell a guesser which password is right). Sessions already open keep working:
 * an error is returned, not decision "reject", which would sign the officer
 * out everywhere. Any unexpected failure lets Auth decide as usual, so a bug
 * here can never lock everyone out.
 */
create function public.hook_password_verification_attempt(event jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (event ->> 'user_id')::uuid;
  v_valid boolean := coalesce((event ->> 'valid')::boolean, false);
  v_go constant jsonb := '{"decision": "continue"}';
  v_max integer;
  v_window interval;
  v_locked_until timestamptz;
begin
  select r.max_hits, make_interval(secs => r.window_seconds) into v_max, v_window
    from public.rate_limit_rule('login_failed') r;

  select f.locked_until into v_locked_until
    from public.password_failures f where f.user_id = v_user for update;
  if v_locked_until > now() then
    return jsonb_build_object('error', jsonb_build_object(
      'http_code', 429,
      'message', 'Too many sign-in attempts. Wait 15 minutes and try again.'));
  end if;

  if v_valid then
    delete from public.password_failures where user_id = v_user;
    return v_go;
  end if;

  insert into public.password_failures as f (user_id, failed_count, first_failed_at)
  values (v_user, 1, now())
  on conflict (user_id) do update set
    failed_count = case when f.first_failed_at <= now() - v_window or f.locked_until is not null
                        then 1 else f.failed_count + 1 end,
    first_failed_at = case when f.first_failed_at <= now() - v_window or f.locked_until is not null
                           then now() else f.first_failed_at end,
    locked_until = null;
  update public.password_failures set locked_until = now() + v_window
   where user_id = v_user and failed_count >= v_max;
  return v_go;
exception when others then
  raise warning 'hook_password_verification_attempt: %', sqlerrm;
  return v_go;
end;
$$;
revoke execute on function public.hook_password_verification_attempt(jsonb) from public, anon, authenticated;
grant execute on function public.hook_password_verification_attempt(jsonb) to supabase_auth_admin;
