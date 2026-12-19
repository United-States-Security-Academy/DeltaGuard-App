-- Phase 22c tests: high-risk audit entries alert every active admin (inbox +
-- push via notify_users, and an email row in security_alerts); other entries
-- don't. Run with: pnpm db:test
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

select plan(10);

insert into auth.users (id, email, raw_app_meta_data, raw_user_meta_data) values
  ('00000000-0000-0000-0000-00000022c0a1', 'p22c.officer@test.local', '{"role":"officer","employment_status":"active"}', '{"full_name":"P22c Officer"}'),
  ('00000000-0000-0000-0000-00000022c0e1', 'p22c.supervisor@test.local', '{"role":"supervisor","employment_status":"active"}', '{"full_name":"P22c Supervisor"}'),
  ('00000000-0000-0000-0000-00000022c0f1', 'p22c.admin1@test.local', '{"role":"admin","employment_status":"active"}', '{"full_name":"P22c Admin One"}'),
  ('00000000-0000-0000-0000-00000022c0f2', 'p22c.admin2@test.local', '{"role":"admin","employment_status":"active"}', '{"full_name":"P22c Admin Two"}');

create function pg_temp.login_as(uid uuid) returns void language sql as $$
  select set_config(
    'request.jwt.claims',
    (public.custom_access_token_hook(jsonb_build_object(
      'user_id', uid,
      'claims', jsonb_build_object('sub', uid, 'role', 'authenticated', 'aal', 'aal2')
    )) -> 'claims')::text,
    true
  );
$$;

select ok(
  not has_function_privilege('authenticated', 'public.claim_security_alerts(integer)', 'execute')
  and not has_function_privilege('authenticated', 'public.finish_security_alert(bigint, text, text)', 'execute'),
  'only the service role can claim and finish alert emails'
);

-- Admin One promotes the supervisor to admin (audited by the profiles trigger).
select pg_temp.login_as('00000000-0000-0000-0000-00000022c0f1');
update public.profiles set role = 'admin' where id = '00000000-0000-0000-0000-00000022c0e1';

select is(
  (select count(*)::int from public.security_alerts s join public.audit_log a on a.id = s.audit_id
    where a.action = 'role_changed' and a.target_id = '00000000-0000-0000-0000-00000022c0e1'),
  1,
  'a role change queues one alert email'
);
select is(
  (select title from public.security_alerts s join public.audit_log a on a.id = s.audit_id
    where a.action = 'role_changed' and a.target_id = '00000000-0000-0000-0000-00000022c0e1'),
  'New admin',
  '...titled "New admin" when someone becomes an admin'
);
select ok(
  (select body from public.security_alerts s join public.audit_log a on a.id = s.audit_id
    where a.action = 'role_changed' and a.target_id = '00000000-0000-0000-0000-00000022c0e1')
    like 'P22c Admin One changed P22c Supervisor from supervisor to admin.%',
  '...saying who did what to whom'
);
select is(
  (select array_agg(n.user_id::text order by n.user_id::text) from public.notifications n
    where n.type = 'security_alert' and n.user_id in (
      '00000000-0000-0000-0000-00000022c0a1', '00000000-0000-0000-0000-00000022c0f1',
      '00000000-0000-0000-0000-00000022c0f2')),
  array['00000000-0000-0000-0000-00000022c0f1', '00000000-0000-0000-0000-00000022c0f2'],
  'every active admin is notified, including the one who did it; officers are not'
);

-- A routine entry (timesheet locking, logins, ...) raises nothing.
select public.audit('pay_period_locked', 'pay_period', gen_random_uuid()::text, '{}', '00000000-0000-0000-0000-00000022c0f1');
select is(
  (select count(*)::int from public.security_alerts s join public.audit_log a on a.id = s.audit_id
    where a.action = 'pay_period_locked'),
  0,
  'routine actions are logged without an alert'
);

-- Delivery bookkeeping (as the Edge Function does it).
set local role service_role;
select is(
  (select array_length(recipients, 1) >= 3 from public.claim_security_alerts(100)
    where title = 'New admin' limit 1),
  true,
  'claiming returns the alert with every active admin''s email (now three)'
);
select is(
  (select email_status from public.security_alerts where title = 'New admin'
    and body like 'P22c Admin One%'),
  'sending',
  '...and marks it sending'
);
select public.finish_security_alert(
  (select id from public.security_alerts where body like 'P22c Admin One%'), 'sent');
select is(
  (select email_status from public.security_alerts where body like 'P22c Admin One%'),
  'sent',
  'finishing marks it sent'
);

-- Reading: admins only.
set local role postgres;
select pg_temp.login_as('00000000-0000-0000-0000-00000022c0a1');
set local role authenticated;
select is(
  (select count(*)::int from public.security_alerts),
  0,
  'officers cannot read security alerts'
);

select * from finish();
rollback;
