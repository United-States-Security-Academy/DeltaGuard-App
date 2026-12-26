-- Phase 25 tests: password reset requests and password changes are written to
-- the audit log by a trigger on auth.users; a changed password alerts every
-- active admin. Run with: pnpm db:test
begin;

set local role postgres;
set local timezone = 'UTC';

create extension if not exists pgtap with schema extensions;

select set_config(
  'search_path',
  current_setting('search_path') || ', '
    || (select extnamespace::regnamespace::text from pg_extension where extname = 'pgtap'),
  true
);

select plan(11);

insert into auth.users (id, email, encrypted_password, raw_app_meta_data, raw_user_meta_data) values
  ('00000000-0000-0000-0000-0000000025a1', 'p25.officer@test.local', '', '{"role":"officer","employment_status":"active"}', '{"full_name":"P25 Officer"}'),
  ('00000000-0000-0000-0000-0000000025a2', 'p25.other@test.local', 'old-hash', '{"role":"officer","employment_status":"active"}', '{"full_name":"P25 Other"}'),
  ('00000000-0000-0000-0000-0000000025f1', 'p25.admin@test.local', 'admin-hash', '{"role":"admin","employment_status":"active"}', '{"full_name":"P25 Admin"}');

select ok(
  not has_function_privilege('authenticated', 'public.audit_auth_user_password()', 'execute')
  and not has_function_privilege('anon', 'public.audit_auth_user_password()', 'execute'),
  'the audit trigger function is not callable through the API'
);

-- Invite accepted: the first password is chosen. Not an audited change.
update auth.users set encrypted_password = 'first-hash' where id = '00000000-0000-0000-0000-0000000025a1';
select is(
  (select count(*)::int from public.audit_log
    where target_id = '00000000-0000-0000-0000-0000000025a1' and action = 'password_changed'),
  0,
  'choosing the first password from an invite is not logged as a change'
);

-- Other updates Supabase Auth makes (sign-in times) log nothing.
update auth.users set last_sign_in_at = now() where id = '00000000-0000-0000-0000-0000000025a1';
select is(
  (select count(*)::int from public.audit_log
    where target_id = '00000000-0000-0000-0000-0000000025a1'
      and action in ('password_changed', 'password_reset_requested')),
  0,
  'a sign-in time update logs nothing'
);

-- "Forgot password?": Supabase Auth stamps recovery_sent_at.
update auth.users set recovery_sent_at = now() where id = '00000000-0000-0000-0000-0000000025a1';
select is(
  (select count(*)::int from public.audit_log
    where target_id = '00000000-0000-0000-0000-0000000025a1' and action = 'password_reset_requested'
      and actor_id is null and details ->> 'name' = 'P25 Officer'),
  1,
  'a reset request is logged, with no actor (anyone can ask)'
);
select is(
  (select count(*)::int from public.security_alerts s join public.audit_log a on a.id = s.audit_id
    where a.target_id = '00000000-0000-0000-0000-0000000025a1' and a.action = 'password_reset_requested'),
  0,
  '...without alerting the admins'
);

-- The officer opens the link and chooses a new password.
update auth.users set encrypted_password = 'new-hash' where id = '00000000-0000-0000-0000-0000000025a1';
select is(
  (select count(*)::int from public.audit_log
    where target_id = '00000000-0000-0000-0000-0000000025a1' and action = 'password_changed'
      and actor_id = '00000000-0000-0000-0000-0000000025a1' and actor_role = 'officer'
      and details ->> 'via' = 'reset'),
  1,
  'the new password is logged as a change made by the officer, via the reset email'
);
select is(
  (select title from public.security_alerts s join public.audit_log a on a.id = s.audit_id
    where a.target_id = '00000000-0000-0000-0000-0000000025a1' and a.action = 'password_changed'),
  'Password reset',
  'a changed password queues an alert email titled "Password reset"'
);
select ok(
  (select body from public.security_alerts s join public.audit_log a on a.id = s.audit_id
    where a.target_id = '00000000-0000-0000-0000-0000000025a1' and a.action = 'password_changed')
    like 'P25 Officer (officer) chose a new password from a "Forgot password?" email.%',
  '...naming the person and how'
);
select is(
  (select count(*)::int from public.notifications
    where user_id = '00000000-0000-0000-0000-0000000025f1' and type = 'security_alert'
      and data ->> 'action' = 'password_changed'),
  1,
  'every active admin gets it in the Alerts inbox'
);
select is(
  (select count(*)::int from public.notifications
    where user_id = '00000000-0000-0000-0000-0000000025a1' and type = 'security_alert'),
  0,
  '...but not the officer'
);

-- A password replaced without a recent reset email.
update auth.users set encrypted_password = 'changed-hash' where id = '00000000-0000-0000-0000-0000000025a2';
select is(
  (select details ->> 'via' from public.audit_log
    where target_id = '00000000-0000-0000-0000-0000000025a2' and action = 'password_changed'),
  'change',
  'a change without a recent reset email is marked "change"'
);

select * from finish();
rollback;
