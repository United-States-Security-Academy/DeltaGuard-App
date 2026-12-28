-- Security review M4: limits that were missing or too loose.
-- The numbers are in rate_limit_rule() (20261228090000_sec_login_limit.sql).

-- Uploads: per user over ALL buckets. Raises DG429 instead of answering false:
-- Storage then reports a server error, which every version of the phone app
-- retries later. "Not allowed" made a queued incident report fail for good.
create or replace function public.storage_upload_allowed(p_bucket text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_max integer;
  v_window interval;
begin
  select r.max_hits, make_interval(secs => r.window_seconds) into v_max, v_window
    from public.rate_limit_rule(
      case when public.auth_role() is not distinct from 'admin' then 'upload_admin' else 'upload' end
    ) r;
  if (select count(*) from storage.objects o
       where o.owner_id = auth.uid()::text and o.created_at > now() - v_window) >= v_max then
    raise exception 'Too many uploads. Wait a while and try again'
      using errcode = 'DG429', hint = 'upload';
  end if;
  return true;
end;
$$;

comment on function public.photo_analysis_rate_limit is
  'AI photo analysis limit per officer (rate_limit_rule; DG429 when used up). Service role only.';

/** For Edge Functions (service role): counts one use of `p_action` for a user. */
create function public.enforce_user_rate_limit(p_user uuid, p_action text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_user is null or p_action not in ('form_pdf', 'password_reset') then
    raise exception 'Unknown action' using errcode = '22023';
  end if;
  perform public.rate_limit_hit(p_user, p_action, null, null);
end;
$$;
revoke execute on function public.enforce_user_rate_limit(uuid, text) from public, anon, authenticated;
grant execute on function public.enforce_user_rate_limit(uuid, text) to service_role;

/** Chat messages (the sender is always the caller: RLS). */
create function public.messages_rate_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.rate_limit_hit(auth.uid(), 'message_send', null, null);
  return new;
end;
$$;
revoke execute on function public.messages_rate_limit() from public, anon, authenticated;
create trigger messages_rate_limit
  before insert on public.messages
  for each row execute function public.messages_rate_limit();

/** Clock attempts from an unregistered phone are kept as evidence, but not without end. */
create function public.attendance_refused_rate_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.rate_limit_hit(new.officer_id, 'clock_refused', null, null);
  return new;
end;
$$;
revoke execute on function public.attendance_refused_rate_limit() from public, anon, authenticated;
create trigger attendance_refused_rate_limit
  before insert on public.attendance_events
  for each row when (not new.accepted)
  execute function public.attendance_refused_rate_limit();
