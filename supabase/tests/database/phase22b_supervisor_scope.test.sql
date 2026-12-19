-- Phase 22b tests: supervisors see and act only on their own sites; a
-- supervisor with no site sees none; admins see all; SOS stays company-wide.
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

select plan(20);

-- ---------------------------------------------------------------------------
-- Fixtures: site A (supervisor S, officer OA), site B (officer OB).
-- Supervisor N has no site.
-- ---------------------------------------------------------------------------

insert into auth.users (id, email, raw_app_meta_data, raw_user_meta_data) values
  ('00000000-0000-0000-0000-00000022b0a1', 'p22b.officer.a@test.local', '{"role":"officer","employment_status":"active"}', '{"full_name":"P22b Officer A"}'),
  ('00000000-0000-0000-0000-00000022b0b1', 'p22b.officer.b@test.local', '{"role":"officer","employment_status":"active"}', '{"full_name":"P22b Officer B"}'),
  ('00000000-0000-0000-0000-00000022b0e1', 'p22b.supervisor@test.local', '{"role":"supervisor","employment_status":"active"}', '{"full_name":"P22b Supervisor"}'),
  ('00000000-0000-0000-0000-00000022b0e2', 'p22b.nosite@test.local', '{"role":"supervisor","employment_status":"active"}', '{"full_name":"P22b No Site"}'),
  ('00000000-0000-0000-0000-00000022b0f1', 'p22b.admin@test.local', '{"role":"admin","employment_status":"active"}', '{"full_name":"P22b Admin"}');

insert into public.clients (id, name) values
  ('00000000-0000-0000-0000-00000022bc0a', 'P22b Client A'),
  ('00000000-0000-0000-0000-00000022bc0b', 'P22b Client B');
insert into public.sites (id, client_id, name) values
  ('00000000-0000-0000-0000-00000022b5a1', '00000000-0000-0000-0000-00000022bc0a', 'P22b Site A'),
  ('00000000-0000-0000-0000-00000022b5b1', '00000000-0000-0000-0000-00000022bc0b', 'P22b Site B');
insert into public.site_assignments (site_id, officer_id) values
  ('00000000-0000-0000-0000-00000022b5a1', '00000000-0000-0000-0000-00000022b0a1'),
  ('00000000-0000-0000-0000-00000022b5a1', '00000000-0000-0000-0000-00000022b0e1'),
  ('00000000-0000-0000-0000-00000022b5b1', '00000000-0000-0000-0000-00000022b0b1');

insert into public.shifts (id, site_id, officer_id, starts_at, ends_at, status) values
  ('00000000-0000-0000-0000-00000022b5f1', '00000000-0000-0000-0000-00000022b5a1', '00000000-0000-0000-0000-00000022b0a1', '2025-04-01 08:00+00', '2025-04-01 16:00+00', 'completed'),
  ('00000000-0000-0000-0000-00000022b5f2', '00000000-0000-0000-0000-00000022b5b1', '00000000-0000-0000-0000-00000022b0b1', '2025-04-01 08:00+00', '2025-04-01 16:00+00', 'completed');

insert into public.timesheet_entries (id, shift_id, officer_id, site_id, work_date, original_clock_in_at, original_clock_out_at) values
  ('00000000-0000-0000-0000-00000022be01', '00000000-0000-0000-0000-00000022b5f1', '00000000-0000-0000-0000-00000022b0a1', '00000000-0000-0000-0000-00000022b5a1', '2025-04-01', '2025-04-01 08:00+00', '2025-04-01 16:00+00'),
  ('00000000-0000-0000-0000-00000022be02', '00000000-0000-0000-0000-00000022b5f2', '00000000-0000-0000-0000-00000022b0b1', '00000000-0000-0000-0000-00000022b5b1', '2025-04-01', '2025-04-01 08:00+00', '2025-04-01 16:00+00');

insert into public.incidents (id, site_id, officer_id, occurred_at, category, severity, description, status) values
  ('00000000-0000-0000-0000-00000022b1a1', '00000000-0000-0000-0000-00000022b5a1', '00000000-0000-0000-0000-00000022b0a1', '2025-04-01 10:00+00', 'theft', 'low', 'At site A', 'submitted'),
  ('00000000-0000-0000-0000-00000022b1b1', '00000000-0000-0000-0000-00000022b5b1', '00000000-0000-0000-0000-00000022b0b1', '2025-04-01 10:00+00', 'theft', 'low', 'At site B', 'submitted');

insert into public.sos_alerts (id, officer_id, officer_name, site_id, site_name, triggered_at) values
  ('00000000-0000-0000-0000-00000022b505', '00000000-0000-0000-0000-00000022b0b1', 'P22b Officer B', '00000000-0000-0000-0000-00000022b5b1', 'P22b Site B', now());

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

select is(public.try_uuid('not-a-uuid'), null, 'try_uuid returns null for a path part that isn''t a uuid');

-- ---------------------------------------------------------------------------
-- Supervisor with site A
-- ---------------------------------------------------------------------------

select pg_temp.login_as('00000000-0000-0000-0000-00000022b0e1');
set local role authenticated;

select is(
  (select array_agg(name order by name) from public.sites where name like 'P22b%'),
  array['P22b Site A'],
  'a supervisor reads only their own site'
);
select is(
  (select array_agg(name order by name) from public.clients where name like 'P22b%'),
  array['P22b Client A'],
  '...only the clients of their sites'
);
select is(
  (select array_agg(site_id::text) from public.shifts where id in ('00000000-0000-0000-0000-00000022b5f1', '00000000-0000-0000-0000-00000022b5f2')),
  array['00000000-0000-0000-0000-00000022b5a1'],
  '...only shifts at their sites'
);
select is(
  (select array_agg(full_name order by full_name) from public.profiles where full_name like 'P22b Officer%'),
  array['P22b Officer A'],
  '...only officers who work at their sites'
);
select is(
  (select array_agg(description) from public.incidents where description like 'At site%'),
  array['At site A'],
  '...only incidents at their sites'
);
select is(
  (select array_agg(id::text) from public.timesheet_entries where id in ('00000000-0000-0000-0000-00000022be01', '00000000-0000-0000-0000-00000022be02')),
  array['00000000-0000-0000-0000-00000022be01'],
  '...only timesheet entries at their sites'
);
select is(
  (select count(*)::int from public.sos_alerts where id = '00000000-0000-0000-0000-00000022b505'),
  1,
  '...but SOS alerts stay company-wide (an SOS at site B is visible)'
);

select throws_ok(
  $$ select public.review_incident('00000000-0000-0000-0000-00000022b1b1', 'under_review') $$,
  '42501', 'Incident not found',
  'reviewing an incident at another site is refused'
);
select is(
  (public.review_incident('00000000-0000-0000-0000-00000022b1a1', 'under_review')).status::text,
  'under_review',
  'reviewing an incident at their own site works'
);
select throws_ok(
  $$ select public.correct_timesheet_entry('00000000-0000-0000-0000-00000022be02',
       '2025-04-01 08:00+00', '2025-04-01 15:00+00', 'Left early') $$,
  '42501', 'Timesheet entry not found',
  'correcting a timesheet at another site is refused'
);
select is(
  public.approve_timesheet_entries(array[
    '00000000-0000-0000-0000-00000022be01', '00000000-0000-0000-0000-00000022be02'
  ]::uuid[]),
  1,
  'bulk approval skips entries at other sites'
);
select throws_ok(
  $$ insert into public.shifts (site_id, officer_id, starts_at, ends_at)
     values ('00000000-0000-0000-0000-00000022b5b1', '00000000-0000-0000-0000-00000022b0b1',
             '2025-05-01 08:00+00', '2025-05-01 16:00+00') $$,
  '42501',
  null,
  'creating a shift at another site is refused'
);
select lives_ok(
  $$ insert into public.shifts (site_id, officer_id, starts_at, ends_at)
     values ('00000000-0000-0000-0000-00000022b5a1', '00000000-0000-0000-0000-00000022b0a1',
             '2025-05-01 08:00+00', '2025-05-01 16:00+00') $$,
  'creating a shift at their own site works'
);
select throws_ok(
  $$ select public.create_group_conversation('B team', '{}', '00000000-0000-0000-0000-00000022b5b1') $$,
  'P0001', 'Site not found',
  'a site group for another site is refused'
);

-- ---------------------------------------------------------------------------
-- Supervisor with no site
-- ---------------------------------------------------------------------------

set local role postgres;
select pg_temp.login_as('00000000-0000-0000-0000-00000022b0e2');
set local role authenticated;

select is(
  (select count(*)::int from public.shifts where id in ('00000000-0000-0000-0000-00000022b5f1', '00000000-0000-0000-0000-00000022b5f2')),
  0,
  'a supervisor with no site sees no shifts'
);
select is(
  (select count(*)::int from public.incidents where description like 'At site%'),
  0,
  '...no incidents'
);
select is(
  (select count(*)::int from public.sites where name like 'P22b%'),
  0,
  '...no sites'
);

-- ---------------------------------------------------------------------------
-- Admin
-- ---------------------------------------------------------------------------

set local role postgres;
select pg_temp.login_as('00000000-0000-0000-0000-00000022b0f1');
set local role authenticated;

select is(
  (select count(*)::int from public.shifts where id in ('00000000-0000-0000-0000-00000022b5f1', '00000000-0000-0000-0000-00000022b5f2')),
  2,
  'an admin sees shifts at every site'
);
select is(
  (select count(*)::int from public.incidents where description like 'At site%'),
  2,
  '...and every incident'
);

select * from finish();
rollback;
