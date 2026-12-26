-- Phase 24b: client portal.
--
-- Clients (the companies whose sites Deltacon guards) get a web login that
-- shows what is happening at THEIR sites, and nothing else:
--   * coverage: who is on duty, on time / late / missed, upcoming shifts
--   * incident reports, only once approved by staff
--   * daily activity logs (handover notes stay internal)
--   * post orders (site instructions) and which officers acknowledged them
--   * hours of coverage per site per month
-- Officers appear by full name only (no phone, email or other details).
--
-- How it is kept separate:
--   * client_users links a login (profiles.role = 'client') to ONE client.
--   * is_active_user() is now false for clients, so every existing RLS policy
--     and staff/officer function refuses them: they can't read any table.
--   * Clients read only through the portal_* functions below (security
--     definer), which start from portal_client_id() and return only that
--     client's sites, and only the columns listed here.
--   * Photos: a storage policy lets a client read an incident photo of an
--     APPROVED incident, or a non-handover activity photo, at their sites.
--   * Staff and client accounts never turn into each other (guard trigger):
--     only link_client_user() makes a client, and only from a fresh invite.
--   * Password only (decided 2026-12-25): no MFA for clients. auth_role()
--     answers NULL for them (no MFA and not an officer), which grants nothing.

-- ---------------------------------------------------------------------------
-- 1. JWT: the hook passes the client role through
-- ---------------------------------------------------------------------------

create or replace function public.custom_access_token_hook(event jsonb)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  claims jsonb := coalesce(event -> 'claims', '{}'::jsonb);
  app_meta jsonb;
  meta_role text;
  meta_status text;
begin
  select u.raw_app_meta_data
    into app_meta
    from auth.users as u
   where u.id = (event ->> 'user_id')::uuid;

  meta_role := app_meta ->> 'role';
  meta_status := app_meta ->> 'employment_status';

  -- Only known values reach the token. Anything else is dropped, which
  -- auth_role() / is_active_user() treat as "no access".
  if meta_role in ('admin', 'supervisor', 'officer', 'client') then
    claims := jsonb_set(claims, '{user_role}', to_jsonb(meta_role));
  else
    claims := claims - 'user_role';
  end if;

  if meta_status in ('active', 'suspended', 'terminated') then
    claims := jsonb_set(claims, '{employment_status}', to_jsonb(meta_status));
  else
    claims := claims - 'employment_status';
  end if;

  return jsonb_set(event, '{claims}', claims);
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Clients are never "active users" of the staff/officer API
-- ---------------------------------------------------------------------------

create or replace function public.is_active_user()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    auth.jwt() ->> 'employment_status' = 'active'
    and coalesce(auth.jwt() ->> 'user_role', '') <> 'client'
    and exists (
      select 1 from public.profiles p
       where p.id = auth.uid() and p.employment_status = 'active' and p.role <> 'client'
    ),
    false
  )
$$;

comment on function public.is_active_user() is
  'True when the JWT and the live profile both say active, for staff and officers. Always false for client logins (phase 24b): they use the portal_* functions only.';

-- ---------------------------------------------------------------------------
-- 3. client_users
-- ---------------------------------------------------------------------------

create table public.client_users (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  -- restrict: a client with portal logins can't be deleted by accident.
  client_id uuid not null references public.clients (id) on delete restrict,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now()
);

comment on table public.client_users is
  'Client portal logins: each links one profile (role client) to one client. Written only by link_client_user().';

create index client_users_client_id_idx on public.client_users (client_id);

alter table public.client_users enable row level security;
revoke all on public.client_users from anon, authenticated;
grant select on public.client_users to authenticated;
grant all on public.client_users to service_role;

create policy "client_users: admins read"
  on public.client_users for select to authenticated
  using ((select public.is_active_user()) and (select public.auth_role()) = 'admin');

-- ---------------------------------------------------------------------------
-- 4. Staff and client accounts never turn into each other
-- ---------------------------------------------------------------------------

create function public.profiles_guard_client_role()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (tg_op = 'INSERT' and new.role = 'client')
     or (tg_op = 'UPDATE' and (new.role = 'client') is distinct from (old.role = 'client'))
  then
    if coalesce(current_setting('deltaguard.linking_client_user', true), '') <> 'on' then
      raise exception 'Client logins and staff accounts are separate: invite a new account instead'
        using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

revoke execute on function public.profiles_guard_client_role() from public, anon, authenticated;

create trigger profiles_guard_client_role
  before insert or update of role on public.profiles
  for each row execute function public.profiles_guard_client_role();

-- Audit: linking logs client_access_granted instead of a (scary) role change.
create or replace function public.audit_profiles()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.role is distinct from old.role
     and coalesce(current_setting('deltaguard.linking_client_user', true), '') <> 'on'
  then
    perform public.audit('role_changed', 'user', new.id::text,
      jsonb_build_object('from', old.role, 'to', new.role, 'name', new.full_name));
  end if;
  if new.employment_status is distinct from old.employment_status then
    perform public.audit(
      case new.employment_status when 'terminated' then 'user_terminated'
                                 when 'suspended' then 'user_suspended'
                                 else 'user_reactivated' end,
      'user', new.id::text,
      jsonb_build_object('from', old.employment_status, 'to', new.employment_status, 'name', new.full_name));
  end if;
  return null;
end;
$$;

alter table public.audit_log drop constraint audit_log_action_check;
alter table public.audit_log add constraint audit_log_action_check check (action in (
  'login', 'mfa_verified', 'user_invited', 'role_changed', 'user_suspended', 'user_terminated',
  'user_reactivated', 'device_registered', 'device_reset', 'device_deleted', 'timesheet_corrected',
  'pay_period_locked', 'form_approved', 'form_returned', 'payroll_export', 'bulk_download',
  'report_export', 'welfare_paused', 'welfare_resumed', 'welfare_setting_changed', 'upload_rejected',
  'client_access_granted'
));

/**
 * Admin: turns a JUST-INVITED account into a portal login for one client.
 * Refused for anyone with history (an old account, a phone, sites, shifts or a
 * past sign-in), so staff can never be turned into a client.
 */
create function public.link_client_user(p_user_id uuid, p_client_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_profile public.profiles;
  v_client text;
begin
  if not public.is_active_user() or public.auth_role() is distinct from 'admin' then
    raise exception 'Not allowed' using errcode = '42501';
  end if;

  select name into v_client from public.clients where id = p_client_id;
  if v_client is null then
    raise exception 'Client not found' using errcode = 'P0002';
  end if;

  select * into v_profile from public.profiles where id = p_user_id for update;
  if v_profile.id is null then
    raise exception 'User not found' using errcode = 'P0002';
  end if;
  if exists (select 1 from public.client_users where user_id = p_user_id) then
    raise exception 'This person already has portal access' using errcode = 'P0001';
  end if;
  if v_profile.role <> 'officer'
     or v_profile.created_at < now() - interval '1 hour'
     or exists (select 1 from auth.users u where u.id = p_user_id and u.last_sign_in_at is not null)
     or exists (select 1 from public.user_devices d where d.user_id = p_user_id)
     or exists (select 1 from public.site_assignments a where a.officer_id = p_user_id)
     or exists (select 1 from public.shifts s where s.officer_id = p_user_id)
  then
    raise exception 'Only a newly invited account can become a client login'
      using errcode = '22023';
  end if;

  perform set_config('deltaguard.linking_client_user', 'on', true);
  update public.profiles set role = 'client' where id = p_user_id;
  perform set_config('deltaguard.linking_client_user', '', true);

  insert into public.client_users (user_id, client_id, created_by)
  values (p_user_id, p_client_id, auth.uid());

  perform public.audit('client_access_granted', 'user', p_user_id::text,
    jsonb_build_object('client_id', p_client_id, 'client', v_client, 'name', v_profile.full_name));
end;
$$;

revoke execute on function public.link_client_user(uuid, uuid) from public, anon;
grant execute on function public.link_client_user(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 5. Who is the portal caller
-- ---------------------------------------------------------------------------

/** The client the caller may see, or NULL (not an active, linked client login). */
create function public.portal_client_id()
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select cu.client_id
    from public.client_users cu
    join public.profiles p on p.id = cu.user_id
   where cu.user_id = auth.uid()
     and p.role = 'client'
     and p.employment_status = 'active'
     and auth.jwt() ->> 'user_role' = 'client'
     and auth.jwt() ->> 'employment_status' = 'active'
$$;

comment on function public.portal_client_id() is
  'The client whose data the caller may see in the portal (active, linked client login), else NULL.';

/** portal_client_id(), or an error: the first line of every portal function. */
create function public.portal_require_client()
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_client uuid := public.portal_client_id();
begin
  if v_client is null then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  return v_client;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Portal reads
-- ---------------------------------------------------------------------------

create function public.portal_me()
returns table (
  client_id uuid,
  client_name text,
  full_name text,
  email text,
  company_time_zone text
)
language sql
stable
security definer
set search_path = ''
as $$
  select c.id, c.name, p.full_name, u.email::text,
         coalesce((select st.time_zone from public.settings st where st.id), 'UTC')
    from public.clients c
    join public.profiles p on p.id = auth.uid()
    join auth.users u on u.id = auth.uid()
   where c.id = public.portal_client_id()
$$;

create function public.portal_sites()
returns table (
  id uuid,
  name text,
  address text,
  time_zone text,
  active boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_client uuid := public.portal_require_client();
begin
  return query
    select s.id, s.name, s.address, public.site_time_zone(s.id), s.active
      from public.sites s
     where s.client_id = v_client
     order by s.active desc, s.name;
end;
$$;

/** Shifts at the client's sites that overlap [p_from, p_to) (at most 62 days). Cancelled ones are left out. */
create function public.portal_shifts(p_from timestamptz, p_to timestamptz, p_site_id uuid default null)
returns table (
  id uuid,
  site_id uuid,
  site_name text,
  site_time_zone text,
  officer_name text,
  starts_at timestamptz,
  ends_at timestamptz,
  status text,
  clock_in_at timestamptz,
  clock_out_at timestamptz,
  arrived_late boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_client uuid := public.portal_require_client();
begin
  if p_from is null or p_to is null or p_to <= p_from or p_to - p_from > interval '62 days' then
    raise exception 'Choose a period of up to 62 days' using errcode = '22023';
  end if;
  return query
    select sh.id, s.id, s.name, public.site_time_zone(s.id),
           coalesce(nullif(btrim(p.full_name), ''), 'Officer'),
           sh.starts_at, sh.ends_at, sh.status::text,
           ci.at, co.at,
           coalesce('late' = any (ci.flags), false)
      from public.shifts sh
      join public.sites s on s.id = sh.site_id
      join public.profiles p on p.id = sh.officer_id
      left join lateral (
        -- Queued (offline) events count at the phone's time.
        select case when 'delayed' = any (e.flags) and e.device_time is not null
                    then e.device_time else e.recorded_at end as at,
               e.flags
          from public.attendance_events e
         where e.shift_id = sh.id and e.type = 'clock_in' and e.accepted
         order by e.recorded_at limit 1
      ) ci on true
      left join lateral (
        -- Queued (offline) events count at the phone's time.
        select case when 'delayed' = any (e.flags) and e.device_time is not null
                    then e.device_time else e.recorded_at end as at,
               e.flags
          from public.attendance_events e
         where e.shift_id = sh.id and e.type = 'clock_out' and e.accepted
         order by e.recorded_at limit 1
      ) co on true
     where s.client_id = v_client
       and (p_site_id is null or s.id = p_site_id)
       and sh.status <> 'cancelled'
       and sh.starts_at < p_to
       and sh.ends_at > p_from
     order by sh.starts_at, s.name;
end;
$$;

/** Approved incidents at the client's sites that occurred in [p_from, p_to) (at most ~13 months). */
create function public.portal_incidents(p_from timestamptz, p_to timestamptz, p_site_id uuid default null)
returns table (
  id uuid,
  site_id uuid,
  site_name text,
  site_time_zone text,
  occurred_at timestamptz,
  category text,
  severity text,
  police_called boolean,
  summary text,
  photo_count integer,
  approved_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_client uuid := public.portal_require_client();
begin
  if p_from is null or p_to is null or p_to <= p_from or p_to - p_from > interval '400 days' then
    raise exception 'Choose a period of up to a year' using errcode = '22023';
  end if;
  return query
    select i.id, s.id, s.name, public.site_time_zone(s.id), i.occurred_at, i.category,
           i.severity::text, i.police_called, left(i.description, 240),
           (select count(*)::integer from public.incident_photos ph where ph.incident_id = i.id),
           i.reviewed_at
      from public.incidents i
      join public.sites s on s.id = i.site_id
     where s.client_id = v_client
       and i.status = 'approved'
       and (p_site_id is null or s.id = p_site_id)
       and i.occurred_at >= p_from
       and i.occurred_at < p_to
     order by i.occurred_at desc;
end;
$$;

/** One approved incident at the client's sites (no rows otherwise). No reviewer notes, no officer contact details. */
create function public.portal_incident(p_id uuid)
returns table (
  id uuid,
  site_id uuid,
  site_name text,
  site_address text,
  site_time_zone text,
  occurred_at timestamptz,
  submitted_at timestamptz,
  approved_at timestamptz,
  category text,
  severity text,
  description text,
  people_involved text,
  police_called boolean,
  officer_name text,
  shift_starts_at timestamptz,
  shift_ends_at timestamptz,
  photos jsonb
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_client uuid := public.portal_require_client();
begin
  return query
    select i.id, s.id, s.name, s.address, public.site_time_zone(s.id), i.occurred_at,
           i.submitted_at, i.reviewed_at, i.category, i.severity::text, i.description,
           i.people_involved, i.police_called,
           coalesce(nullif(btrim(p.full_name), ''), 'Officer'),
           sh.starts_at, sh.ends_at,
           coalesce((
             select jsonb_agg(jsonb_build_object('path', ph.storage_path, 'caption', ph.caption)
                              order by ph.created_at)
               from public.incident_photos ph where ph.incident_id = i.id
           ), '[]'::jsonb)
      from public.incidents i
      join public.sites s on s.id = i.site_id
      join public.profiles p on p.id = i.officer_id
      left join public.shifts sh on sh.id = i.shift_id
     where i.id = p_id
       and s.client_id = v_client
       and i.status = 'approved';
end;
$$;

/** Activity reports (one per shift) at the client's sites for shifts starting in [p_from, p_to). */
create function public.portal_activity_reports(p_from timestamptz, p_to timestamptz, p_site_id uuid default null)
returns table (
  id uuid,
  site_id uuid,
  site_name text,
  site_time_zone text,
  officer_name text,
  shift_starts_at timestamptz,
  shift_ends_at timestamptz,
  entry_count integer,
  photo_count integer,
  last_entry_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_client uuid := public.portal_require_client();
begin
  if p_from is null or p_to is null or p_to <= p_from or p_to - p_from > interval '400 days' then
    raise exception 'Choose a period of up to a year' using errcode = '22023';
  end if;
  return query
    select r.id, s.id, s.name, public.site_time_zone(s.id),
           coalesce(nullif(btrim(p.full_name), ''), 'Officer'),
           sh.starts_at, sh.ends_at,
           coalesce(x.entries, 0), coalesce(x.photos, 0), x.last_at
      from public.daily_activity_reports r
      join public.shifts sh on sh.id = r.shift_id
      join public.sites s on s.id = sh.site_id
      join public.profiles p on p.id = r.officer_id
      left join lateral (
        select count(*)::integer as entries,
               count(e.photo_path)::integer as photos,
               max(e.occurred_at) as last_at
          from public.dar_entries e
         where e.report_id = r.id and e.type <> 'handover'
      ) x on true
     where s.client_id = v_client
       and (p_site_id is null or s.id = p_site_id)
       and sh.starts_at >= p_from
       and sh.starts_at < p_to
     order by sh.starts_at desc;
end;
$$;

/** One activity report's header (no rows if it isn't at the client's sites). */
create function public.portal_activity_report(p_id uuid)
returns table (
  id uuid,
  site_id uuid,
  site_name text,
  site_time_zone text,
  officer_name text,
  shift_starts_at timestamptz,
  shift_ends_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_client uuid := public.portal_require_client();
begin
  return query
    select r.id, s.id, s.name, public.site_time_zone(s.id),
           coalesce(nullif(btrim(p.full_name), ''), 'Officer'),
           sh.starts_at, sh.ends_at
      from public.daily_activity_reports r
      join public.shifts sh on sh.id = r.shift_id
      join public.sites s on s.id = sh.site_id
      join public.profiles p on p.id = r.officer_id
     where r.id = p_id
       and s.client_id = v_client;
end;
$$;

/** The entries of one activity report, oldest first. Handover notes stay internal. */
create function public.portal_activity_entries(p_report_id uuid)
returns table (
  id uuid,
  occurred_at timestamptz,
  type text,
  description text,
  photo_path text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_client uuid := public.portal_require_client();
begin
  return query
    select e.id, e.occurred_at, e.type::text, e.description, e.photo_path
      from public.dar_entries e
      join public.daily_activity_reports r on r.id = e.report_id
      join public.shifts sh on sh.id = r.shift_id
      join public.sites s on s.id = sh.site_id
     where e.report_id = p_report_id
       and s.client_id = v_client
       and e.type <> 'handover'
     order by e.occurred_at, e.created_at;
end;
$$;

/**
 * Current (not archived) post orders at the client's sites, with which of
 * the site's active officers acknowledged the current version.
 */
create function public.portal_post_orders(p_site_id uuid default null)
returns table (
  id uuid,
  site_id uuid,
  site_name text,
  title text,
  body text,
  version integer,
  published_at timestamptz,
  acknowledged jsonb,
  not_acknowledged jsonb
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_client uuid := public.portal_require_client();
begin
  return query
    select o.id, s.id, s.name, o.title, o.body, o.version, o.published_at,
           coalesce((
             select jsonb_agg(jsonb_build_object(
                      'name', coalesce(nullif(btrim(p.full_name), ''), 'Officer'),
                      'at', k.acknowledged_at) order by k.acknowledged_at)
               from public.site_assignments a
               join public.profiles p on p.id = a.officer_id
               join public.post_order_acknowledgements k
                 on k.post_order_id = o.id and k.version = o.version and k.officer_id = a.officer_id
              where a.site_id = s.id and p.role = 'officer' and p.employment_status = 'active'
           ), '[]'::jsonb),
           coalesce((
             select jsonb_agg(coalesce(nullif(btrim(p.full_name), ''), 'Officer') order by p.full_name)
               from public.site_assignments a
               join public.profiles p on p.id = a.officer_id
              where a.site_id = s.id and p.role = 'officer' and p.employment_status = 'active'
                and not exists (
                  select 1 from public.post_order_acknowledgements k
                   where k.post_order_id = o.id and k.version = o.version and k.officer_id = a.officer_id
                )
           ), '[]'::jsonb)
      from public.post_orders o
      join public.sites s on s.id = o.site_id
     where s.client_id = v_client
       and o.archived_at is null
       and (p_site_id is null or s.id = p_site_id)
     order by s.name, o.title;
end;
$$;

/**
 * Coverage hours per site per month, by work date, for [p_from, p_to] (at most
 * ~13 months). Approved = checked by Deltacon; pending = still being checked.
 */
create function public.portal_hours(p_from date, p_to date)
returns table (
  site_id uuid,
  site_name text,
  month date,
  approved_minutes bigint,
  pending_minutes bigint,
  shifts_worked integer,
  shifts_missed integer
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_client uuid := public.portal_require_client();
begin
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 400 then
    raise exception 'Choose a period of up to a year' using errcode = '22023';
  end if;
  return query
    select s.id, s.name, date_trunc('month', t.work_date)::date,
           coalesce(sum(t.worked_minutes) filter (where t.status = 'approved'), 0)::bigint,
           coalesce(sum(t.worked_minutes) filter (where t.status = 'pending'), 0)::bigint,
           (count(*) filter (where t.clock_in_at is not null))::integer,
           (count(*) filter (where sh.status = 'missed'))::integer
      from public.timesheet_entries t
      join public.sites s on s.id = t.site_id
      join public.shifts sh on sh.id = t.shift_id
     where s.client_id = v_client
       and t.work_date between p_from and p_to
     group by s.id, s.name, date_trunc('month', t.work_date)
     order by 3 desc, s.name;
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. Photos
-- ---------------------------------------------------------------------------

/** A client may read this file: a photo of an approved incident, or a non-handover activity photo, at their sites. */
create function public.portal_can_read_file(p_bucket text, p_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    public.portal_client_id() is not null and (
      (p_bucket = 'incident-photos' and exists (
        select 1 from public.incident_photos ph
          join public.incidents i on i.id = ph.incident_id
          join public.sites s on s.id = i.site_id
         where ph.storage_path = p_name
           and i.status = 'approved'
           and s.client_id = public.portal_client_id()
      ))
      or (p_bucket = 'dar-photos' and exists (
        select 1 from public.dar_entries e
          join public.daily_activity_reports r on r.id = e.report_id
          join public.shifts sh on sh.id = r.shift_id
          join public.sites s on s.id = sh.site_id
         where e.photo_path = p_name
           and e.type <> 'handover'
           and s.client_id = public.portal_client_id()
      ))
    ),
    false
  )
$$;

create policy "portal: clients read photos from their sites"
  on storage.objects for select to authenticated
  using (
    bucket_id in ('incident-photos', 'dar-photos')
    and public.portal_can_read_file(bucket_id, name)
  );

-- The restrictive "only verified files" policy also has to let clients through
-- (it used is_active_user(), which is false for them now).
create or replace function public.upload_is_clean(p_bucket text, p_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (public.is_active_user() or public.portal_client_id() is not null)
     and exists (select 1 from public.upload_checks c
                  where c.bucket_id = p_bucket and c.name = p_name and c.status = 'clean')
$$;

-- ---------------------------------------------------------------------------
-- 8. Grants
-- ---------------------------------------------------------------------------

revoke execute on function public.portal_client_id() from public, anon;
revoke execute on function public.portal_require_client() from public, anon, authenticated;
revoke execute on function public.portal_me() from public, anon;
revoke execute on function public.portal_sites() from public, anon;
revoke execute on function public.portal_shifts(timestamptz, timestamptz, uuid) from public, anon;
revoke execute on function public.portal_incidents(timestamptz, timestamptz, uuid) from public, anon;
revoke execute on function public.portal_incident(uuid) from public, anon;
revoke execute on function public.portal_activity_reports(timestamptz, timestamptz, uuid) from public, anon;
revoke execute on function public.portal_activity_report(uuid) from public, anon;
revoke execute on function public.portal_activity_entries(uuid) from public, anon;
revoke execute on function public.portal_post_orders(uuid) from public, anon;
revoke execute on function public.portal_hours(date, date) from public, anon;
revoke execute on function public.portal_can_read_file(text, text) from public, anon;

grant execute on function public.portal_client_id() to authenticated, service_role;
grant execute on function public.portal_me() to authenticated;
grant execute on function public.portal_sites() to authenticated;
grant execute on function public.portal_shifts(timestamptz, timestamptz, uuid) to authenticated;
grant execute on function public.portal_incidents(timestamptz, timestamptz, uuid) to authenticated;
grant execute on function public.portal_incident(uuid) to authenticated;
grant execute on function public.portal_activity_reports(timestamptz, timestamptz, uuid) to authenticated;
grant execute on function public.portal_activity_report(uuid) to authenticated;
grant execute on function public.portal_activity_entries(uuid) to authenticated;
grant execute on function public.portal_post_orders(uuid) to authenticated;
grant execute on function public.portal_hours(date, date) to authenticated;
grant execute on function public.portal_can_read_file(text, text) to authenticated;
