-- Phase 25: "Forgot password?" for the mobile app, the client portal and the
-- console (the request goes to Supabase Auth's /recover; the email comes from
-- the send-email hook, which skips suspended / terminated accounts).
--
-- Audit trail for passwords, from a trigger on auth.users (Supabase Auth
-- writes those rows itself, so there is no API call to hook):
--   * password_reset_requested: a reset email was asked for (recovery_sent_at
--     changed). Logged only: anyone can ask for anyone's email, so it is no
--     sign of a break-in by itself.
--   * password_changed: an existing password was replaced (the first password
--     chosen from an invite is not logged). High-risk: every active admin is
--     alerted (Alerts inbox, push, email) through audit_log_alert, so a reset
--     by someone who got into an officer's email doesn't go unnoticed. They
--     still can't sign in on another phone (one registered device).
-- Never blocks Supabase Auth: errors become warnings.

alter table public.audit_log drop constraint audit_log_action_check;
alter table public.audit_log add constraint audit_log_action_check check (action in (
  'login', 'mfa_verified', 'user_invited', 'role_changed', 'user_suspended', 'user_terminated',
  'user_reactivated', 'device_registered', 'device_reset', 'device_deleted', 'timesheet_corrected',
  'pay_period_locked', 'form_approved', 'form_returned', 'payroll_export', 'bulk_download',
  'report_export', 'welfare_paused', 'welfare_resumed', 'welfare_setting_changed', 'upload_rejected',
  'client_access_granted', 'password_reset_requested', 'password_changed'
));

create function public.audit_auth_user_password()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role text;
  v_name text;
begin
  begin
    select p.role::text, p.full_name into v_role, v_name from public.profiles p where p.id = new.id;

    if new.recovery_sent_at is not null
       and new.recovery_sent_at is distinct from old.recovery_sent_at then
      insert into public.audit_log (actor_id, actor_role, action, target_type, target_id, details)
      values (null, null, 'password_reset_requested', 'user', new.id::text,
              jsonb_build_object('name', v_name, 'role', v_role));
    end if;

    if new.encrypted_password is distinct from old.encrypted_password
       and coalesce(old.encrypted_password, '') <> ''
       and coalesce(new.encrypted_password, '') <> '' then
      insert into public.audit_log (actor_id, actor_role, action, target_type, target_id, details)
      values (new.id, v_role, 'password_changed', 'user', new.id::text,
              jsonb_build_object(
                'name', v_name,
                'via', case when new.recovery_sent_at > now() - interval '1 day' then 'reset' else 'change' end));
    end if;
  exception when others then
    raise warning 'audit_auth_user_password: %', sqlerrm;
  end;
  return null;
end;
$$;
revoke execute on function public.audit_auth_user_password from public, anon, authenticated;

create trigger audit_auth_user_password
  after update of recovery_sent_at, encrypted_password on auth.users
  for each row execute function public.audit_auth_user_password();

-- Same as phase 22c, plus password_changed.
create or replace function public.audit_log_alert()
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
    'payroll_export', 'bulk_download', 'report_export', 'upload_rejected', 'password_changed'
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
      when 'password_changed' then
        v_title := 'Password reset';
        v_body := format('%s (%s) chose a new password%s.', v_target,
          coalesce(new.actor_role, 'user'),
          case when d ->> 'via' = 'reset' then ' from a "Forgot password?" email' else '' end);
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
