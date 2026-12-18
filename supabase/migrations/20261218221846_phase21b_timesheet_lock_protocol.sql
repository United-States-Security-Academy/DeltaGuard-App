-- Phase 21b: serialize pay-period locking with every timesheet write.
--
-- The race (reachable since phase 20e made the functions work at all):
--   T1 lock_pay_period: counts unapproved entries in the period -> 0.
--   T2 correct_timesheet_entry (or a late clock event via
--      timesheet_from_attendance): checks is_locked_date -> false (T1 hasn't
--      committed), resets an entry in the period to 'pending', commits.
--   T1 marks the period locked and commits.
-- Each side only saw the other's committed state, so the period is locked with
-- an unapproved entry in it, and the lock trigger now refuses to approve it.
--
-- Lock protocol (transaction-scoped advisory locks, one per WORK DATE, so it
-- also covers dates whose pay period is created later):
--   * Every timesheet_entries writer takes a SHARED lock on each work date it
--     touches, in ascending date order, BEFORE locking any entry row, then
--     checks is_locked_date in a later statement (fresh snapshot).
--   * lock_pay_period takes an EXCLUSIVE lock on every date of the period, in
--     ascending order, before counting unapproved entries and unmarked shifts.
-- So the lock waits for writers in flight to commit and then sees their
-- changes; writers that start after it wait for it and then see the period
-- locked (callers refuse, the attendance/missed triggers skip quietly, as
-- before). Writers never conflict with each other (shared). Ascending order,
-- date locks before row locks everywhere: no lock-order deadlocks.
--
-- timesheet_entries_guard_locked also takes the shared lock, so any other
-- writer (service role, future code) is serialized too; taking a lock the
-- transaction already holds is a no-op.

-- ---------------------------------------------------------------------------
-- Helper
-- ---------------------------------------------------------------------------

/**
 * Advisory lock on each work date (company-zone days), ascending, held until
 * the transaction ends. Shared for writers of timesheet_entries, exclusive for
 * lock_pay_period. Key: (class 72100821, days since 2000-01-01).
 */
create function public.lock_timesheet_dates(p_dates date[], p_exclusive boolean default false)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_date date;
begin
  for v_date in
    select distinct d from unnest(p_dates) as d where d is not null order by d
  loop
    if p_exclusive then
      perform pg_catalog.pg_advisory_xact_lock(72100821, v_date - date '2000-01-01');
    else
      perform pg_catalog.pg_advisory_xact_lock_shared(72100821, v_date - date '2000-01-01');
    end if;
  end loop;
end;
$$;

comment on function public.lock_timesheet_dates is
  'Lock protocol between timesheet writers (shared) and lock_pay_period (exclusive). See phase 21b.';

revoke execute on function public.lock_timesheet_dates from public, anon, authenticated;
grant execute on function public.lock_timesheet_dates to service_role;

-- ---------------------------------------------------------------------------
-- Guard trigger: every write takes the shared lock before checking.
-- ---------------------------------------------------------------------------

create or replace function public.timesheet_entries_guard_locked()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  perform public.lock_timesheet_dates(
    case tg_op
      when 'INSERT' then array[new.work_date]
      when 'DELETE' then array[old.work_date]
      else array[old.work_date, new.work_date]
    end
  );
  if public.is_locked_date(case when tg_op = 'INSERT' then new.work_date else old.work_date end)
     or (tg_op = 'UPDATE' and public.is_locked_date(new.work_date))
  then
    raise exception 'This pay period is locked' using errcode = 'P0001';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

-- ---------------------------------------------------------------------------
-- Attendance and missed shifts: lock first, so a period locked meanwhile is
-- skipped quietly instead of the guard aborting the clock event / cron batch.
-- ---------------------------------------------------------------------------

create or replace function public.timesheet_from_attendance()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_shift public.shifts;
  v_date date;
  -- When it happened: the phone's time for events sent late from the queue.
  v_at timestamptz := case
    when 'delayed' = any(new.flags) and new.device_time is not null then new.device_time
    else new.recorded_at
  end;
begin
  if not new.accepted then
    return null;
  end if;
  select * into v_shift from public.shifts where id = new.shift_id;
  v_date := public.shift_work_date(v_shift.starts_at);
  perform public.lock_timesheet_dates(array[v_date]);
  -- Locked: the attendance is kept, the payroll isn't touched.
  if public.is_locked_date(v_date) then
    return null;
  end if;

  insert into public.timesheet_entries (
    shift_id, officer_id, site_id, work_date, original_clock_in_at, original_clock_out_at, flags
  ) values (
    v_shift.id, v_shift.officer_id, v_shift.site_id, v_date,
    case when new.type = 'clock_in' then v_at end,
    case when new.type = 'clock_out' then v_at end,
    new.flags
  )
  on conflict (shift_id) do update
    set original_clock_in_at = coalesce(excluded.original_clock_in_at, timesheet_entries.original_clock_in_at),
        original_clock_out_at = coalesce(excluded.original_clock_out_at, timesheet_entries.original_clock_out_at),
        flags = array(
          select distinct f from unnest(timesheet_entries.flags || excluded.flags) as f order by f
        ),
        -- New attendance means the approved figures may be out of date.
        status = 'pending',
        approved_by = null,
        approved_at = null;
  return null;
end;
$$;

create or replace function public.timesheet_from_missed_shift()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_date date := public.shift_work_date(new.starts_at);
begin
  if new.status = 'missed' and old.status is distinct from 'missed' then
    perform public.lock_timesheet_dates(array[v_date]);
    if not public.is_locked_date(v_date) then
      insert into public.timesheet_entries (shift_id, officer_id, site_id, work_date)
      values (new.id, new.officer_id, new.site_id, v_date)
      on conflict (shift_id) do nothing;
    end if;
  end if;
  return null;
end;
$$;

-- The cron job marks many shifts in one statement, so the trigger above would
-- take their date locks in row order. Take them all first, ascending (phase 3
-- body otherwise unchanged).
create or replace function public.mark_missed_shifts()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_grace integer;
  v_count integer;
begin
  select late_grace_minutes into v_grace from public.settings where id;

  perform public.lock_timesheet_dates(array(
    select public.shift_work_date(s.starts_at) from public.shifts s
     where s.status in ('scheduled', 'acknowledged')
       and s.starts_at + make_interval(mins => v_grace) < now()
       and not exists (
         select 1 from public.attendance_events e
          where e.shift_id = s.id and e.type = 'clock_in' and e.accepted
       )
  ));

  update public.shifts s
     set status = 'missed'
   where s.status in ('scheduled', 'acknowledged')
     and s.starts_at + make_interval(mins => v_grace) < now()
     and not exists (
       select 1 from public.attendance_events e
        where e.shift_id = s.id and e.type = 'clock_in' and e.accepted
     );

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- ---------------------------------------------------------------------------
-- Staff functions (phase 20e bodies + the lock protocol)
-- ---------------------------------------------------------------------------

create or replace function public.correct_timesheet_entry(
  p_entry_id uuid,
  p_clock_in_at timestamptz,
  p_clock_out_at timestamptz,
  p_reason text
)
returns public.timesheet_entries
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_entry public.timesheet_entries;
  v_shift public.shifts;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_date date;
begin
  if v_uid is null or not public.is_active_user()
     or coalesce(public.auth_role()::text, '') not in ('admin', 'supervisor') then
    raise exception 'Not allowed' using errcode = '42501';
  end if;

  -- Date lock BEFORE the row lock (same order as every other writer).
  select t.work_date into v_date from public.timesheet_entries t where t.id = p_entry_id;
  if not found then
    raise exception 'Timesheet entry not found' using errcode = '42501';
  end if;
  perform public.lock_timesheet_dates(array[v_date]);

  select * into v_entry from public.timesheet_entries where id = p_entry_id for update;
  if not found then
    raise exception 'Timesheet entry not found' using errcode = '42501';
  end if;
  if v_entry.officer_id = v_uid then
    raise exception 'You can''t correct your own timesheet' using errcode = '42501';
  end if;
  if public.is_locked_date(v_entry.work_date) then
    raise exception 'This pay period is locked' using errcode = 'P0001';
  end if;

  if char_length(v_reason) not between 3 and 1000 then
    raise exception 'Give a reason for the correction' using errcode = '22023';
  end if;
  if p_clock_in_at is null or p_clock_out_at is null then
    raise exception 'Enter both the clock-in and the clock-out time' using errcode = '22023';
  end if;
  if p_clock_out_at <= p_clock_in_at then
    raise exception 'The clock-out must be after the clock-in' using errcode = '22023';
  end if;
  if p_clock_out_at - p_clock_in_at > interval '24 hours' then
    raise exception 'A shift can be at most 24 hours long' using errcode = '22023';
  end if;
  select * into v_shift from public.shifts where id = v_entry.shift_id;
  if p_clock_in_at < v_shift.starts_at - interval '12 hours'
     or p_clock_out_at > v_shift.ends_at + interval '12 hours' then
    raise exception 'The times must be within 12 hours of the scheduled shift' using errcode = '22023';
  end if;

  insert into public.timesheet_corrections (
    entry_id, original_clock_in_at, original_clock_out_at, previous_clock_in_at,
    previous_clock_out_at, new_clock_in_at, new_clock_out_at, reason, corrected_by
  ) values (
    v_entry.id, v_entry.original_clock_in_at, v_entry.original_clock_out_at, v_entry.clock_in_at,
    v_entry.clock_out_at, p_clock_in_at, p_clock_out_at, v_reason, v_uid
  );

  update public.timesheet_entries
     set corrected_clock_in_at = p_clock_in_at,
         corrected_clock_out_at = p_clock_out_at,
         status = 'pending',
         approved_by = null,
         approved_at = null
   where id = v_entry.id
  returning * into v_entry;

  return v_entry;
end;
$$;

create or replace function public.approve_timesheet_entries(p_entry_ids uuid[])
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_count integer;
begin
  if v_uid is null or not public.is_active_user()
     or coalesce(public.auth_role()::text, '') not in ('admin', 'supervisor') then
    raise exception 'Not allowed' using errcode = '42501';
  end if;

  -- All the dates up front, ascending, before any row is locked by the update.
  perform public.lock_timesheet_dates(array(
    select t.work_date from public.timesheet_entries t where t.id = any(p_entry_ids)
  ));

  -- Entries that can't be approved are skipped: already approved, your own,
  -- in a locked period, or clocked in without a clock-out (correct it first).
  update public.timesheet_entries t
     set status = 'approved', approved_by = v_uid, approved_at = now()
   where t.id = any(p_entry_ids)
     and t.status = 'pending'
     and t.officer_id <> v_uid
     and not (t.clock_in_at is not null and t.clock_out_at is null)
     and not public.is_locked_date(t.work_date);
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

create or replace function public.lock_pay_period(p_period_id uuid)
returns public.pay_periods
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_period public.pay_periods;
  v_today date := (now() at time zone (select s.time_zone from public.settings s where s.id))::date;
  v_pending integer;
begin
  if v_uid is null or not public.is_active_user() or coalesce(public.auth_role()::text, '') <> 'admin' then
    raise exception 'Not allowed' using errcode = '42501';
  end if;

  select * into v_period from public.pay_periods where id = p_period_id for update;
  if not found then
    raise exception 'Pay period not found' using errcode = '42501';
  end if;
  if v_period.status = 'locked' then
    return v_period;
  end if;
  if v_period.ends_on >= v_today then
    raise exception 'This pay period hasn''t ended yet' using errcode = 'P0001';
  end if;

  -- Wait for every timesheet write in flight on these dates and keep new ones
  -- out until this transaction ends. The checks below are later statements, so
  -- they see what those writers committed.
  perform public.lock_timesheet_dates(
    array(select generate_series(v_period.starts_on, v_period.ends_on, interval '1 day')::date),
    true
  );

  select count(*) into v_pending from public.timesheet_entries t
   where t.work_date between v_period.starts_on and v_period.ends_on and t.status <> 'approved';
  if v_pending > 0 then
    raise exception '% timesheet % still need% approval', v_pending,
      case when v_pending = 1 then 'entry' else 'entries' end,
      case when v_pending = 1 then 's' else '' end
      using errcode = 'P0001';
  end if;
  -- Shifts nobody clocked in to that the missed-shift job hasn't caught yet
  -- (a forgotten clock-out is already covered: its entry can't be approved
  -- until a supervisor corrects it).
  if exists (
    select 1 from public.shifts s
     where public.shift_work_date(s.starts_at) between v_period.starts_on and v_period.ends_on
       and s.status in ('scheduled', 'acknowledged')
  ) then
    raise exception 'Some shifts in this period are not marked missed yet. Try again in a few minutes'
      using errcode = 'P0001';
  end if;

  update public.pay_periods
     set status = 'locked', locked_at = now(), locked_by = v_uid
   where id = v_period.id
  returning * into v_period;
  return v_period;
end;
$$;

-- Trigger functions stay out of reach of API roles (phase 18).
revoke execute on function public.timesheet_entries_guard_locked from public, anon, authenticated;
revoke execute on function public.timesheet_from_attendance from public, anon, authenticated;
revoke execute on function public.timesheet_from_missed_shift from public, anon, authenticated;
