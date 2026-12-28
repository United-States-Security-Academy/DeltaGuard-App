-- Security review M1: what the API may do with a shift's status.
--
-- The console only creates scheduled shifts, edits or cancels shifts that
-- haven't started, and never sets another status. The database allowed any
-- staff member to set any status on their sites' shifts by calling the API
-- directly: hide a missed shift, or move a shift out of in_progress, which
-- cancels the officer's welfare check (pausing those is admin only).
-- Clock-ins, acknowledgements and the missed-shift job run as the owner
-- (security definer / cron), so they are not affected.

create function public.shifts_guard_status()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user not in ('anon', 'authenticated') then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.status <> 'scheduled' then
      raise exception 'A new shift must be scheduled' using errcode = '42501';
    end if;
    return new;
  end if;

  if old.status not in ('scheduled', 'acknowledged')
     and (new.status is distinct from old.status
          or new.officer_id is distinct from old.officer_id
          or new.site_id is distinct from old.site_id
          or new.starts_at is distinct from old.starts_at
          or new.ends_at is distinct from old.ends_at)
  then
    raise exception 'This shift has started or is closed and can''t be changed' using errcode = '42501';
  end if;
  if new.status is distinct from old.status and new.status not in ('scheduled', 'cancelled') then
    raise exception 'A shift''s status can''t be set to %', new.status using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke execute on function public.shifts_guard_status() from public, anon, authenticated;

create trigger shifts_guard_status
  before insert or update on public.shifts
  for each row execute function public.shifts_guard_status();
