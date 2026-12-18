-- Phase 20e: `coalesce(public.auth_role(), '')` made Postgres cast '' to the
-- user_role enum, so these functions always failed with
--   invalid input value for enum public.user_role: ""
-- (officers couldn't submit incidents; staff couldn't review incidents or
-- correct / approve / lock timesheets). Compare as text instead.
-- Bodies are the live definitions with only that expression changed.

CREATE OR REPLACE FUNCTION public.approve_timesheet_entries(p_entry_ids uuid[])
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := auth.uid();
  v_count integer;
begin
  if v_uid is null or not public.is_active_user()
     or coalesce(public.auth_role()::text, '') not in ('admin', 'supervisor') then
    raise exception 'Not allowed' using errcode = '42501';
  end if;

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
$function$
;

CREATE OR REPLACE FUNCTION public.correct_timesheet_entry(p_entry_id uuid, p_clock_in_at timestamp with time zone, p_clock_out_at timestamp with time zone, p_reason text)
 RETURNS public.timesheet_entries
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := auth.uid();
  v_entry public.timesheet_entries;
  v_shift public.shifts;
  v_reason text := btrim(coalesce(p_reason, ''));
begin
  if v_uid is null or not public.is_active_user()
     or coalesce(public.auth_role()::text, '') not in ('admin', 'supervisor') then
    raise exception 'Not allowed' using errcode = '42501';
  end if;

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
$function$
;

CREATE OR REPLACE FUNCTION public.lock_pay_period(p_period_id uuid)
 RETURNS public.pay_periods
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
$function$
;

CREATE OR REPLACE FUNCTION public.review_incident(p_incident_id uuid, p_status public.incident_status, p_notes text DEFAULT NULL::text)
 RETURNS public.incidents
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := auth.uid();
  v_incident public.incidents;
  v_notes text := nullif(btrim(coalesce(p_notes, '')), '');
begin
  if v_uid is null or not public.is_active_user()
     or coalesce(public.auth_role()::text, '') not in ('admin', 'supervisor') then
    raise exception 'Not allowed' using errcode = '42501';
  end if;

  select * into v_incident from public.incidents where id = p_incident_id for update;
  if not found then
    raise exception 'Incident not found' using errcode = '42501';
  end if;
  if v_incident.officer_id = v_uid then
    raise exception 'You can''t review your own report' using errcode = '42501';
  end if;
  if char_length(v_notes) > 4000 then
    raise exception 'Notes: 4,000 characters at most' using errcode = '22023';
  end if;

  if p_status = 'under_review' then
    if v_incident.status <> 'submitted' then
      raise exception 'This report is %', replace(v_incident.status::text, '_', ' ')
        using errcode = 'P0001';
    end if;
    update public.incidents set status = 'under_review', reviewer_id = v_uid
     where id = p_incident_id
    returning * into v_incident;
  elsif p_status in ('approved', 'returned') then
    if v_incident.status not in ('submitted', 'under_review') then
      raise exception 'This report is %', replace(v_incident.status::text, '_', ' ')
        using errcode = 'P0001';
    end if;
    if p_status = 'returned' and v_notes is null then
      raise exception 'Say what the officer needs to change' using errcode = '22023';
    end if;
    update public.incidents
       set status = p_status, reviewer_id = v_uid, review_notes = v_notes, reviewed_at = now()
     where id = p_incident_id
    returning * into v_incident;
  else
    raise exception 'Only the officer can submit a report' using errcode = '22023';
  end if;

  return v_incident;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.submit_incident(p_id uuid, p_site_id uuid, p_shift_id uuid, p_occurred_at timestamp with time zone, p_category text, p_severity public.incident_severity, p_description text, p_people_involved text, p_police_called boolean, p_photo_paths text[] DEFAULT '{}'::text[])
 RETURNS public.incidents
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := auth.uid();
  v_existing public.incidents;
  v_result public.incidents;
  v_shift public.shifts;
  v_path text;
  v_paths text[] := coalesce(p_photo_paths, '{}');
  v_description text := btrim(coalesce(p_description, ''));
  v_people text := nullif(btrim(coalesce(p_people_involved, '')), '');
begin
  if v_uid is null or not public.is_active_user() then
    raise exception 'Not allowed' using errcode = '42501';
  end if;

  -- Retries first: an id that was already submitted returns as it is. ------
  select * into v_existing from public.incidents where id = p_id for update;
  if found then
    if v_existing.officer_id <> v_uid then
      raise exception 'Incident not found' using errcode = '42501';
    end if;
    if v_existing.status <> 'returned' then
      return v_existing;
    end if;
  end if;

  -- Inputs ------------------------------------------------------------------
  if p_id is null or p_site_id is null or p_occurred_at is null or p_severity is null then
    raise exception 'The report is incomplete' using errcode = '22023';
  end if;
  if char_length(v_description) not between 1 and 10000 then
    raise exception 'Describe what happened (10,000 characters at most)' using errcode = '22023';
  end if;
  if char_length(v_people) > 4000 then
    raise exception 'People involved: 4,000 characters at most' using errcode = '22023';
  end if;
  if p_occurred_at > now() + interval '5 minutes' then
    raise exception 'The incident time can''t be in the future' using errcode = '22023';
  end if;
  if p_occurred_at < now() - interval '30 days' then
    raise exception 'The incident time is more than 30 days ago. Tell your supervisor instead'
      using errcode = '22023';
  end if;

  -- Where and when ------------------------------------------------------------
  if not exists (select 1 from public.sites s where s.id = p_site_id and s.active)
     or not (
       exists (select 1 from public.site_assignments sa
                where sa.site_id = p_site_id and sa.officer_id = v_uid)
       or coalesce(public.auth_role()::text, '') in ('admin', 'supervisor')
     )
  then
    raise exception 'You are not assigned to this site' using errcode = '42501';
  end if;
  if p_shift_id is not null then
    select * into v_shift from public.shifts where id = p_shift_id;
    if not found or v_shift.officer_id <> v_uid or v_shift.site_id <> p_site_id then
      raise exception 'That shift isn''t yours at this site' using errcode = '42501';
    end if;
  end if;

  -- Photos: in the caller's folder for this report, and really uploaded. -----
  if cardinality(v_paths) > 10 then
    raise exception 'At most 10 photos per report' using errcode = '22023';
  end if;
  foreach v_path in array v_paths loop
    if split_part(v_path, '/', 1) <> v_uid::text
       or split_part(v_path, '/', 2) <> p_id::text
       or split_part(v_path, '/', 3) = ''
       or split_part(v_path, '/', 4) <> ''
    then
      raise exception 'Invalid photo' using errcode = '22023';
    end if;
    if not exists (
      select 1 from storage.objects o where o.bucket_id = 'incident-photos' and o.name = v_path
    ) then
      raise exception 'A photo hasn''t finished uploading' using errcode = 'P0001';
    end if;
  end loop;

  -- Write -----------------------------------------------------------------------
  if v_existing.id is null then
    insert into public.incidents (
      id, site_id, shift_id, officer_id, occurred_at, category, severity, description,
      people_involved, police_called, status, submitted_at
    ) values (
      p_id, p_site_id, p_shift_id, v_uid, p_occurred_at, p_category, p_severity, v_description,
      v_people, coalesce(p_police_called, false), 'submitted', now()
    )
    returning * into v_result;
  else
    update public.incidents
       set site_id = p_site_id,
           shift_id = p_shift_id,
           occurred_at = p_occurred_at,
           category = p_category,
           severity = p_severity,
           description = v_description,
           people_involved = v_people,
           police_called = coalesce(p_police_called, false),
           status = 'submitted',
           submitted_at = now()
     where id = p_id
    returning * into v_result;
  end if;

  insert into public.incident_photos (incident_id, storage_path)
  select p_id, path from unnest(v_paths) as path
  on conflict (storage_path) do nothing;

  if (select count(*) from public.incident_photos where incident_id = p_id) > 10 then
    raise exception 'At most 10 photos per report' using errcode = '22023';
  end if;

  return v_result;
end;
$function$
;
