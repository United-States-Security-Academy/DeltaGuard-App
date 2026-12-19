-- Phase 22b: supervisors see and act only on THEIR sites.
--
-- Before: shifts, attendance, timesheets, incidents, DARs, post orders, sites,
-- clients and officer records were readable (and some writable) by every
-- supervisor, company-wide. Forms and welfare were already scoped.
--
-- Rule: a supervisor's sites are the sites they are assigned to in
-- site_assignments (supervises_site). A supervisor with NO site sees none of
-- this (decided 2026-12-19). Admins still see everything. Officer records
-- (profile, details, licences, welfare setting) follow supervises_officer:
-- officers who share a site with the supervisor.
--
-- Deliberately NOT scoped:
--   * SOS alerts / contacts / SMS outbox: dispatch reaches every supervisor
--     when nobody at the site is on duty, so they must all be able to see it.
--   * Training and form CONTENT (lessons, questions, form templates and
--     assignments): company material, not personal data. Results/submissions
--     were already scoped.
--   * welfare_check_policies (configuration), chat_contacts (names only).
--
-- Security-definer functions skip RLS, so the ones that act for supervisors
-- check the scope themselves: review_incident, correct_timesheet_entry,
-- approve_timesheet_entries (phase 21b lock protocol kept), shift_handover,
-- create_group_conversation (site groups).
--
-- supervises_site()/supervises_officer() go through auth_role(), so all of
-- this also requires MFA (phase 22a).

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

/** Text -> uuid, or null if it isn't one (storage path parts). */
create function public.try_uuid(p text)
returns uuid
language sql
immutable
set search_path = ''
as $$
  select case
    when p ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then p::uuid
  end
$$;

create function public.supervises_shift(p_shift_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select public.supervises_site(s.site_id) from public.shifts s where s.id = p_shift_id), false)
$$;

create function public.supervises_incident(p_incident_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select public.supervises_site(i.site_id) from public.incidents i where i.id = p_incident_id), false)
$$;

create function public.supervises_dar(p_report_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select public.supervises_site(s.site_id)
      from public.daily_activity_reports r join public.shifts s on s.id = r.shift_id
     where r.id = p_report_id
  ), false)
$$;

create function public.supervises_timesheet_entry(p_entry_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select public.supervises_site(t.site_id) from public.timesheet_entries t where t.id = p_entry_id), false)
$$;

create function public.supervises_post_order(p_order_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select public.supervises_site(o.site_id) from public.post_orders o where o.id = p_order_id), false)
$$;

create function public.supervises_client(p_client_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.sites s where s.client_id = p_client_id and public.supervises_site(s.id)
  )
$$;

/** Admins: true. Supervisors: their sites. Everyone else: false. */
create function public.staff_sees_site(p_site_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (public.is_active_user() and public.auth_role() = 'admin') or public.supervises_site(p_site_id),
    false
  )
$$;

create function public.staff_sees_officer(p_officer_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (public.is_active_user() and public.auth_role() = 'admin') or public.supervises_officer(p_officer_id),
    false
  )
$$;

do $$
declare
  f text;
begin
  foreach f in array array[
    'try_uuid(text)', 'supervises_shift(uuid)', 'supervises_incident(uuid)', 'supervises_dar(uuid)',
    'supervises_timesheet_entry(uuid)', 'supervises_post_order(uuid)', 'supervises_client(uuid)',
    'staff_sees_site(uuid)', 'staff_sees_officer(uuid)'
  ] loop
    execute format('revoke execute on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
end;
$$;

-- Shorthand used below: admin = (select public.is_active_user()) and (select public.auth_role()) = 'admin'

-- ---------------------------------------------------------------------------
-- Sites, clients, assignments
-- ---------------------------------------------------------------------------

drop policy "sites: staff read all" on public.sites;
create policy "sites: admins all, supervisors theirs (read)"
  on public.sites for select to authenticated
  using (public.staff_sees_site(id));

drop policy "sites: staff update" on public.sites;
create policy "sites: admins all, supervisors theirs (update)"
  on public.sites for update to authenticated
  using (public.staff_sees_site(id))
  with check (public.staff_sees_site(id));

drop policy "clients: staff read all" on public.clients;
create policy "clients: admins all, supervisors clients of their sites (read)"
  on public.clients for select to authenticated
  using (
    ((select public.is_active_user()) and (select public.auth_role()) = 'admin')
    or public.supervises_client(id)
  );

drop policy "site_assignments: staff read all" on public.site_assignments;
create policy "site_assignments: admins all, supervisors their sites (read)"
  on public.site_assignments for select to authenticated
  using (public.staff_sees_site(site_id));

-- ---------------------------------------------------------------------------
-- Officer records
-- ---------------------------------------------------------------------------

drop policy "profiles: supervisors read officers" on public.profiles;
create policy "profiles: supervisors read officers at their sites"
  on public.profiles for select to authenticated
  using (role = 'officer' and public.supervises_officer(id));

drop policy "officer_details: staff read all" on public.officer_details;
create policy "officer_details: admins all, supervisors their officers (read)"
  on public.officer_details for select to authenticated
  using (public.staff_sees_officer(user_id));

drop policy "qualifications: staff read all" on public.qualifications;
create policy "qualifications: admins all, supervisors their officers (read)"
  on public.qualifications for select to authenticated
  using (public.staff_sees_officer(user_id));

drop policy "officer_welfare_settings: staff read" on public.officer_welfare_settings;
create policy "officer_welfare_settings: admins all, supervisors their officers (read)"
  on public.officer_welfare_settings for select to authenticated
  using (public.staff_sees_officer(officer_id));

drop policy "licenses: staff read all files" on storage.objects;
create policy "licenses: admins all, supervisors their officers (read)"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'licenses'
    and public.staff_sees_officer(public.try_uuid((storage.foldername(name))[1]))
  );

-- ---------------------------------------------------------------------------
-- Shifts and attendance
-- ---------------------------------------------------------------------------

drop policy "shifts: staff read all" on public.shifts;
create policy "shifts: admins all, supervisors their sites (read)"
  on public.shifts for select to authenticated
  using (public.staff_sees_site(site_id));

drop policy "shifts: staff create" on public.shifts;
create policy "shifts: admins all, supervisors their sites (create)"
  on public.shifts for insert to authenticated
  with check (public.staff_sees_site(site_id));

drop policy "shifts: staff update" on public.shifts;
create policy "shifts: admins all, supervisors their sites (update)"
  on public.shifts for update to authenticated
  using (public.staff_sees_site(site_id))
  with check (public.staff_sees_site(site_id));

drop policy "attendance_events: staff read all" on public.attendance_events;
create policy "attendance_events: admins all, supervisors their sites (read)"
  on public.attendance_events for select to authenticated
  using (
    ((select public.is_active_user()) and (select public.auth_role()) = 'admin')
    or public.supervises_shift(shift_id)
  );

-- ---------------------------------------------------------------------------
-- Timesheets
-- ---------------------------------------------------------------------------

drop policy "timesheet_entries: staff read all" on public.timesheet_entries;
create policy "timesheet_entries: admins all, supervisors their sites (read)"
  on public.timesheet_entries for select to authenticated
  using (public.staff_sees_site(site_id));

drop policy "timesheet_corrections: staff read all" on public.timesheet_corrections;
create policy "timesheet_corrections: admins all, supervisors their sites (read)"
  on public.timesheet_corrections for select to authenticated
  using (
    ((select public.is_active_user()) and (select public.auth_role()) = 'admin')
    or public.supervises_timesheet_entry(entry_id)
  );

-- ---------------------------------------------------------------------------
-- Incidents
-- ---------------------------------------------------------------------------

drop policy "incidents: staff read all" on public.incidents;
create policy "incidents: admins all, supervisors their sites (read)"
  on public.incidents for select to authenticated
  using (public.staff_sees_site(site_id));

drop policy "incident_photos: staff read all" on public.incident_photos;
create policy "incident_photos: admins all, supervisors their sites (read)"
  on public.incident_photos for select to authenticated
  using (
    ((select public.is_active_user()) and (select public.auth_role()) = 'admin')
    or public.supervises_incident(incident_id)
  );

drop policy "incident_status_history: staff read all" on public.incident_status_history;
create policy "incident_status_history: admins all, supervisors their sites (read)"
  on public.incident_status_history for select to authenticated
  using (
    ((select public.is_active_user()) and (select public.auth_role()) = 'admin')
    or public.supervises_incident(incident_id)
  );

-- Path: <officer_id>/<incident_id>/<file>
drop policy "incident-photos: staff read all" on storage.objects;
create policy "incident-photos: admins all, supervisors their sites (read)"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'incident-photos'
    and (
      ((select public.is_active_user()) and (select public.auth_role()) = 'admin')
      or public.supervises_incident(public.try_uuid((storage.foldername(name))[2]))
    )
  );

-- ---------------------------------------------------------------------------
-- Daily activity reports
-- ---------------------------------------------------------------------------

drop policy "daily_activity_reports: staff read all" on public.daily_activity_reports;
create policy "daily_activity_reports: admins all, supervisors their sites (read)"
  on public.daily_activity_reports for select to authenticated
  using (
    ((select public.is_active_user()) and (select public.auth_role()) = 'admin')
    or public.supervises_shift(shift_id)
  );

drop policy "dar_entries: staff read all" on public.dar_entries;
create policy "dar_entries: admins all, supervisors their sites (read)"
  on public.dar_entries for select to authenticated
  using (
    ((select public.is_active_user()) and (select public.auth_role()) = 'admin')
    or public.supervises_dar(report_id)
  );

-- Path: <officer_id>/<report_id>/<file>
drop policy "dar-photos: staff read all" on storage.objects;
create policy "dar-photos: admins all, supervisors their sites (read)"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'dar-photos'
    and (
      ((select public.is_active_user()) and (select public.auth_role()) = 'admin')
      or public.supervises_dar(public.try_uuid((storage.foldername(name))[2]))
    )
  );

-- ---------------------------------------------------------------------------
-- Post orders
-- ---------------------------------------------------------------------------

drop policy "post_orders: staff read all" on public.post_orders;
create policy "post_orders: admins all, supervisors their sites (read)"
  on public.post_orders for select to authenticated
  using (public.staff_sees_site(site_id));

drop policy "post_orders: staff create" on public.post_orders;
create policy "post_orders: admins all, supervisors their sites (create)"
  on public.post_orders for insert to authenticated
  with check (public.staff_sees_site(site_id));

drop policy "post_orders: staff update" on public.post_orders;
create policy "post_orders: admins all, supervisors their sites (update)"
  on public.post_orders for update to authenticated
  using (public.staff_sees_site(site_id))
  with check (public.staff_sees_site(site_id));

drop policy "post_order_versions: staff read all" on public.post_order_versions;
create policy "post_order_versions: admins all, supervisors their sites (read)"
  on public.post_order_versions for select to authenticated
  using (
    ((select public.is_active_user()) and (select public.auth_role()) = 'admin')
    or public.supervises_post_order(post_order_id)
  );

drop policy "post_order_acknowledgements: staff read all" on public.post_order_acknowledgements;
create policy "post_order_acknowledgements: admins all, supervisors their sites (read)"
  on public.post_order_acknowledgements for select to authenticated
  using (
    ((select public.is_active_user()) and (select public.auth_role()) = 'admin')
    or public.supervises_post_order(post_order_id)
  );

-- ---------------------------------------------------------------------------
-- Security-definer functions: check the scope themselves
-- ---------------------------------------------------------------------------

create or replace function public.review_incident(
  p_incident_id uuid,
  p_status public.incident_status,
  p_notes text default null
)
returns public.incidents
language plpgsql
security definer
set search_path = ''
as $$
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
  -- Supervisors: only incidents at their sites (others look like "not found").
  if not found or not public.staff_sees_site(v_incident.site_id) then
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
$$;

-- Phase 21b body (lock protocol) + supervisor scope.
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
  -- Supervisors: only entries at their sites (others look like "not found").
  if not found or not public.staff_sees_site(v_entry.site_id) then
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

-- Phase 21b body (lock protocol) + supervisor scope.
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
  -- in a locked period, clocked in without a clock-out (correct it first), or
  -- (supervisors) at a site that isn't theirs.
  update public.timesheet_entries t
     set status = 'approved', approved_by = v_uid, approved_at = now()
   where t.id = any(p_entry_ids)
     and t.status = 'pending'
     and t.officer_id <> v_uid
     and not (t.clock_in_at is not null and t.clock_out_at is null)
     and not public.is_locked_date(t.work_date)
     and public.staff_sees_site(t.site_id);
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

create or replace function public.shift_handover(p_shift_id uuid)
returns table(entry_id uuid, note text, noted_at timestamptz, officer_name text, from_shift_id uuid)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_shift public.shifts;
begin
  if v_uid is null or not public.is_active_user() then
    raise exception 'Not allowed' using errcode = '42501';
  end if;

  select * into v_shift from public.shifts where id = p_shift_id;
  -- Your own shift, or (staff) a shift at a site you can see.
  if not found or (v_shift.officer_id <> v_uid and not public.staff_sees_site(v_shift.site_id)) then
    raise exception 'Shift not found' using errcode = '42501';
  end if;

  -- Notes left at this site by other shifts, from a day before this shift
  -- starts until it ends.
  return query
    select e.id, e.description, e.occurred_at, p.full_name, r.shift_id
      from public.dar_entries e
      join public.daily_activity_reports r on r.id = e.report_id
      join public.shifts s on s.id = r.shift_id
      left join public.profiles p on p.id = e.officer_id
     where e.type = 'handover'
       and s.site_id = v_shift.site_id
       and r.shift_id <> v_shift.id
       and e.occurred_at >= v_shift.starts_at - interval '24 hours'
       and e.occurred_at <= least(now(), v_shift.ends_at)
     order by e.occurred_at desc
     limit 5;
end;
$$;

create or replace function public.create_group_conversation(
  p_name text,
  p_member_ids uuid[] default '{}'::uuid[],
  p_site_id uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_name text := btrim(coalesce(p_name, ''));
  v_id uuid;
  v_members uuid[];
  v_added uuid[];
  v_creator text;
begin
  if not public.is_staff() then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  if char_length(v_name) not between 1 and 100 then
    raise exception 'Give the group a name (up to 100 characters)' using errcode = '22023';
  end if;
  -- Site groups: supervisors only for their own sites.
  if p_site_id is not null and (
    not exists (select 1 from public.sites where id = p_site_id)
    or not public.staff_sees_site(p_site_id)
  ) then
    raise exception 'Site not found' using errcode = 'P0001';
  end if;

  insert into public.conversations (type, name, site_id, created_by)
  values ('group', v_name, p_site_id, v_uid)
  returning id into v_id;

  v_members := array[v_uid] || coalesce(p_member_ids, '{}');
  if p_site_id is not null then
    v_members := v_members || array(
      select a.officer_id from public.site_assignments a where a.site_id = p_site_id
    );
  end if;
  v_added := public.add_members_internal(v_id, v_members, v_uid);

  select coalesce(nullif(btrim(full_name), ''), 'Someone') into v_creator
    from public.profiles where id = v_uid;
  perform public.notify_users(
    array_remove(v_added, v_uid), 'message', v_name, v_creator || ' added you to this group',
    jsonb_build_object('conversation_id', v_id), 'conversation-added:' || v_id
  );
  return v_id;
end;
$$;
