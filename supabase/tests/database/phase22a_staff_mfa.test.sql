-- Phase 22a tests: staff powers need an MFA (aal2) session in the database;
-- only open-SOS visibility and SOS / welfare acknowledgement are exempt.
-- Run with: pnpm db:test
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

select plan(18);

-- ---------------------------------------------------------------------------
-- Fixtures
-- ---------------------------------------------------------------------------

insert into auth.users (id, email, raw_app_meta_data, raw_user_meta_data) values
  ('00000000-0000-0000-0000-00000022a0a1', 'p22a.officer@test.local', '{"role":"officer","employment_status":"active"}', '{"full_name":"P22a Officer"}'),
  ('00000000-0000-0000-0000-00000022a0e1', 'p22a.supervisor@test.local', '{"role":"supervisor","employment_status":"active"}', '{"full_name":"P22a Supervisor"}'),
  ('00000000-0000-0000-0000-00000022a0f1', 'p22a.admin@test.local', '{"role":"admin","employment_status":"active"}', '{"full_name":"P22a Admin"}');

insert into public.sos_alerts (id, officer_id, officer_name, triggered_at, status, resolved_at, resolution_notes) values
  ('00000000-0000-0000-0000-00000022a501', '00000000-0000-0000-0000-00000022a0a1', 'P22a Officer', now(), 'active', null, null),
  ('00000000-0000-0000-0000-00000022a502', '00000000-0000-0000-0000-00000022a0a1', 'P22a Officer', now() - interval '2 days', 'resolved', now() - interval '2 days', 'Old alert');

-- Signs in with the claims the token hook gives, at the given MFA level.
create function pg_temp.login_as(uid uuid, aal text) returns void language sql as $$
  select set_config(
    'request.jwt.claims',
    (public.custom_access_token_hook(jsonb_build_object(
      'user_id', uid,
      'claims', jsonb_build_object('sub', uid, 'role', 'authenticated', 'aal', aal)
    )) -> 'claims')::text,
    true
  );
$$;

select ok(
  not has_function_privilege('anon', 'public.live_role()', 'execute')
  and not has_function_privilege('anon', 'public.is_staff_emergency()', 'execute'),
  'anon cannot call the new role helpers'
);

-- ---------------------------------------------------------------------------
-- auth_role() follows the MFA level for staff only
-- ---------------------------------------------------------------------------

select pg_temp.login_as('00000000-0000-0000-0000-00000022a0a1', 'aal1');
set local role authenticated;
select is(public.auth_role()::text, 'officer', 'an officer keeps their role without MFA');

set local role postgres;
select pg_temp.login_as('00000000-0000-0000-0000-00000022a0e1', 'aal1');
set local role authenticated;
select is(public.auth_role(), null, 'a supervisor without MFA has no privileged role');
select is(public.live_role()::text, 'supervisor', '...but live_role() still says who they are');
select ok(not public.is_staff(), '...and is_staff() is false');
select is(
  (select count(*)::int from public.profiles where id = '00000000-0000-0000-0000-00000022a0a1'),
  0,
  '...and staff-only reads (other people''s profiles) return nothing'
);
select throws_ok(
  $$ select public.approve_timesheet_entries('{}'::uuid[]) $$,
  '42501', 'Not allowed',
  '...and staff functions refuse (approve timesheets)'
);

set local role postgres;
select pg_temp.login_as('00000000-0000-0000-0000-00000022a0e1', 'aal2');
set local role authenticated;
select is(public.auth_role()::text, 'supervisor', 'with MFA the supervisor role is back');

set local role postgres;
select pg_temp.login_as('00000000-0000-0000-0000-00000022a0f1', 'aal1');
set local role authenticated;
select is(public.auth_role(), null, 'an admin without MFA has no privileged role');
select throws_ok(
  $$ select public.lock_pay_period(gen_random_uuid()) $$,
  '42501', 'Not allowed',
  '...and cannot lock a pay period'
);
select throws_ok(
  $$ select public.review_incident(gen_random_uuid(), 'approved', null) $$,
  '42501', 'Not allowed',
  '...or review an incident'
);

-- ---------------------------------------------------------------------------
-- Emergency exemption: SOS
-- ---------------------------------------------------------------------------

set local role postgres;
select pg_temp.login_as('00000000-0000-0000-0000-00000022a0a1', 'aal1');
set local role authenticated;
select throws_ok(
  $$ select public.acknowledge_sos('00000000-0000-0000-0000-00000022a501') $$,
  '42501', 'Not allowed',
  'an officer still cannot acknowledge an SOS'
);

set local role postgres;
select pg_temp.login_as('00000000-0000-0000-0000-00000022a0e1', 'aal1');
set local role authenticated;
select is(
  (select array_agg(id::text order by id) from public.sos_alerts
    where id in ('00000000-0000-0000-0000-00000022a501', '00000000-0000-0000-0000-00000022a502')),
  array['00000000-0000-0000-0000-00000022a501'],
  'a supervisor without MFA sees the open SOS, not the closed one'
);
select throws_ok(
  $$ select public.resolve_sos('00000000-0000-0000-0000-00000022a501', 'resolved', 'Handled') $$,
  '42501', 'Not allowed',
  '...cannot resolve it without MFA'
);
select is(
  (public.acknowledge_sos('00000000-0000-0000-0000-00000022a501', 'On my way')).status::text,
  'acknowledged',
  '...but can acknowledge it'
);
select is(
  (select count(*)::int from public.sos_alerts where id = '00000000-0000-0000-0000-00000022a501'),
  1,
  '...and still sees it afterwards'
);
select ok(
  public.can_see_sos('00000000-0000-0000-0000-00000022a501')
  and not public.can_see_sos('00000000-0000-0000-0000-00000022a502'),
  '...with its trail and log (open alert only)'
);

set local role postgres;
select pg_temp.login_as('00000000-0000-0000-0000-00000022a0e1', 'aal2');
set local role authenticated;
select is(
  (select count(*)::int from public.sos_alerts
    where id in ('00000000-0000-0000-0000-00000022a501', '00000000-0000-0000-0000-00000022a502')),
  2,
  'with MFA the supervisor sees closed alerts too'
);

select * from finish();
rollback;
