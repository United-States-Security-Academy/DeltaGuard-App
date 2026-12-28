-- Security review H1, follow-up: password attempts for one account are judged
-- one at a time.
--
-- hook_password_verification_attempt() read the lock with "for update", which
-- locks nothing while the account has no password_failures row. Attempts sent at
-- the same moment all passed the check, and one that had passed it before the
-- fifth failure was saved then cleared the lock and set the count back to 1.
-- An advisory lock per account, taken before the check and held until the
-- attempt is saved, makes them wait for each other. Other accounts don't wait.
-- Also: the event is now read inside the block that catches errors, so an
-- unexpected one can't stop Auth either.

create or replace function public.hook_password_verification_attempt(event jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid;
  v_valid boolean;
  v_go constant jsonb := '{"decision": "continue"}';
  v_max integer;
  v_window interval;
  v_locked_until timestamptz;
begin
  v_user := (event ->> 'user_id')::uuid;
  v_valid := coalesce((event ->> 'valid')::boolean, false);

  select r.max_hits, make_interval(secs => r.window_seconds) into v_max, v_window
    from public.rate_limit_rule('login_failed') r;

  -- Before anything is read. The statements below then see what the attempt
  -- before this one saved.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('password_failures:' || v_user::text, 0));

  select f.locked_until into v_locked_until
    from public.password_failures f where f.user_id = v_user;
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
