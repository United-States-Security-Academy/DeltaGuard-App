-- Phase 23a: a time zone per site.
--
-- Deltacon's sites can be in different US time zones (e.g. most of Texas is
-- Central, El Paso is Mountain). Until now everything used ONE company zone
-- (settings.time_zone), so a site in another zone got its work dates, shift
-- texts and welfare night hours wrong by an hour or more.
--
--   sites.time_zone      IANA zone of the site; NULL = the company zone.
--                        Admins only (guard trigger); checked against
--                        Postgres's own list.
--   site_time_zone(id)   the zone to use for a site (site, else company).
--
-- Uses the SITE's zone from now on:
--   * timesheet work date (shift_work_date(starts_at, site_id)): attendance
--     and missed-shift triggers, missed-shift marking, pay period locking;
--   * shift times in notifications (new / changed / cancelled / reminder);
--   * welfare night hours and the times written in welfare alerts;
--   * welfare report local date / time / night flag.
-- Stays on the COMPANY zone: pay period dates, dashboard "today", form and
-- training due dates, licence expiry days.
--
-- lock_pay_period: a period may be locked only once it has ended in EVERY
-- zone used (company and all sites), so a shift late on the last day in the
-- westernmost site still belongs to it.
--
-- The one-argument shift_work_date / format_shift_time / welfare_* helpers
-- stay (company zone) for anything that has no site; callers that have one now
-- pass it. Timesheet entries already recorded keep their work date, and later
-- attendance for such an entry (e.g. the clock-out after a zone change) is
-- locked and lock-checked by that recorded date, not a recomputed one.

-- ---------------------------------------------------------------------------
-- Column
-- ---------------------------------------------------------------------------

alter table public.sites add column time_zone text;

comment on column public.sites.time_zone is
  'IANA time zone of the site (e.g. America/Denver). NULL = the company zone (settings.time_zone). Admins only.';

create function public.sites_check_time_zone()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.time_zone is not null and not public.is_valid_time_zone(new.time_zone) then
    raise exception 'Unknown time zone: %', new.time_zone using errcode = '22023';
  end if;
  return new;
end;
$$;

revoke execute on function public.sites_check_time_zone() from public, anon, authenticated;

create trigger sites_check_time_zone
  before insert or update of time_zone on public.sites
  for each row execute function public.sites_check_time_zone();

-- Supervisors may edit their site's details, but the zone moves work dates:
-- admins only (same guard as other admin-only columns).
create trigger sites_guard_time_zone
  before update on public.sites
  for each row execute function public.guard_admin_only_columns('time_zone');

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

create function public.site_time_zone(p_site_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select s.time_zone from public.sites s where s.id = p_site_id),
    (select st.time_zone from public.settings st where st.id),
    'UTC'
  )
$$;

comment on function public.site_time_zone(uuid) is
  'The time zone for a site: its own, else the company zone.';

/** Work date of a shift: the day it starts in its SITE's zone. */
create function public.shift_work_date(p_starts_at timestamptz, p_site_id uuid)
returns date
language sql
stable
set search_path = ''
as $$
  select (p_starts_at at time zone public.site_time_zone(p_site_id))::date
$$;

create function public.format_shift_time(p_starts_at timestamptz, p_ends_at timestamptz, p_site_id uuid)
returns text
language sql
stable
set search_path = ''
as $$
  select to_char(p_starts_at at time zone tz, 'Dy FMDD Mon HH24:MI') || '–'
         || to_char(p_ends_at at time zone tz, 'HH24:MI')
    from (select public.site_time_zone(p_site_id) as tz) z
$$;

create function public.welfare_local_time(p_at timestamptz, p_site_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select to_char(p_at at time zone public.site_time_zone(p_site_id), 'FMHH12:MI AM')
$$;

create function public.welfare_is_night(
  p_policy public.welfare_check_policies,
  p_at timestamptz,
  p_site_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when p_policy.night_start is null then false
    else (
      with t as (
        select (p_at at time zone public.site_time_zone(p_site_id))::time as local
      )
      select case
        when p_policy.night_start < p_policy.night_end
          then t.local >= p_policy.night_start and t.local < p_policy.night_end
        else t.local >= p_policy.night_start or t.local < p_policy.night_end -- wraps midnight
      end
      from t
    )
  end
$$;

create function public.welfare_interval_minutes(p_policy_id uuid, p_at timestamptz, p_site_id uuid)
returns integer[]
language sql
stable
security definer
set search_path = ''
as $$
  select case when public.welfare_is_night(p, p_at, p_site_id)
              then array[p.night_min_interval_minutes, p.night_max_interval_minutes]
              else array[p.min_interval_minutes, p.max_interval_minutes] end
    from public.welfare_check_policies p where p.id = p_policy_id
$$;

/** Today in the zone that is furthest behind (company or any site): a day has
 *  ended everywhere only when it has ended there. */
create function public.earliest_today()
returns date
language sql
stable
security definer
set search_path = ''
as $$
  select min((now() at time zone z)::date)
    from (
      select st.time_zone as z from public.settings st where st.id
      union
      select distinct s.time_zone from public.sites s where s.time_zone is not null
    ) zones
$$;

revoke execute on function public.site_time_zone(uuid) from public, anon;
revoke execute on function public.shift_work_date(timestamptz, uuid) from public, anon;
revoke execute on function public.format_shift_time(timestamptz, timestamptz, uuid) from public, anon;
revoke execute on function public.welfare_local_time(timestamptz, uuid) from public, anon, authenticated;
revoke execute on function public.welfare_is_night(public.welfare_check_policies, timestamptz, uuid) from public, anon, authenticated;
revoke execute on function public.welfare_interval_minutes(uuid, timestamptz, uuid) from public, anon, authenticated;
revoke execute on function public.earliest_today() from public, anon, authenticated;
grant execute on function public.site_time_zone(uuid) to authenticated, service_role;
grant execute on function public.shift_work_date(timestamptz, uuid) to authenticated, service_role;
grant execute on function public.format_shift_time(timestamptz, timestamptz, uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Callers: the live definitions with the site passed in (generated from the
-- dev database, every replacement checked).
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.timesheet_from_attendance()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_shift public.shifts;
  v_date date;
  v_recorded date;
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

  -- An existing entry keeps the work date it was filed under (its site's zone
  -- may have changed since, e.g. clock-in under Chicago, clock-out after the
  -- site was set to Denver): lock and check THAT date, since it is the entry's
  -- pay period. The site-local date is worked out only for a new entry.
  -- (work_date is never updated, so a read without the row lock is enough.)
  select t.work_date into v_recorded from public.timesheet_entries t where t.shift_id = new.shift_id;
  v_date := coalesce(v_recorded, public.shift_work_date(v_shift.starts_at, v_shift.site_id));
  perform public.lock_timesheet_dates(array[v_date]);
  if v_recorded is null then
    -- An entry for this shift may have been filed meanwhile (another event of
    -- the same shift): follow its date. Rare; Postgres resolves any deadlock
    -- with a period lock by aborting one side.
    select t.work_date into v_recorded from public.timesheet_entries t where t.shift_id = new.shift_id;
    if v_recorded is not null and v_recorded <> v_date then
      v_date := v_recorded;
      perform public.lock_timesheet_dates(array[v_date]);
    end if;
  end if;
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
$function$;

CREATE OR REPLACE FUNCTION public.timesheet_from_missed_shift()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_date date := public.shift_work_date(new.starts_at, new.site_id);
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
$function$;

CREATE OR REPLACE FUNCTION public.mark_missed_shifts()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_grace integer;
  v_count integer;
begin
  select late_grace_minutes into v_grace from public.settings where id;

  perform public.lock_timesheet_dates(array(
    select public.shift_work_date(s.starts_at, s.site_id) from public.shifts s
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
$function$;

CREATE OR REPLACE FUNCTION public.lock_pay_period(p_period_id uuid)
 RETURNS pay_periods
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := auth.uid();
  v_period public.pay_periods;
  -- Ended in every zone in use (company and sites), not just the company one.
  v_today date := public.earliest_today();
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
     where public.shift_work_date(s.starts_at, s.site_id) between v_period.starts_on and v_period.ends_on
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
$function$;

CREATE OR REPLACE FUNCTION public.notify_upcoming_shifts()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  r record;
  v_count integer := 0;
begin
  for r in
    select s.id, s.officer_id, s.starts_at, s.ends_at, s.site_id, si.name as site
      from public.shifts s join public.sites si on si.id = s.site_id
     where s.status in ('scheduled', 'acknowledged')
       and s.starts_at > now()
       and s.starts_at <= now() + interval '60 minutes'
       -- Just assigned: the "New shift" alert already said when.
       and s.created_at < now() - interval '10 minutes'
  loop
    v_count := v_count + public.notify_users(
      array[r.officer_id], 'shift_reminder',
      'Shift starts in ' || greatest(1, ceil(extract(epoch from r.starts_at - now()) / 60))::int || ' min',
      public.format_shift_time(r.starts_at, r.ends_at, r.site_id) || ' at ' || r.site
        || '. Open DeltaGuard to clock in when you arrive.',
      jsonb_build_object('shift_id', r.id),
      'shift_reminder:' || r.id || ':' || extract(epoch from r.starts_at)::bigint
    );
  end loop;
  return v_count;
end;
$function$;

CREATE OR REPLACE FUNCTION public.notify_shifts_inserted()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  r record;
begin
  for r in
    select n.officer_id, count(*) as n,
           (array_agg(n.id order by n.starts_at))[1] as first_id,
           min(n.starts_at) as first_start
      from new_shifts n
     where n.status <> 'cancelled' and n.ends_at > now()
     group by n.officer_id
  loop
    if r.n = 1 then
      perform public.notify_users(
        array[r.officer_id], 'shift_assigned', 'New shift',
        (select public.format_shift_time(s.starts_at, s.ends_at, s.site_id) || ' at ' || si.name
           || '. Open DeltaGuard to acknowledge it.'
           from public.shifts s join public.sites si on si.id = s.site_id where s.id = r.first_id),
        jsonb_build_object('shift_id', r.first_id)
      );
    else
      perform public.notify_users(
        array[r.officer_id], 'shift_assigned', r.n || ' new shifts',
        'Starting ' || to_char(r.first_start at time zone (select public.site_time_zone(f.site_id) from new_shifts f where f.id = r.first_id),
                               'Dy FMDD Mon') || '. Open DeltaGuard to acknowledge them.',
        '{}'::jsonb
      );
    end if;
  end loop;
  return null;
end;
$function$;

CREATE OR REPLACE FUNCTION public.notify_shift_updated()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_when text := public.format_shift_time(new.starts_at, new.ends_at, new.site_id);
  v_site text := (select name from public.sites where id = new.site_id);
  v_officer text := (select coalesce(full_name, 'An officer') from public.profiles where id = new.officer_id);
begin
  -- Missed clock-in -> supervisors (the job marks the shift missed).
  if new.status = 'missed' and old.status is distinct from 'missed' then
    perform public.notify_users(
      public.active_supervisor_ids(new.officer_id), 'clock_in_missed', 'Missed clock-in',
      v_officer || ' didn''t clock in at ' || v_site || ' (' || v_when || ').',
      jsonb_build_object('shift_id', new.id), 'clock_in_missed:' || new.id
    );
    return null;
  end if;

  if new.ends_at <= now() then
    return null; -- edits to past shifts don't concern the officer any more
  end if;

  if new.officer_id is distinct from old.officer_id then
    if old.status <> 'cancelled' then
      perform public.notify_users(
        array[old.officer_id], 'shift_cancelled', 'Shift removed',
        'You are no longer on ' || public.format_shift_time(old.starts_at, old.ends_at, old.site_id) || ' at '
          || (select name from public.sites where id = old.site_id) || '.',
        '{}'::jsonb
      );
    end if;
    if new.status <> 'cancelled' then
      perform public.notify_users(
        array[new.officer_id], 'shift_assigned', 'New shift',
        v_when || ' at ' || v_site || '. Open DeltaGuard to acknowledge it.',
        jsonb_build_object('shift_id', new.id)
      );
    end if;
  elsif new.status = 'cancelled' and old.status <> 'cancelled' then
    perform public.notify_users(
      array[new.officer_id], 'shift_cancelled', 'Shift cancelled',
      v_when || ' at ' || v_site || ' was cancelled. You don''t need to attend.',
      jsonb_build_object('shift_id', new.id)
    );
  elsif new.status <> 'cancelled'
        and (new.starts_at, new.ends_at, new.site_id) is distinct from (old.starts_at, old.ends_at, old.site_id)
  then
    perform public.notify_users(
      array[new.officer_id], 'shift_changed', 'Shift changed',
      'Now ' || v_when || ' at ' || v_site || '. Open DeltaGuard to acknowledge the change.',
      jsonb_build_object('shift_id', new.id)
    );
  end if;
  return null;
end;
$function$;

CREATE OR REPLACE FUNCTION public.welfare_schedule_next(p_shift_id uuid, p_from timestamp with time zone)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_shift public.shifts;
  v_policy public.welfare_check_policies;
  v_range integer[];
  v_at timestamptz;
  v_id uuid;
begin
  select * into v_shift from public.shifts where id = p_shift_id;
  if v_shift.id is null or v_shift.status <> 'in_progress' then
    return null;
  end if;
  if public.welfare_shift_paused(p_shift_id) then
    return null;
  end if;
  v_policy := public.welfare_policy_for(v_shift.officer_id, v_shift.site_id);
  if v_policy.id is null then
    return null;
  end if;

  v_range := public.welfare_interval_minutes(v_policy.id, p_from, v_shift.site_id);
  v_at := p_from + make_interval(secs => v_range[1] * 60
            + floor(random() * ((v_range[2] - v_range[1]) * 60 + 1)));
  if v_at >= v_shift.ends_at then
    return null;
  end if;

  insert into public.welfare_checks (
    shift_id, officer_id, site_id, policy_id, policy, scheduled_at, step_due_at, escalation_log
  ) values (
    v_shift.id, v_shift.officer_id, v_shift.site_id, v_policy.id,
    jsonb_build_object(
      'name', v_policy.name,
      'interval_minutes', to_jsonb(v_range),
      'night', public.welfare_is_night(v_policy, p_from, v_shift.site_id),
      'response_seconds', v_policy.response_seconds,
      'alarm_seconds', v_policy.alarm_seconds,
      'call_attempts', v_policy.call_attempts,
      'call_gap_seconds', v_policy.call_gap_seconds,
      'supervisor_alert_after_seconds', v_policy.supervisor_alert_after_seconds
    ),
    v_at, v_at,
    jsonb_build_array(jsonb_build_object('at', now(), 'step', 'scheduled', 'scheduled_at', v_at))
  )
  on conflict (shift_id) where status in ('scheduled', 'prompted', 'alarm', 'calling') do nothing
  returning id into v_id;
  return v_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.welfare_escalate(p_check welfare_checks, p_now timestamp with time zone, p_reason text)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_staff uuid[] := public.sos_staff_targets(p_check.officer_id);
  v_officer public.profiles;
  v_site_name text;
  v_beat public.device_heartbeats;
  v_in public.attendance_events;
  v_since timestamptz := coalesce(p_check.prompted_at, p_check.scheduled_at);
  v_text text;
  v_sms integer;
begin
  select * into v_officer from public.profiles where id = p_check.officer_id;
  select name into v_site_name from public.sites where id = p_check.site_id;
  select * into v_beat from public.device_heartbeats where officer_id = p_check.officer_id;
  select * into v_in from public.attendance_events e
   where e.shift_id = p_check.shift_id and e.type = 'clock_in' and e.accepted
   limit 1;

  v_text := left(
    'DELTACON WELFARE ALERT: ' || coalesce(nullif(btrim(v_officer.full_name), ''), 'An officer')
    || ' at ' || coalesce(v_site_name, 'an unknown site')
    || ' has not answered a welfare check since ' || public.welfare_local_time(v_since, p_check.site_id) || '. '
    || case
         when v_beat.officer_id is null then 'No phone heartbeat received. '
         else 'Phone last seen ' || public.welfare_local_time(v_beat.last_seen_at, p_check.site_id)
              || coalesce(', battery ' || v_beat.battery_level || '%', '')
              || ', app ' || v_beat.app_state || '. '
       end
    || case
         when v_in.id is null then ''
         else 'Clock-in location: https://maps.google.com/?q=' || v_in.latitude || ',' || v_in.longitude || ' '
       end
    || coalesce('Officer phone: ' || public.e164_or_null(v_officer.phone) || '.', ''),
    900
  );

  perform public.notify_users(
    v_staff, 'welfare_escalated',
    'Welfare check missed: ' || coalesce(nullif(btrim(v_officer.full_name), ''), 'officer'),
    coalesce(v_site_name, 'Unknown site') || ' · no answer since ' || public.welfare_local_time(v_since, p_check.site_id)
      || coalesce(' · battery ' || v_beat.battery_level || '%', ''),
    jsonb_build_object('check_id', p_check.id, 'officer_id', p_check.officer_id),
    'welfare:' || p_check.id || ':escalated'
  );

  with rows as (
    insert into public.welfare_outbox (check_id, kind, attempt_no, recipient_id, recipient_name, phone, body)
    select p_check.id, 'sms', 1, p.id, p.full_name, public.e164_or_null(p.phone), v_text
      from public.profiles p
     where p.id = any (v_staff) and public.e164_or_null(p.phone) is not null
    on conflict (check_id, kind, phone, attempt_no) do nothing
    returning 1
  )
  select count(*) into v_sms from rows;

  update public.welfare_checks
     set status = 'escalated', step_due_at = null, alerted_user_ids = v_staff
   where id = p_check.id;
  perform public.welfare_log(p_check.id, 'escalated', p_now, jsonb_build_object(
    'reason', p_reason,
    'push_user_ids', to_jsonb(v_staff),
    'sms_queued', v_sms,
    'without_sms_number', (select count(*) from public.profiles p
                            where p.id = any (v_staff) and public.e164_or_null(p.phone) is null),
    'last_heartbeat_at', v_beat.last_seen_at,
    'battery_level', v_beat.battery_level,
    'clock_in_location', case when v_in.id is not null
      then jsonb_build_object('latitude', v_in.latitude, 'longitude', v_in.longitude, 'accuracy_m', v_in.accuracy_m)
    end
  ));
  return v_sms;
end;
$function$;

CREATE OR REPLACE FUNCTION public.respond_welfare_check(p_check_id uuid, p_responded_at_device timestamp with time zone, p_biometric_verified boolean, p_offline boolean, p_device_id text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := auth.uid();
  v_check public.welfare_checks;
  v_at timestamptz := now();
  v_seconds integer;
  v_flags text[] := '{}';
  v_was public.welfare_check_status;
  v_name text;
  v_next record;
begin
  if v_uid is null or not public.is_active_user() then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  perform public.rate_limit_hit(v_uid, 'welfare_respond', 30, 300);
  select * into v_check from public.welfare_checks where id = p_check_id for update;
  if v_check.id is null or v_check.officer_id <> v_uid then
    raise exception 'Welfare check not found' using errcode = '42501';
  end if;

  if v_check.responded_at is null and v_check.status not in ('cancelled', 'resolved') then
    if v_check.status = 'scheduled' and v_check.scheduled_at > now() + interval '2 minutes' then
      raise exception 'This welfare check isn''t due yet' using errcode = 'P0001';
    end if;
    if p_device_id is not null and char_length(p_device_id) not between 1 and 200 then
      raise exception 'Invalid device' using errcode = '22023';
    end if;

    if coalesce(p_offline, false) then
      if p_responded_at_device is null then
        raise exception 'An offline answer needs the time it was given' using errcode = '22023';
      end if;
      if p_responded_at_device > now() + interval '5 minutes' then
        raise exception 'The time on this phone is wrong. Set it to automatic and try again'
          using errcode = '22023';
      end if;
      v_at := least(greatest(p_responded_at_device, v_check.scheduled_at), now());
      v_flags := array_append(v_flags, 'offline');
    end if;

    v_seconds := greatest(0, floor(extract(epoch from (
      v_at - least(coalesce(v_check.prompted_at, v_check.scheduled_at), v_at)))))::int;
    if v_seconds > (v_check.policy ->> 'response_seconds')::int then
      v_flags := array_append(v_flags, 'late');
    end if;
    if v_check.status = 'escalated' then
      v_flags := array_append(v_flags, 'after_escalation');
    end if;
    if p_device_id is null or not exists (
      select 1 from public.user_devices d
       where d.user_id = v_uid and d.device_id = p_device_id and d.revoked_at is null
    ) then
      v_flags := array_append(v_flags, 'unregistered_device');
    end if;

    v_was := v_check.status;
    update public.welfare_checks
       set responded_at = v_at,
           responded_at_device = p_responded_at_device,
           response_seconds = v_seconds,
           responded_offline = coalesce(p_offline, false),
           biometric_verified = coalesce(p_biometric_verified, false),
           device_id = p_device_id,
           response_flags = v_flags,
           -- An escalated check stays open until a supervisor closes it.
           status = case when v_was = 'escalated' then 'escalated'::public.welfare_check_status
                         else 'responded' end,
           step_due_at = null
     where id = p_check_id
    returning * into v_check;

    perform public.welfare_log(p_check_id, 'responded', now(), jsonb_build_object(
      'responded_at', v_at, 'response_seconds', v_seconds, 'flags', to_jsonb(v_flags),
      'biometric_verified', coalesce(p_biometric_verified, false), 'previous_status', v_was
    ));

    if v_was = 'escalated' then
      select coalesce(nullif(btrim(full_name), ''), 'The officer') into v_name
        from public.profiles where id = v_uid;
      perform public.notify_users(
        v_check.alerted_user_ids, 'welfare_update', v_name || ' answered the welfare check',
        'Answered at ' || public.welfare_local_time(v_at, v_check.site_id) || '. Close the alert with a note.',
        jsonb_build_object('check_id', p_check_id), 'welfare:' || p_check_id || ':answered'
      );
    end if;

    perform public.welfare_schedule_next(v_check.shift_id, now());
  end if;

  select n.id, n.scheduled_at into v_next from public.get_next_welfare_check() n;
  return jsonb_build_object(
    'id', v_check.id,
    'status', v_check.status,
    'responded_at', v_check.responded_at,
    'response_seconds', v_check.response_seconds,
    'response_flags', to_jsonb(v_check.response_flags),
    'next_check', case when v_next.id is not null
      then jsonb_build_object('id', v_next.id, 'scheduled_at', v_next.scheduled_at) end
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.pause_welfare_checks(p_shift_id uuid, p_reason text, p_resume_at timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS welfare_pauses
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_shift public.shifts;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_name text;
  v_pause public.welfare_pauses;
  v_id uuid;
begin
  if not (public.is_active_user() and public.auth_role() = 'admin') then
    raise exception 'Only admins can pause welfare checks' using errcode = '42501';
  end if;
  if v_reason is null then
    raise exception 'Give a reason for the pause' using errcode = '22023';
  end if;
  if char_length(v_reason) > 500 then
    raise exception 'The reason is too long (500 characters at most)' using errcode = '22023';
  end if;
  select * into v_shift from public.shifts where id = p_shift_id for update;
  if v_shift.id is null then
    raise exception 'Shift not found' using errcode = 'P0002';
  end if;
  if v_shift.status <> 'in_progress' then
    raise exception 'Checks can only be paused while the officer is on shift' using errcode = 'P0001';
  end if;
  if p_resume_at is not null and p_resume_at <= now() then
    raise exception 'The resume time must be in the future' using errcode = '22023';
  end if;
  if p_resume_at is not null and p_resume_at >= v_shift.ends_at then
    raise exception 'The resume time must be before the shift ends (leave it empty to pause until the end)'
      using errcode = '22023';
  end if;
  if exists (select 1 from public.welfare_pauses where shift_id = p_shift_id and resumed_at is null) then
    raise exception 'Checks for this shift are already paused' using errcode = 'P0001';
  end if;

  select coalesce(nullif(btrim(full_name), ''), 'An admin') into v_name
    from public.profiles where id = auth.uid();

  insert into public.welfare_pauses (
    shift_id, officer_id, site_id, reason, paused_by, paused_by_name, resume_at
  ) values (
    v_shift.id, v_shift.officer_id, v_shift.site_id, v_reason, auth.uid(), v_name, p_resume_at
  )
  returning * into v_pause;

  for v_id in
    update public.welfare_checks
       set status = 'cancelled', step_due_at = null
     where shift_id = p_shift_id and status in ('scheduled', 'prompted', 'alarm', 'calling')
    returning id
  loop
    perform public.welfare_log(v_id, 'cancelled', now(), jsonb_build_object(
      'reason', 'paused', 'pause_id', v_pause.id, 'by', v_name, 'by_id', auth.uid(),
      'notes', v_reason, 'resume_at', p_resume_at));
  end loop;

  perform public.notify_users(
    array[v_shift.officer_id], 'welfare_paused', 'Welfare checks paused',
    v_reason || coalesce(' · until ' || public.welfare_local_time(p_resume_at, v_shift.site_id), ''),
    jsonb_build_object('shift_id', v_shift.id, 'pause_id', v_pause.id),
    'welfare:pause:' || v_pause.id
  );
  return v_pause;
end;
$function$;

CREATE OR REPLACE FUNCTION public.welfare_check_rows(p_from date, p_to date, p_period text DEFAULT 'all'::text, p_night_start time without time zone DEFAULT '22:00:00'::time without time zone, p_night_end time without time zone DEFAULT '06:00:00'::time without time zone, p_officer_id uuid DEFAULT NULL::uuid, p_site_id uuid DEFAULT NULL::uuid, p_shift_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(check_id uuid, shift_id uuid, officer_id uuid, officer_name text, site_id uuid, site_name text, status welfare_check_status, due_at timestamp with time zone, local_date date, local_time time without time zone, is_night boolean, prompted_at timestamp with time zone, responded_at timestamp with time zone, response_seconds integer, response_flags text[], answered boolean, missed boolean, escalated boolean, calls_made integer, acknowledged_at timestamp with time zone, resolved_at timestamp with time zone, resolved_by_name text, resolution_notes text, policy_name text)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
#variable_conflict use_column
declare
  v_tz text := coalesce((select time_zone from public.settings where id), 'UTC');
  v_ns time := coalesce(p_night_start, '22:00');
  v_ne time := coalesce(p_night_end, '06:00');
begin
  if not public.is_staff() then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  if p_period not in ('all', 'night', 'day') then
    raise exception 'Unknown period' using errcode = '22023';
  end if;
  if v_ns = v_ne then
    raise exception 'Night start and end must differ' using errcode = '22023';
  end if;
  if p_to < p_from then
    raise exception 'The end date is before the start date' using errcode = '22023';
  end if;
  if p_to - p_from > 366 then
    raise exception 'Choose at most a year' using errcode = '22023';
  end if;

  return query
  with c as (
    select w.*,
           coalesce(w.prompted_at, w.scheduled_at) as due,
           (coalesce(w.prompted_at, w.scheduled_at) at time zone public.site_time_zone(w.site_id)) as local_ts
      from public.welfare_checks w
     where w.scheduled_at >= ((p_from - 1)::timestamp at time zone v_tz)
       and w.scheduled_at < ((p_to + 2)::timestamp at time zone v_tz)
       and (w.prompted_at is not null or w.responded_at is not null)
       and (p_officer_id is null or w.officer_id = p_officer_id)
       and (p_site_id is null or w.site_id = p_site_id)
       and (p_shift_id is null or w.shift_id = p_shift_id)
  ), n as (
    select c.*,
           case when v_ns < v_ne then c.local_ts::time >= v_ns and c.local_ts::time < v_ne
                else c.local_ts::time >= v_ns or c.local_ts::time < v_ne end as night
      from c
     where c.local_ts::date between p_from and p_to
  )
  select n.id, n.shift_id, n.officer_id, o.full_name, n.site_id, si.name, n.status,
         n.due, n.local_ts::date, n.local_ts::time, n.night,
         n.prompted_at, n.responded_at, n.response_seconds, n.response_flags,
         n.responded_at is not null,
         n.status in ('escalated', 'resolved')
           and (n.responded_at is null or 'after_escalation' = any (n.response_flags)),
         n.escalation_log @> '[{"step": "escalated"}]'::jsonb,
         n.calls_made, n.acknowledged_at, n.resolved_at, rb.full_name, n.resolution_notes,
         n.policy ->> 'name'
    from n
    left join public.profiles o on o.id = n.officer_id
    left join public.profiles rb on rb.id = n.resolved_by
    left join public.sites si on si.id = n.site_id
   where p_period = 'all' or (p_period = 'night') = n.night
   order by n.due;
end;
$function$;
