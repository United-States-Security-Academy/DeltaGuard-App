-- Phase 22a: staff powers require MFA in the database, not only in the console.
--
-- Before: the console demanded TOTP (aal2), but the database only checked the
-- role claim. With just a supervisor's or admin's PASSWORD, someone could call
-- the Supabase API directly (aal1 session) and act as staff: read every
-- table staff can read, correct/approve timesheets, review incidents, ...
--
-- Now:
--   live_role()   the caller's real role (JWT claim matching the live profile,
--                 the old auth_role() body). Identity only: "who am I".
--   has_mfa()     the session's JWT says aal2 (TOTP verified).
--   auth_role()   = live_role(), EXCEPT admins/supervisors without MFA get NULL.
--                 Every RLS policy and RPC that grants staff powers already goes
--                 through auth_role() / is_staff() / supervises_*(), so they all
--                 require MFA from now on. Officers are unaffected.
--
-- Exemptions (emergencies; decided 2026-12-19): staff WITHOUT MFA (e.g. a
-- supervisor on the phone: password + biometrics) can still
--   * see OPEN SOS alerts (and ones they acknowledged), with their trail/log,
--   * acknowledge_sos,
--   * acknowledge_welfare_check (escalated checks they were alerted to or
--     whose site they supervise; admins any).
-- Resolving an SOS / welfare check, and everything else, needs MFA.
--
-- Role TARGETING (forms assigned "to all supervisors") uses live_role(): that
-- decides what is addressed to you, not a privilege.

-- ---------------------------------------------------------------------------
-- Role helpers
-- ---------------------------------------------------------------------------

create function public.live_role()
returns public.user_role
language sql
stable
security definer
set search_path = ''
as $$
  select p.role
    from public.profiles p
   where p.id = auth.uid()
     and p.role::text = auth.jwt() ->> 'user_role'
$$;

comment on function public.live_role() is
  'The caller''s role (JWT claim that still matches the live profile), whatever the MFA level. Identity only: privileges use auth_role().';

create function public.has_mfa()
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(auth.jwt() ->> 'aal', '') = 'aal2'
$$;

comment on function public.has_mfa() is
  'True when the session passed MFA (JWT aal = aal2).';

create or replace function public.auth_role()
returns public.user_role
language sql
stable
security definer
set search_path = ''
as $$
  select case when r = 'officer' or public.has_mfa() then r end
    from (select public.live_role() as r) as x
$$;

comment on function public.auth_role() is
  'The caller''s role for PRIVILEGE checks: live_role(), but NULL for admins/supervisors whose session has no MFA (aal2). See phase 22a.';

/** Staff (any MFA level): only for the emergency exemptions above. */
create function public.is_staff_emergency()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(public.is_active_user() and public.live_role() in ('admin', 'supervisor'), false)
$$;

comment on function public.is_staff_emergency() is
  'Active admin/supervisor at ANY MFA level. Only for SOS / welfare emergency actions (phase 22a).';

revoke execute on function public.live_role() from public, anon;
revoke execute on function public.has_mfa() from public, anon;
revoke execute on function public.is_staff_emergency() from public, anon;
grant execute on function public.live_role() to authenticated, service_role;
grant execute on function public.has_mfa() to authenticated, service_role;
grant execute on function public.is_staff_emergency() to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- SOS: open alerts stay visible and acknowledgeable without MFA
-- ---------------------------------------------------------------------------

/** Staff without MFA see an alert only while it is open, or if they acknowledged it. */
create function public.can_see_sos_emergency(p_status public.sos_status, p_acknowledged_by uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select public.is_staff_emergency()
     and (p_status in ('active', 'acknowledged') or p_acknowledged_by = auth.uid())
$$;

revoke execute on function public.can_see_sos_emergency(public.sos_status, uuid) from public, anon;
grant execute on function public.can_see_sos_emergency(public.sos_status, uuid) to authenticated;

drop policy "sos_alerts: the officer and staff read" on public.sos_alerts;
create policy "sos_alerts: the officer and staff read"
  on public.sos_alerts for select to authenticated
  using (
    (select public.is_active_user())
    and (
      officer_id = (select auth.uid())
      or (select public.is_staff())
      or public.can_see_sos_emergency(status, acknowledged_by)
    )
  );

create or replace function public.can_see_sos(p_alert_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.is_active_user() and (
    public.is_staff()
    or exists (
      select 1 from public.sos_alerts a
       where a.id = p_alert_id
         and (a.officer_id = auth.uid() or public.can_see_sos_emergency(a.status, a.acknowledged_by))
    )
  )
$$;

create or replace function public.acknowledge_sos(p_alert_id uuid, p_notes text default null)
returns public.sos_alerts
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_alert public.sos_alerts;
  v_name text;
  v_notes text := nullif(btrim(coalesce(p_notes, '')), '');
begin
  -- Emergency exemption: no MFA needed to acknowledge.
  if not public.is_staff_emergency() then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  select * into v_alert from public.sos_alerts where id = p_alert_id for update;
  if v_alert.id is null then
    raise exception 'Alert not found' using errcode = 'P0002';
  end if;
  if v_alert.status <> 'active' then
    raise exception 'This alert has already been %', replace(v_alert.status::text, '_', ' ')
      using errcode = 'P0001';
  end if;
  select coalesce(nullif(btrim(full_name), ''), 'A supervisor') into v_name
    from public.profiles where id = auth.uid();

  update public.sos_alerts
     set status = 'acknowledged', acknowledged_at = now(), acknowledged_by = auth.uid(),
         acknowledged_by_name = v_name, acknowledge_notes = v_notes, next_escalation_at = null
   where id = p_alert_id
  returning * into v_alert;

  insert into public.sos_events (alert_id, type, actor_id, actor_name, notes)
  values (p_alert_id, 'acknowledged', auth.uid(), v_name, v_notes);

  perform public.notify_users(
    array[v_alert.officer_id], 'sos_update', 'Help is on the way',
    v_name || ' has your SOS' || coalesce(': ' || v_notes, '.'),
    jsonb_build_object('alert_id', p_alert_id), 'sos:' || p_alert_id || ':ack'
  );
  return v_alert;
end;
$$;
-- resolve_sos keeps is_staff(): closing an alert needs MFA (console, or MFA on the phone).

-- ---------------------------------------------------------------------------
-- Welfare: acknowledging an escalated check without MFA
-- ---------------------------------------------------------------------------

create function public.can_acknowledge_welfare_alarm(p_check_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    public.is_staff_emergency() and (
      public.live_role() = 'admin'
      or exists (
        select 1 from public.welfare_checks c
         where c.id = p_check_id
           and (auth.uid() = any (c.alerted_user_ids)
                or exists (select 1 from public.site_assignments a
                            where a.officer_id = auth.uid() and a.site_id = c.site_id))
      )
    ),
    false
  )
$$;

revoke execute on function public.can_acknowledge_welfare_alarm(uuid) from public, anon;
grant execute on function public.can_acknowledge_welfare_alarm(uuid) to authenticated;

create or replace function public.acknowledge_welfare_check(p_check_id uuid, p_notes text default null)
returns public.welfare_checks
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_check public.welfare_checks;
  v_notes text := nullif(btrim(coalesce(p_notes, '')), '');
  v_name text;
  v_officer text;
begin
  -- Emergency exemption: no MFA needed to acknowledge.
  if not public.can_acknowledge_welfare_alarm(p_check_id) then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  if char_length(v_notes) > 2000 then
    raise exception 'The note is too long (2000 characters at most)' using errcode = '22023';
  end if;
  select * into v_check from public.welfare_checks where id = p_check_id for update;
  if v_check.id is null then
    raise exception 'Welfare check not found' using errcode = 'P0002';
  end if;
  if v_check.status <> 'escalated' then
    raise exception 'Only an escalated check can be acknowledged' using errcode = 'P0001';
  end if;
  if v_check.acknowledged_at is not null then
    return v_check;
  end if;

  select coalesce(nullif(btrim(full_name), ''), 'A supervisor') into v_name
    from public.profiles where id = auth.uid();
  select coalesce(nullif(btrim(full_name), ''), 'the officer') into v_officer
    from public.profiles where id = v_check.officer_id;

  update public.welfare_checks
     set acknowledged_at = now(), acknowledged_by = auth.uid()
   where id = p_check_id
  returning * into v_check;
  perform public.welfare_log(p_check_id, 'acknowledged', now(),
    jsonb_build_object('by', v_name, 'by_id', auth.uid(), 'notes', v_notes));

  perform public.notify_users(
    array(select u from unnest(v_check.alerted_user_ids) u where u <> auth.uid()),
    'welfare_update', v_name || ' is handling the welfare alert',
    'Missed welfare check by ' || v_officer || coalesce('. ' || v_notes, '.'),
    jsonb_build_object('check_id', p_check_id), 'welfare:' || p_check_id || ':acknowledged'
  );
  return v_check;
end;
$$;

-- ---------------------------------------------------------------------------
-- Forms addressed to a role: targeting, not a privilege
-- ---------------------------------------------------------------------------

create or replace function public.form_assignment_applies_to_me(p_assignment_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(public.is_active_user() and exists (
    select 1 from public.form_assignments a
     where a.id = p_assignment_id
       and (a.officer_id = auth.uid()
            or a.role = public.live_role()
            or a.site_id in (select sa.site_id from public.site_assignments sa
                              where sa.officer_id = auth.uid()))
  ), false)
$$;

create or replace function public.form_template_visible_to_me(p_template_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    public.is_active_user()
    and exists (select 1 from public.form_templates t
                 where t.id = p_template_id and t.status = 'published')
    and exists (
      select 1 from public.form_assignments a
       where a.template_id = p_template_id
         and (a.officer_id = auth.uid()
              or a.role = public.live_role()
              or a.site_id in (select sa.site_id from public.site_assignments sa
                                where sa.officer_id = auth.uid()))
    ),
    false
  )
$$;
