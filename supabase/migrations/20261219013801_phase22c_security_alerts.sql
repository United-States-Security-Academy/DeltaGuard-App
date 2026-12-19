-- Phase 22c: security alerts from the audit log.
--
-- The audit log (phase 18) was written but nobody was told. Now every
-- HIGH-RISK audit entry immediately:
--   * notifies every active admin (Alerts inbox + push on their phone) via
--     notify_users, type 'security_alert';
--   * queues an email to every active admin in security_alerts, sent by the
--     Edge Function `security-alert` (Resend), retried by pg_cron.
-- The person who did it is alerted too: if an admin account is stolen, the
-- real admin must hear about it.
--
-- High-risk actions: role_changed, user_reactivated, user_invited,
-- device_reset, device_deleted, payroll_export, bulk_download, report_export,
-- upload_rejected. (Logins, MFA, corrections, locks, form reviews and welfare
-- changes stay in the log without alerts.) Failed MFA attempts are not
-- recorded by Supabase Auth hooks we use, so there is no alert for them.
--
-- An alert can never block the audited action: the trigger swallows errors.

-- ---------------------------------------------------------------------------
-- Email outbox
-- ---------------------------------------------------------------------------

create table public.security_alerts (
  id bigint generated always as identity primary key,
  audit_id bigint not null unique references public.audit_log (id),
  action text not null,
  title text not null check (char_length(title) <= 200),
  body text not null check (char_length(body) <= 1000),
  created_at timestamptz not null default now(),
  email_status text not null default 'pending'
    check (email_status in ('pending', 'sending', 'sent', 'failed', 'skipped')),
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  claimed_at timestamptz,
  emailed_at timestamptz,
  last_error text check (char_length(last_error) <= 1000)
);

comment on table public.security_alerts is
  'One per high-risk audit entry: the alert text and its email delivery to admins. Written by the audit trigger and the security-alert Edge Function only.';

create index security_alerts_due_idx on public.security_alerts (next_attempt_at)
  where email_status in ('pending', 'failed', 'sending');

alter table public.security_alerts enable row level security;
revoke all on public.security_alerts from anon, authenticated;
grant select on public.security_alerts to authenticated;
grant all on public.security_alerts to service_role;

create policy "security_alerts: admins read"
  on public.security_alerts for select to authenticated
  using ((select public.is_active_user()) and (select public.auth_role()) = 'admin');

-- ---------------------------------------------------------------------------
-- Trigger: audit entry -> alert
-- ---------------------------------------------------------------------------

create function public.audit_log_alert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  d jsonb := new.details;
  v_actor text;
  v_target text;
  v_title text;
  v_body text;
  v_admins uuid[];
begin
  if new.action not in (
    'role_changed', 'user_reactivated', 'user_invited', 'device_reset', 'device_deleted',
    'payroll_export', 'bulk_download', 'report_export', 'upload_rejected'
  ) then
    return null;
  end if;

  begin
    v_actor := case when new.actor_id is null then 'The system' else coalesce(
      (select nullif(btrim(p.full_name), '') from public.profiles p where p.id = new.actor_id),
      'Someone') end;
    v_target := coalesce(
      nullif(btrim(d ->> 'name'), ''),
      (select nullif(btrim(p.full_name), '') from public.profiles p
        where new.target_type = 'user' and p.id = public.try_uuid(new.target_id)),
      'a user');

    case new.action
      when 'role_changed' then
        v_title := case when d ->> 'to' = 'admin' then 'New admin' else 'Role changed' end;
        v_body := format('%s changed %s from %s to %s.', v_actor, v_target, d ->> 'from', d ->> 'to');
      when 'user_reactivated' then
        v_title := 'Account reactivated';
        v_body := format('%s reactivated %s (was %s).', v_actor, v_target, d ->> 'from');
      when 'user_invited' then
        v_title := case when d ->> 'role' = 'admin' then 'Admin invited' else 'User invited' end;
        v_body := format('%s invited %s as %s.', v_actor,
          coalesce(d ->> 'email', 'someone'), coalesce(d ->> 'role', 'a user'));
      when 'device_reset' then
        v_title := 'Phone reset';
        v_body := format('%s reset the registered phone of %s: they can sign in on a new phone.', v_actor, v_target);
      when 'device_deleted' then
        v_title := 'Phone removed';
        v_body := format('%s removed the registered phone of %s.', v_actor, v_target);
      when 'payroll_export' then
        v_title := 'Payroll exported';
        v_body := format('%s downloaded a payroll export.', v_actor);
      when 'bulk_download' then
        v_title := 'Bulk download';
        v_body := format('%s downloaded form submissions in bulk.', v_actor);
      when 'report_export' then
        v_title := 'Report exported';
        v_body := format('%s downloaded a report export.', v_actor);
      when 'upload_rejected' then
        v_title := 'Upload rejected';
        v_body := format('A file uploaded by %s was rejected and deleted: %s.',
          coalesce((select nullif(btrim(p.full_name), '') from public.profiles p
                     where p.id = public.try_uuid(d ->> 'owner_id')), 'someone'),
          coalesce(d ->> 'reason', 'failed the safety check'));
    end case;
    if coalesce(new.ip, '') <> '' then
      v_body := v_body || ' IP ' || new.ip || '.';
    end if;
    v_title := left(v_title, 200);
    v_body := left(v_body, 1000);

    v_admins := array(
      select p.id from public.profiles p where p.role = 'admin' and p.employment_status = 'active'
    );
    perform public.notify_users(
      v_admins, 'security_alert', v_title, v_body,
      jsonb_build_object('audit_id', new.id, 'action', new.action), 'audit:' || new.id
    );

    insert into public.security_alerts (audit_id, action, title, body)
    values (new.id, new.action, v_title, v_body);
    perform public.call_edge_function('security-alert', jsonb_build_object('action', 'deliver'));
  exception when others then
    raise warning 'audit_log_alert(%): %', new.id, sqlerrm;
  end;
  return null;
end;
$$;

revoke execute on function public.audit_log_alert from public, anon, authenticated;

create trigger audit_log_alert
  after insert on public.audit_log
  for each row execute function public.audit_log_alert();

-- ---------------------------------------------------------------------------
-- Delivery (service role only: the security-alert Edge Function)
-- ---------------------------------------------------------------------------

/** Claims due emails (pending, retry due, or stuck sending > 10 min) with the admin addresses. */
create function public.claim_security_alerts(p_limit integer default 20)
returns table (id bigint, action text, title text, body text, at timestamptz, recipients text[])
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_recipients text[] := array(
    select u.email::text from auth.users u join public.profiles p on p.id = u.id
     where p.role = 'admin' and p.employment_status = 'active' and u.email is not null
     order by u.email
  );
begin
  return query
  update public.security_alerts s
     set email_status = 'sending', claimed_at = now(), attempts = s.attempts + 1
   where s.id in (
     select x.id from public.security_alerts x
      where (x.email_status in ('pending', 'failed') and x.next_attempt_at <= now() and x.attempts < 5)
         or (x.email_status = 'sending' and x.claimed_at < now() - interval '10 minutes' and x.attempts < 5)
      order by x.id
      limit greatest(1, least(coalesce(p_limit, 20), 100))
      for update skip locked
   )
  returning s.id, s.action, s.title, s.body, s.created_at, v_recipients;
end;
$$;

/** Result of one email: sent, failed (retried with backoff, 5 tries) or skipped (email not configured). */
create function public.finish_security_alert(p_id bigint, p_status text, p_error text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_status not in ('sent', 'failed', 'skipped') then
    raise exception 'Unknown status' using errcode = '22023';
  end if;
  update public.security_alerts s
     set email_status = p_status,
         emailed_at = case when p_status = 'sent' then now() end,
         last_error = left(p_error, 1000),
         next_attempt_at = now() + make_interval(mins => power(2, least(s.attempts, 6))::int)
   where s.id = p_id;
end;
$$;

/** pg_cron: ask the Edge Function to send anything due (retries, missed calls). */
create function public.security_alert_sweep()
returns void
language sql
security definer
set search_path = ''
as $$
  select public.call_edge_function('security-alert', jsonb_build_object('action', 'deliver'))
   where exists (
     select 1 from public.security_alerts s
      where s.attempts < 5
        and ((s.email_status in ('pending', 'failed') and s.next_attempt_at <= now())
             or (s.email_status = 'sending' and s.claimed_at < now() - interval '10 minutes'))
   )
$$;

revoke execute on function public.claim_security_alerts(integer) from public, anon, authenticated;
revoke execute on function public.finish_security_alert(bigint, text, text) from public, anon, authenticated;
revoke execute on function public.security_alert_sweep() from public, anon, authenticated;
grant execute on function public.claim_security_alerts(integer) to service_role;
grant execute on function public.finish_security_alert(bigint, text, text) to service_role;

select cron.schedule('security-alert-emails', '*/5 * * * *', 'select public.security_alert_sweep()');
