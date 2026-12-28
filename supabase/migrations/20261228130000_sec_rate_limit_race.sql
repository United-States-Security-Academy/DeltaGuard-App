-- Security review M4, follow-up: requests sent at the same moment can't go over
-- a limit.
--
-- rate_limit_hit() read the counter, compared it, then added one. Requests that
-- overlapped all read the same number and all passed. Now one statement does
-- both: the counter's row is locked while it is compared and raised, so each
-- request sees the one before it. The numbers stay in rate_limit_rule().

create or replace function public.rate_limit_hit(
  p_user uuid, p_action text, p_max integer, p_window_seconds integer
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_max integer;
  v_window integer;
  v_start timestamptz;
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

  insert into public.rate_limit_counters as c (user_id, action, window_start, hits)
  select p_user, p_action, v_start, 1 where v_max > 0
  on conflict (user_id, action, window_start) do update set hits = c.hits + 1
   where c.hits < v_max;
  if not found then
    raise exception 'Too many requests. Wait a few minutes and try again'
      using errcode = 'DG429', hint = p_action;
  end if;
end;
$$;
