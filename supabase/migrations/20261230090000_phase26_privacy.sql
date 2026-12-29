-- Phase 26: privacy consent and the company's privacy switches.
--
--   user_consents              who agreed to which version of the privacy notice, and when.
--   settings.location_enabled  off (default): no location is stored anywhere; clock-in works
--                              without the on-site check; SOS goes out without a position.
--   settings.ai_enabled        off (default): no photo is sent to the AI (DG040). On: only for
--                              people who agreed to the privacy notice.
--   settings.retention_enabled off (default): nothing is deleted. On: LOCATION data older than
--                              retention_months is removed every night. Reports, photos and
--                              timesheets are never touched.
-- Changes to the switches are in the audit log (privacy_setting_changed).

-- ---------------------------------------------------------------------------
-- Switches
-- ---------------------------------------------------------------------------

alter table public.settings
  add column location_enabled boolean not null default false,
  add column ai_enabled boolean not null default false,
  add column retention_enabled boolean not null default false,
  add column retention_months integer not null default 12 check (retention_months between 1 and 120);

alter table public.audit_log drop constraint audit_log_action_check;
alter table public.audit_log add constraint audit_log_action_check check (action in (
  'login', 'mfa_verified', 'user_invited', 'role_changed', 'user_suspended', 'user_terminated',
  'user_reactivated', 'device_registered', 'device_reset', 'device_deleted', 'timesheet_corrected',
  'pay_period_locked', 'form_approved', 'form_returned', 'payroll_export', 'bulk_download',
  'report_export', 'welfare_paused', 'welfare_resumed', 'welfare_setting_changed', 'upload_rejected',
  'client_access_granted', 'password_reset_requested', 'password_changed', 'privacy_setting_changed'
));

create function public.audit_privacy_settings()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.audit('privacy_setting_changed', 'settings', 'company', jsonb_build_object(
    'location', new.location_enabled, 'ai', new.ai_enabled,
    'retention', new.retention_enabled, 'retention_months', new.retention_months
  ));
  return new;
end;
$$;
revoke execute on function public.audit_privacy_settings() from public, anon, authenticated;
create trigger settings_audit_privacy
  after update on public.settings
  for each row when (
    (old.location_enabled, old.ai_enabled, old.retention_enabled, old.retention_months)
    is distinct from
    (new.location_enabled, new.ai_enabled, new.retention_enabled, new.retention_months)
  )
  execute function public.audit_privacy_settings();

-- ---------------------------------------------------------------------------
-- Consent
-- ---------------------------------------------------------------------------

create table public.user_consents (
  -- No foreign key: the record outlives the account (like audit_log).
  user_id uuid not null,
  version text not null check (version ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  -- When they tapped "I agree" (the phone's time, if believable: it may have been offline).
  agreed_at timestamptz not null,
  recorded_at timestamptz not null default now(),
  primary key (user_id, version)
);
comment on table public.user_consents is
  'Who agreed to which version of the privacy notice (LEGAL_VERSION in packages/shared/src/legal.ts), and when. Written only by record_consent(); never changed.';

alter table public.user_consents enable row level security;
revoke all on public.user_consents from anon, authenticated;
grant select on public.user_consents to authenticated;
grant select on public.user_consents to service_role;

create policy "user_consents: own"
  on public.user_consents for select to authenticated
  using ((select public.is_active_user()) and user_id = (select auth.uid()));
create policy "user_consents: admins read"
  on public.user_consents for select to authenticated
  using ((select public.is_active_user()) and (select public.auth_role()) = 'admin');

/** The caller agrees to a version. Sending it again keeps the first record. */
create function public.record_consent(p_version text, p_agreed_at timestamptz default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not public.is_active_user() then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  if (select count(*) from public.user_consents where user_id = auth.uid()) >= 50 then
    raise exception 'Too many versions' using errcode = '22023';
  end if;
  insert into public.user_consents (user_id, version, agreed_at)
  values (auth.uid(), p_version,
          case when p_agreed_at between now() - interval '30 days' and now() then p_agreed_at else now() end)
  on conflict (user_id, version) do nothing;
end;
$$;
revoke execute on function public.record_consent(text, timestamptz) from public, anon;
grant execute on function public.record_consent(text, timestamptz) to authenticated;

-- ---------------------------------------------------------------------------
-- AI: checked before every request, before it is counted
-- ---------------------------------------------------------------------------

create or replace function public.photo_analysis_rate_limit(p_officer uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_officer is null then
    raise exception 'Officer required' using errcode = '22023';
  end if;
  if not (select ai_enabled from public.settings where id)
     or not exists (select 1 from public.user_consents where user_id = p_officer) then
    raise exception 'AI photo analysis is turned off' using errcode = 'DG040';
  end if;
  perform public.rate_limit_hit(p_officer, 'photo_analysis', null, null);
end;
$$;

-- ---------------------------------------------------------------------------
-- Location
-- ---------------------------------------------------------------------------

alter table public.attendance_events
  alter column latitude drop not null,
  alter column longitude drop not null,
  add constraint attendance_events_position_check check ((latitude is null) = (longitude is null));

-- As phase 14, plus the location switch.
create or replace function public.clock_event(
  p_shift_id uuid,
  p_type public.attendance_type,
  p_latitude double precision,
  p_longitude double precision,
  p_accuracy_m double precision,
  p_is_mock_location boolean,
  p_device_id text,
  p_device_time timestamptz default null,
  -- true: the phone was offline and is sending this later. p_device_time is
  -- then when it happened, and is what the time rules are checked against.
  p_queued boolean default false,
  -- Clock-out only: a note for the next officer at the site.
  p_handover_note text default null
)
returns public.attendance_events
language plpgsql
security definer -- writes attendance, shift status and reports, which officers can't do directly
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_now timestamptz := now(); -- server time; stored as recorded_at
  -- The time the time rules are checked against: server time, or for a
  -- queued event, the phone's time (bounded below).
  v_at timestamptz := now();
  v_shift public.shifts;
  v_site public.sites;
  v_settings public.settings;
  v_flags text[] := '{}';
  v_distance double precision;
  v_event public.attendance_events;
  v_note text := nullif(btrim(p_handover_note), '');
  v_report_id uuid;
begin
  -- Who is calling --------------------------------------------------------
  if v_uid is null or not public.is_active_user() then
    raise exception 'Not allowed' using errcode = '42501';
  end if;

  -- Location switched off by the company (phase 26): whatever the phone sent is
  -- dropped here, so nothing is stored and the on-site check doesn't run.
  select * into v_settings from public.settings where id;
  if not v_settings.location_enabled then
    p_latitude := null;
    p_longitude := null;
    p_accuracy_m := null;
    p_is_mock_location := false;
  end if;

  -- Inputs ----------------------------------------------------------------
  if v_settings.location_enabled and (p_latitude is null or p_longitude is null
     or p_latitude not between -90 and 90 or p_longitude not between -180 and 180) then
    raise exception 'A valid location is required to clock in or out' using errcode = '22023';
  end if;
  if p_accuracy_m is not null and p_accuracy_m < 0 then
    raise exception 'Invalid location accuracy' using errcode = '22023';
  end if;
  if p_device_id is null or char_length(p_device_id) not between 1 and 200 then
    raise exception 'Invalid device' using errcode = '22023';
  end if;
  if v_note is not null and p_type <> 'clock_out' then
    raise exception 'A handover note can only be left at clock-out' using errcode = '22023';
  end if;
  if char_length(v_note) > 2000 then
    raise exception 'The handover note is too long (2000 characters at most)' using errcode = '22023';
  end if;

  if coalesce(p_queued, false) then
    if p_device_time is null then
      raise exception 'A delayed clock event needs the time it happened' using errcode = '22023';
    end if;
    -- A phone clock running a few minutes fast is normal; more is not.
    if p_device_time > v_now + interval '5 minutes' then
      raise exception 'The time on this phone is wrong. Set it to automatic and try again'
        using errcode = '22023';
    end if;
    if p_device_time < v_now - interval '72 hours' then
      raise exception 'This clock event is more than 72 hours old. Ask your supervisor to correct your timesheet'
        using errcode = 'P0001';
    end if;
    v_at := least(p_device_time, v_now);
    v_flags := array_append(v_flags, 'delayed');
  end if;

  -- The shift must be the caller's. Locked so two taps can't race. -----
  select * into v_shift from public.shifts where id = p_shift_id for update;
  if not found or v_shift.officer_id <> v_uid then
    -- Same message whether it doesn't exist or isn't theirs.
    raise exception 'Shift not found' using errcode = '42501';
  end if;

  select * into v_site from public.sites where id = v_shift.site_id;

  -- Registered device: refuse, but keep a record of the attempt. --------
  if not exists (
    select 1 from public.user_devices d
     where d.user_id = v_uid and d.device_id = p_device_id and d.revoked_at is null
  ) then
    insert into public.attendance_events (
      shift_id, officer_id, type, recorded_at, device_time, latitude, longitude,
      accuracy_m, is_mock_location, device_id, flags, accepted
    ) values (
      v_shift.id, v_uid, p_type, v_now, p_device_time, round(p_latitude::numeric, 6),
      round(p_longitude::numeric, 6), round(p_accuracy_m::numeric, 1),
      coalesce(p_is_mock_location, false), p_device_id, array_append(v_flags, 'wrong_device'), false
    )
    returning * into v_event;
    return v_event;
  end if;

  -- Rules per event type --------------------------------------------------
  if v_shift.status in ('cancelled', 'completed') then
    raise exception 'This shift is %', v_shift.status using errcode = 'P0001';
  end if;

  if p_type = 'clock_in' then
    if exists (select 1 from public.attendance_events
                where shift_id = v_shift.id and type = 'clock_in' and accepted) then
      raise exception 'Already clocked in for this shift' using errcode = '23505';
    end if;
    if v_at < v_shift.starts_at - make_interval(mins => v_settings.early_clock_in_minutes) then
      raise exception 'Too early to clock in: you can clock in % minutes before the shift starts',
        v_settings.early_clock_in_minutes using errcode = 'P0001';
    end if;
    if v_at >= v_shift.ends_at then
      raise exception 'This shift has already ended' using errcode = 'P0001';
    end if;
    if public.post_orders_pending(v_shift.site_id, v_uid, v_at) > 0 then
      if not coalesce(p_queued, false) then
        raise exception 'Read and acknowledge the latest post orders for % before you clock in',
          v_site.name using errcode = 'DG001';
      end if;
      v_flags := array_append(v_flags, 'post_orders_unread');
    end if;
    if v_at > v_shift.starts_at + make_interval(mins => v_settings.late_grace_minutes) then
      v_flags := array_append(v_flags, 'late');
    end if;
  else
    if not exists (select 1 from public.attendance_events
                    where shift_id = v_shift.id and type = 'clock_in' and accepted) then
      raise exception 'You need to clock in before you can clock out' using errcode = 'P0001';
    end if;
    if exists (select 1 from public.attendance_events
                where shift_id = v_shift.id and type = 'clock_out' and accepted) then
      raise exception 'Already clocked out of this shift' using errcode = '23505';
    end if;
    if v_at < v_shift.ends_at then
      v_flags := array_append(v_flags, 'early_leave');
    end if;
  end if;

  -- Location checks ------------------------------------------------------
  if v_site.latitude is not null and v_site.longitude is not null then
    v_distance := public.distance_m(
      p_latitude, p_longitude, v_site.latitude::double precision, v_site.longitude::double precision
    );
  end if;

  -- Clock-in only on site (DG002). A fix "r m away, accurate to a m" may
  -- really be up to a m closer, so up to 50 m of the reported accuracy counts
  -- in the officer's favour (capped, or a vague fix would let anyone in).
  -- Clock-out is never refused: an officer who has left must still be able to
  -- end the shift; it is flagged instead.
  if p_type = 'clock_in' then
    if coalesce(p_is_mock_location, false) then
      raise exception 'Fake GPS is on for this phone. Turn off any mock location app and try again'
        using errcode = 'DG002';
    end if;
    if v_distance is not null
       and v_distance - least(coalesce(p_accuracy_m, 0), 50) > v_site.clock_in_radius_m then
      raise exception 'You are % m from %. You can clock in only within % m of the site',
        round(v_distance)::bigint, v_site.name, v_site.clock_in_radius_m
        using errcode = 'DG002';
    end if;
  end if;

  if v_distance > v_site.clock_in_radius_m then
    v_flags := array_append(v_flags, 'out_of_range');
  end if;
  if coalesce(p_is_mock_location, false) then
    v_flags := array_append(v_flags, 'mock_location');
  end if;
  if v_settings.location_enabled
     and (p_accuracy_m is null or p_accuracy_m > v_settings.low_accuracy_threshold_m) then
    v_flags := array_append(v_flags, 'low_accuracy');
  end if;

  -- Record it and move the shift along -----------------------------------
  insert into public.attendance_events (
    shift_id, officer_id, type, recorded_at, device_time, latitude, longitude, accuracy_m,
    distance_from_site_m, is_mock_location, device_id, flags, accepted
  ) values (
    v_shift.id, v_uid, p_type, v_now, p_device_time, round(p_latitude::numeric, 6),
    round(p_longitude::numeric, 6), round(p_accuracy_m::numeric, 1),
    round(v_distance::numeric, 1), coalesce(p_is_mock_location, false), p_device_id, v_flags, true
  )
  returning * into v_event;

  update public.shifts
     set status = case when p_type = 'clock_in' then 'in_progress' else 'completed' end::public.shift_status
   where id = v_shift.id;

  -- The shift's daily activity report (normally created at clock-in).
  insert into public.daily_activity_reports (shift_id, officer_id)
  values (v_shift.id, v_uid)
  on conflict (shift_id) do nothing;

  if v_note is not null then
    select id into v_report_id from public.daily_activity_reports where shift_id = v_shift.id;
    insert into public.dar_entries (report_id, officer_id, occurred_at, type, description)
    values (v_report_id, v_uid, v_at, 'handover', v_note);
  end if;

  return v_event;
end;
$$;

-- As phase 12, plus the location switch.
create or replace function public.raise_sos(
  p_id uuid,
  p_latitude double precision default null,
  p_longitude double precision default null,
  p_accuracy_m double precision default null,
  p_triggered_at timestamptz default null
)
returns public.sos_alerts
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_existing public.sos_alerts;
  v_me public.profiles;
  v_shift public.shifts;
  v_site_id uuid;
  v_site_name text;
  v_at timestamptz := now();
  v_alert public.sos_alerts;
begin
  if not public.is_active_user() or v_uid is null then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  if p_id is null then
    raise exception 'An alert id is required' using errcode = '22023';
  end if;
  if (p_latitude is null) <> (p_longitude is null)
     or p_latitude not between -90 and 90 or p_longitude not between -180 and 180 then
    raise exception 'Invalid location' using errcode = '22023';
  end if;

  -- Location switched off by the company (phase 26): the alert goes out without it.
  if not (select location_enabled from public.settings where id) then
    p_latitude := null;
    p_longitude := null;
    p_accuracy_m := null;
  end if;

  -- A retry, or an alert that is already open: return it.
  select * into v_existing from public.sos_alerts where id = p_id;
  if v_existing.id is not null then
    if v_existing.officer_id <> v_uid then
      raise exception 'Not allowed' using errcode = '42501';
    end if;
    return v_existing;
  end if;
  select * into v_existing from public.sos_alerts
   where officer_id = v_uid and status in ('active', 'acknowledged')
   order by created_at desc limit 1;
  if v_existing.id is not null then
    return v_existing;
  end if;

  select * into v_me from public.profiles where id = v_uid;

  -- The shift they are on (or about to start / just finished).
  select * into v_shift from public.shifts s
   where s.officer_id = v_uid
     and s.status <> 'cancelled'
     and now() between s.starts_at - interval '1 hour' and s.ends_at + interval '1 hour'
   order by (s.status = 'in_progress') desc, abs(extract(epoch from (s.starts_at - now())))
   limit 1;
  v_site_id := v_shift.site_id;
  if v_site_id is null then
    -- No shift: their only assigned site, if they have exactly one.
    select min(a.site_id::text)::uuid into v_site_id from public.site_assignments a
     where a.officer_id = v_uid having count(*) = 1;
  end if;
  select name into v_site_name from public.sites where id = v_site_id;

  -- The phone's time, if believable (offline retries arrive later).
  if p_triggered_at is not null
     and p_triggered_at between now() - interval '24 hours' and now() + interval '5 minutes' then
    v_at := least(p_triggered_at, now());
  end if;

  insert into public.sos_alerts (
    id, officer_id, officer_name, officer_phone, site_id, site_name, shift_id,
    latitude, longitude, accuracy_m, location_at, triggered_at, next_escalation_at
  ) values (
    p_id, v_uid, coalesce(nullif(btrim(v_me.full_name), ''), 'Unnamed officer'),
    public.e164_or_null(v_me.phone), v_site_id, v_site_name, v_shift.id,
    p_latitude, p_longitude, case when p_accuracy_m >= 0 then p_accuracy_m end,
    case when p_latitude is not null then v_at end, v_at, now()
  )
  returning * into v_alert;

  if p_latitude is not null then
    insert into public.sos_locations (alert_id, latitude, longitude, accuracy_m, recorded_at)
    values (p_id, p_latitude, p_longitude, case when p_accuracy_m >= 0 then p_accuracy_m end, v_at);
  end if;

  insert into public.sos_events (alert_id, type, actor_id, actor_name, data)
  values (p_id, 'triggered', v_uid, v_alert.officer_name, jsonb_build_object(
    'triggered_at', v_at,
    'latitude', p_latitude, 'longitude', p_longitude, 'accuracy_m', p_accuracy_m,
    'site', v_site_name, 'shift_id', v_shift.id
  ));

  perform public.sos_run_dispatch(p_id);
  select * into v_alert from public.sos_alerts where id = p_id;
  return v_alert;
end;
$$;

create or replace function public.sos_location_update(
  p_alert_id uuid,
  p_latitude double precision,
  p_longitude double precision,
  p_accuracy_m double precision default null,
  p_recorded_at timestamptz default null
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_alert public.sos_alerts;
  v_at timestamptz := least(coalesce(p_recorded_at, now()), now());
begin
  select * into v_alert from public.sos_alerts where id = p_alert_id for update;
  if not public.is_active_user() or v_alert.id is null or v_alert.officer_id <> auth.uid() then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  if v_alert.status not in ('active', 'acknowledged')
     or not (select location_enabled from public.settings where id) then
    return false;
  end if;
  if p_latitude is null or p_longitude is null
     or p_latitude not between -90 and 90 or p_longitude not between -180 and 180 then
    raise exception 'Invalid location' using errcode = '22023';
  end if;
  if exists (
    select 1 from public.sos_locations l
     where l.alert_id = p_alert_id and l.received_at > now() - interval '10 seconds'
  ) then
    return false;
  end if;

  insert into public.sos_locations (alert_id, latitude, longitude, accuracy_m, recorded_at)
  values (p_alert_id, p_latitude, p_longitude, case when p_accuracy_m >= 0 then p_accuracy_m end, v_at);
  update public.sos_alerts
     set latitude = p_latitude, longitude = p_longitude,
         accuracy_m = case when p_accuracy_m >= 0 then p_accuracy_m end,
         location_at = v_at
   where id = p_alert_id;
  return true;
end;
$$;

-- As phase 23a, but a clock-in without a position must not empty the whole text.
create or replace function public.welfare_escalate(p_check welfare_checks, p_now timestamp with time zone, p_reason text)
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
         when v_in.latitude is null then ''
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
    'clock_in_location', case when v_in.latitude is not null
      then jsonb_build_object('latitude', v_in.latitude, 'longitude', v_in.longitude, 'accuracy_m', v_in.accuracy_m)
    end
  ));
  return v_sms;
end;
$function$;

-- As phase 24b, plus ai_assisted for each photo (the portal shows the AI label).
create or replace function public.portal_incident(p_id uuid)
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
             select jsonb_agg(jsonb_build_object('path', ph.storage_path, 'caption', ph.caption,
                                                'ai_assisted', ph.ai_assisted)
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

-- ---------------------------------------------------------------------------
-- Retention
-- ---------------------------------------------------------------------------

/** Removes location data older than settings.retention_months, if switched on. Open alerts are skipped. */
create function public.purge_old_locations()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_settings public.settings;
  v_before timestamptz;
begin
  select * into v_settings from public.settings where id;
  if not v_settings.retention_enabled then
    return;
  end if;
  v_before := now() - make_interval(months => v_settings.retention_months);

  update public.attendance_events set latitude = null, longitude = null
   where recorded_at < v_before and latitude is not null;

  delete from public.sos_locations l using public.sos_alerts a
   where a.id = l.alert_id and a.created_at < v_before and a.status in ('resolved', 'false_alarm');
  update public.sos_events e set data = e.data - 'latitude' - 'longitude' - 'accuracy_m'
    from public.sos_alerts a
   where a.id = e.alert_id and a.created_at < v_before and a.status in ('resolved', 'false_alarm')
     and e.data ? 'latitude';
  -- The id keeps texts that differed only by position apart (unique per alert, phone, body).
  update public.sos_sms_outbox o
     set body = regexp_replace(o.body, 'https://maps\.google\.com/\S*', '[location removed ' || left(o.id::text, 8) || ']')
    from public.sos_alerts a
   where a.id = o.alert_id and a.created_at < v_before and a.status in ('resolved', 'false_alarm')
     and o.body like '%https://maps.google.com/%';
  update public.sos_alerts
     set latitude = null, longitude = null, accuracy_m = null, location_at = null
   where created_at < v_before and status in ('resolved', 'false_alarm') and latitude is not null;

  update public.welfare_outbox
     set body = regexp_replace(body, 'https://maps\.google\.com/\S*', '[location removed]')
   where created_at < v_before and body like '%https://maps.google.com/%';
  update public.welfare_checks c
     set escalation_log = (select coalesce(jsonb_agg(x.e - 'clock_in_location' order by x.n), '[]'::jsonb)
                             from jsonb_array_elements(c.escalation_log) with ordinality x(e, n))
   where c.scheduled_at < v_before and c.status::text <> 'escalated'
     and c.escalation_log @? '$[*].clock_in_location.latitude';
end;
$$;
revoke execute on function public.purge_old_locations() from public, anon, authenticated;

select cron.schedule('purge-old-locations', '40 8 * * *', 'select public.purge_old_locations()');
