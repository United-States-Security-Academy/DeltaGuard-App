-- Phase 24 tests: client portal. A client login sees only its own client's
-- sites, through the portal_* functions; nothing through the tables; only
-- approved incidents; no handover notes; staff and client accounts never
-- turn into each other.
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

select plan(43);

-- ---------------------------------------------------------------------------
-- Fixtures: client A (site A, officer OA), client B (site B, officer OB).
-- CA / CB are invited accounts that become client logins; X is a third invite.
-- ---------------------------------------------------------------------------

insert into auth.users (id, email, raw_app_meta_data, raw_user_meta_data) values
  ('00000000-0000-0000-0000-0000000240a1', 'p24.officer.a@test.local', '{"role":"officer","employment_status":"active"}', '{"full_name":"P24 Officer A"}'),
  ('00000000-0000-0000-0000-0000000240b1', 'p24.officer.b@test.local', '{"role":"officer","employment_status":"active"}', '{"full_name":"P24 Officer B"}'),
  ('00000000-0000-0000-0000-0000000240f1', 'p24.admin@test.local', '{"role":"admin","employment_status":"active"}', '{"full_name":"P24 Admin"}'),
  ('00000000-0000-0000-0000-0000000240e1', 'p24.supervisor@test.local', '{"role":"supervisor","employment_status":"active"}', '{"full_name":"P24 Supervisor"}'),
  ('00000000-0000-0000-0000-0000000240ca', 'p24.client.a@test.local', '{}', '{"full_name":"P24 Client User A"}'),
  ('00000000-0000-0000-0000-0000000240cb', 'p24.client.b@test.local', '{}', '{"full_name":"P24 Client User B"}'),
  ('00000000-0000-0000-0000-0000000240cc', 'p24.client.x@test.local', '{}', '{"full_name":"P24 Client User X"}');

insert into public.clients (id, name) values
  ('00000000-0000-0000-0000-000000024c0a', 'P24 Client A'),
  ('00000000-0000-0000-0000-000000024c0b', 'P24 Client B');
insert into public.sites (id, client_id, name) values
  ('00000000-0000-0000-0000-0000000245a1', '00000000-0000-0000-0000-000000024c0a', 'P24 Site A'),
  ('00000000-0000-0000-0000-0000000245b1', '00000000-0000-0000-0000-000000024c0b', 'P24 Site B');
insert into public.site_assignments (site_id, officer_id) values
  ('00000000-0000-0000-0000-0000000245a1', '00000000-0000-0000-0000-0000000240a1'),
  ('00000000-0000-0000-0000-0000000245a1', '00000000-0000-0000-0000-0000000240e1'),
  ('00000000-0000-0000-0000-0000000245b1', '00000000-0000-0000-0000-0000000240b1');

insert into public.shifts (id, site_id, officer_id, starts_at, ends_at, status) values
  ('00000000-0000-0000-0000-000000024f01', '00000000-0000-0000-0000-0000000245a1', '00000000-0000-0000-0000-0000000240a1', '2025-04-01 08:00+00', '2025-04-01 16:00+00', 'completed'),
  ('00000000-0000-0000-0000-000000024f02', '00000000-0000-0000-0000-0000000245a1', '00000000-0000-0000-0000-0000000240a1', '2025-04-02 08:00+00', '2025-04-02 16:00+00', 'scheduled'),
  ('00000000-0000-0000-0000-000000024f03', '00000000-0000-0000-0000-0000000245a1', '00000000-0000-0000-0000-0000000240a1', '2025-04-03 08:00+00', '2025-04-03 16:00+00', 'cancelled'),
  ('00000000-0000-0000-0000-000000024f04', '00000000-0000-0000-0000-0000000245b1', '00000000-0000-0000-0000-0000000240b1', '2025-04-01 08:00+00', '2025-04-01 16:00+00', 'completed');

-- Shift 1: late clock-in, clock-out; the timesheet entry follows (trigger), then approved.
insert into public.attendance_events (shift_id, officer_id, type, recorded_at, latitude, longitude, device_id, flags, accepted) values
  ('00000000-0000-0000-0000-000000024f01', '00000000-0000-0000-0000-0000000240a1', 'clock_in',  '2025-04-01 08:10+00', 1, 1, 'p', '{late}', true),
  ('00000000-0000-0000-0000-000000024f01', '00000000-0000-0000-0000-0000000240a1', 'clock_out', '2025-04-01 16:10+00', 1, 1, 'p', '{}', true),
  ('00000000-0000-0000-0000-000000024f04', '00000000-0000-0000-0000-0000000240b1', 'clock_in',  '2025-04-01 08:00+00', 1, 1, 'p', '{}', true);
update public.timesheet_entries set status = 'approved'
 where shift_id = '00000000-0000-0000-0000-000000024f01';
-- Shift 2: missed (the trigger adds a timesheet entry without times).
update public.shifts set status = 'missed' where id = '00000000-0000-0000-0000-000000024f02';

insert into public.incidents (id, site_id, officer_id, occurred_at, category, severity, description, status, review_notes) values
  ('00000000-0000-0000-0000-0000000241a1', '00000000-0000-0000-0000-0000000245a1', '00000000-0000-0000-0000-0000000240a1', '2025-04-01 10:00+00', 'theft', 'low', 'Approved at A', 'approved', 'internal note'),
  ('00000000-0000-0000-0000-0000000241a2', '00000000-0000-0000-0000-0000000245a1', '00000000-0000-0000-0000-0000000240a1', '2025-04-01 11:00+00', 'theft', 'low', 'Submitted at A', 'submitted', null),
  ('00000000-0000-0000-0000-0000000241b1', '00000000-0000-0000-0000-0000000245b1', '00000000-0000-0000-0000-0000000240b1', '2025-04-01 10:00+00', 'theft', 'low', 'Approved at B', 'approved', null);
insert into public.incident_photos (incident_id, storage_path) values
  ('00000000-0000-0000-0000-0000000241a1', '00000000-0000-0000-0000-0000000240a1/00000000-0000-0000-0000-0000000241a1/a.jpg'),
  ('00000000-0000-0000-0000-0000000241a2', '00000000-0000-0000-0000-0000000240a1/00000000-0000-0000-0000-0000000241a2/s.jpg'),
  ('00000000-0000-0000-0000-0000000241b1', '00000000-0000-0000-0000-0000000240b1/00000000-0000-0000-0000-0000000241b1/b.jpg');

insert into public.daily_activity_reports (id, shift_id, officer_id) values
  ('00000000-0000-0000-0000-000000024da1', '00000000-0000-0000-0000-000000024f01', '00000000-0000-0000-0000-0000000240a1'),
  ('00000000-0000-0000-0000-000000024db1', '00000000-0000-0000-0000-000000024f04', '00000000-0000-0000-0000-0000000240b1');
insert into public.dar_entries (report_id, officer_id, occurred_at, type, description, photo_path) values
  ('00000000-0000-0000-0000-000000024da1', '00000000-0000-0000-0000-0000000240a1', '2025-04-01 09:00+00', 'patrol', 'Gate checked',
   '00000000-0000-0000-0000-0000000240a1/00000000-0000-0000-0000-000000024da1/p.jpg'),
  ('00000000-0000-0000-0000-000000024da1', '00000000-0000-0000-0000-0000000240a1', '2025-04-01 15:55+00', 'handover', 'Internal handover',
   '00000000-0000-0000-0000-0000000240a1/00000000-0000-0000-0000-000000024da1/h.jpg'),
  ('00000000-0000-0000-0000-000000024db1', '00000000-0000-0000-0000-0000000240b1', '2025-04-01 09:00+00', 'patrol', 'Site B patrol', null);

insert into public.post_orders (id, site_id, title, body) values
  ('00000000-0000-0000-0000-000000024e01', '00000000-0000-0000-0000-0000000245a1', 'Gate rules', 'Lock at 10 pm'),
  ('00000000-0000-0000-0000-000000024e02', '00000000-0000-0000-0000-0000000245b1', 'B rules', 'B only');
insert into public.post_order_acknowledgements (post_order_id, version, officer_id) values
  ('00000000-0000-0000-0000-000000024e01', 1, '00000000-0000-0000-0000-0000000240a1');

create function pg_temp.login_as(uid uuid, aal text default 'aal2') returns void language sql as $$
  select set_config(
    'request.jwt.claims',
    (public.custom_access_token_hook(jsonb_build_object(
      'user_id', uid,
      'claims', jsonb_build_object('sub', uid, 'role', 'authenticated', 'aal', aal)
    )) -> 'claims')::text,
    true
  );
$$;

-- ---------------------------------------------------------------------------
-- Making client logins
-- ---------------------------------------------------------------------------

select pg_temp.login_as('00000000-0000-0000-0000-0000000240a1');
set local role authenticated;
select throws_ok(
  $$ select public.link_client_user('00000000-0000-0000-0000-0000000240cc', '00000000-0000-0000-0000-000000024c0a') $$,
  '42501', 'Not allowed',
  'an officer can''t make client logins'
);

set local role postgres;
select pg_temp.login_as('00000000-0000-0000-0000-0000000240f1');
set local role authenticated;

select lives_ok(
  $$ select public.link_client_user('00000000-0000-0000-0000-0000000240ca', '00000000-0000-0000-0000-000000024c0a');
     select public.link_client_user('00000000-0000-0000-0000-0000000240cb', '00000000-0000-0000-0000-000000024c0b') $$,
  'an admin links fresh invites to clients'
);
select throws_ok(
  $$ select public.link_client_user('00000000-0000-0000-0000-0000000240a1', '00000000-0000-0000-0000-000000024c0a') $$,
  '22023', 'Only a newly invited account can become a client login',
  'an officer with a site and shifts can''t be turned into a client'
);
select throws_ok(
  $$ select public.link_client_user('00000000-0000-0000-0000-0000000240ca', '00000000-0000-0000-0000-000000024c0b') $$,
  'P0001', 'This person already has portal access',
  'a client login belongs to one client only'
);
select throws_ok(
  $$ update public.profiles set role = 'client' where id = '00000000-0000-0000-0000-0000000240cc' $$,
  '42501', 'Client logins and staff accounts are separate: invite a new account instead',
  'even an admin can''t set the client role directly'
);
select throws_ok(
  $$ update public.profiles set role = 'admin' where id = '00000000-0000-0000-0000-0000000240ca' $$,
  '42501', 'Client logins and staff accounts are separate: invite a new account instead',
  '...or turn a client login into staff'
);
select is(
  (select count(*)::int from public.client_users where user_id in ('00000000-0000-0000-0000-0000000240ca', '00000000-0000-0000-0000-0000000240cb')),
  2,
  'admins read client logins'
);
select is(
  (select count(*)::int from public.chat_contacts() where full_name in ('P24 Client User A', 'P24 Client User B')),
  0,
  'client logins are not chat contacts for staff (phase 24c)'
);

set local role postgres;
select is(
  (select role::text from public.profiles where id = '00000000-0000-0000-0000-0000000240ca'),
  'client',
  'the linked profile has the client role'
);
select is(
  (select raw_app_meta_data ->> 'role' from auth.users where id = '00000000-0000-0000-0000-0000000240ca'),
  'client',
  '...mirrored into app_metadata'
);
select ok(
  exists (select 1 from public.audit_log where action = 'client_access_granted' and target_id = '00000000-0000-0000-0000-0000000240ca')
  and not exists (select 1 from public.audit_log where action = 'role_changed' and target_id = '00000000-0000-0000-0000-0000000240ca'),
  'linking is audited as client_access_granted (not a role change)'
);

-- ---------------------------------------------------------------------------
-- Client A (password only: aal1)
-- ---------------------------------------------------------------------------

select pg_temp.login_as('00000000-0000-0000-0000-0000000240ca', 'aal1');
select is(current_setting('request.jwt.claims')::jsonb ->> 'user_role', 'client', 'the JWT carries user_role client');
set local role authenticated;

select is(public.portal_client_id(), '00000000-0000-0000-0000-000000024c0a'::uuid, 'portal_client_id is client A');
select is(public.is_active_user(), false, 'a client is never an active staff/officer user');
select is(public.auth_role(), null, 'auth_role grants a client nothing');
select is((select client_name from public.portal_me()), 'P24 Client A', 'portal_me names the client');

select is(
  (select array_agg(name order by name) from public.portal_sites()),
  array['P24 Site A'],
  'portal_sites: only their own site'
);
select is(
  (select array_agg(status order by starts_at) from public.portal_shifts('2025-03-31', '2025-04-05')),
  array['completed', 'missed'],
  'portal_shifts: their shifts, cancelled left out, nothing from client B'
);
select is(
  (select row(officer_name, arrived_late, clock_in_at, clock_out_at)::text
     from public.portal_shifts('2025-03-31', '2025-04-05') where status = 'completed'),
  row('P24 Officer A', true, '2025-04-01 08:10+00'::timestamptz, '2025-04-01 16:10+00'::timestamptz)::text,
  '...with the officer''s name, clock times and lateness'
);
select throws_ok(
  $$ select * from public.portal_shifts('2025-01-01', '2025-04-05') $$,
  '22023', 'Choose a period of up to 62 days',
  'portal_shifts refuses huge ranges'
);
select is(
  (select array_agg(summary) from public.portal_incidents('2025-01-01', '2025-06-01')),
  array['Approved at A'],
  'portal_incidents: only approved incidents at their sites'
);
select is(
  (select count(*)::int from public.portal_incident('00000000-0000-0000-0000-0000000241a2')),
  0,
  'portal_incident: a submitted (not approved) report is hidden'
);
select is(
  (select count(*)::int from public.portal_incident('00000000-0000-0000-0000-0000000241b1')),
  0,
  'portal_incident: another client''s report is hidden'
);
select is(
  (select row(officer_name, jsonb_array_length(photos))::text from public.portal_incident('00000000-0000-0000-0000-0000000241a1')),
  row('P24 Officer A', 1)::text,
  'portal_incident: an approved report at their site, with its photo'
);
select is(
  (select array_agg(row(entry_count, photo_count)::text) from public.portal_activity_reports('2025-01-01', '2025-06-01')),
  array[row(1, 1)::text],
  'portal_activity_reports: their report only, handover not counted'
);
select is(
  (select array_agg(description) from public.portal_activity_entries('00000000-0000-0000-0000-000000024da1')),
  array['Gate checked'],
  'portal_activity_entries: handover notes stay internal'
);
select is(
  (select count(*)::int from public.portal_activity_entries('00000000-0000-0000-0000-000000024db1'))
  + (select count(*)::int from public.portal_activity_report('00000000-0000-0000-0000-000000024db1')),
  0,
  '...and another client''s activity report is hidden'
);
select is(
  (select row(title, acknowledged -> 0 ->> 'name', jsonb_array_length(not_acknowledged))::text from public.portal_post_orders()),
  row('Gate rules', 'P24 Officer A', 0)::text,
  'portal_post_orders: their post orders and who acknowledged them'
);
select is(
  (select row(approved_minutes, pending_minutes, shifts_worked, shifts_missed)::text
     from public.portal_hours('2025-04-01', '2025-04-30')),
  row(480::bigint, 0::bigint, 1, 1)::text,
  'portal_hours: approved hours, worked and missed shifts for their site'
);
select ok(
  public.portal_can_read_file('incident-photos', '00000000-0000-0000-0000-0000000240a1/00000000-0000-0000-0000-0000000241a1/a.jpg')
  and public.portal_can_read_file('dar-photos', '00000000-0000-0000-0000-0000000240a1/00000000-0000-0000-0000-000000024da1/p.jpg'),
  'photos of their approved incident and activity entries are readable'
);
select ok(
  not public.portal_can_read_file('incident-photos', '00000000-0000-0000-0000-0000000240a1/00000000-0000-0000-0000-0000000241a2/s.jpg')
  and not public.portal_can_read_file('incident-photos', '00000000-0000-0000-0000-0000000240b1/00000000-0000-0000-0000-0000000241b1/b.jpg')
  and not public.portal_can_read_file('dar-photos', '00000000-0000-0000-0000-0000000240a1/00000000-0000-0000-0000-000000024da1/h.jpg'),
  '...but not a submitted report''s, another client''s or a handover photo'
);
select is(
  (select count(*)::int from public.sites)
  + (select count(*)::int from public.clients)
  + (select count(*)::int from public.shifts)
  + (select count(*)::int from public.incidents)
  + (select count(*)::int from public.incident_photos)
  + (select count(*)::int from public.daily_activity_reports)
  + (select count(*)::int from public.dar_entries)
  + (select count(*)::int from public.post_orders)
  + (select count(*)::int from public.timesheet_entries)
  + (select count(*)::int from public.attendance_events)
  + (select count(*)::int from public.profiles)
  + (select count(*)::int from public.client_users)
  + (select count(*)::int from public.settings)
  + (select count(*)::int from public.notifications)
  + (select count(*)::int from public.sos_alerts)
  + (select count(*)::int from public.conversations)
  + (select count(*)::int from public.lessons)
  + (select count(*)::int from public.form_templates),
  0,
  'a client reads nothing through the tables, not even their own profile'
);
select throws_ok(
  $$ select public.start_direct_conversation('00000000-0000-0000-0000-0000000240e1') $$,
  '42501', null,
  'a client can''t use staff/officer functions (e.g. start a chat)'
);

-- ---------------------------------------------------------------------------
-- Client B
-- ---------------------------------------------------------------------------

set local role postgres;
select pg_temp.login_as('00000000-0000-0000-0000-0000000240cb', 'aal1');
set local role authenticated;

select is(
  (select array_agg(name) from public.portal_sites()),
  array['P24 Site B'],
  'client B sees only site B'
);
select is(
  (select array_agg(summary) from public.portal_incidents('2025-01-01', '2025-06-01')),
  array['Approved at B'],
  '...and only site B''s approved incidents'
);
select is(
  (select array_agg(title) from public.portal_post_orders()),
  array['B rules'],
  '...and only site B''s post orders'
);

-- ---------------------------------------------------------------------------
-- Not clients
-- ---------------------------------------------------------------------------

set local role postgres;
select pg_temp.login_as('00000000-0000-0000-0000-0000000240a1');
set local role authenticated;
select throws_ok($$ select * from public.portal_sites() $$, '42501', 'Not allowed', 'an officer can''t use the portal');

set local role postgres;
select pg_temp.login_as('00000000-0000-0000-0000-0000000240f1');
set local role authenticated;
select throws_ok($$ select * from public.portal_incidents('2025-01-01', '2025-06-01') $$, '42501', 'Not allowed', 'nor can an admin');
select is(
  public.portal_can_read_file('incident-photos', '00000000-0000-0000-0000-0000000240a1/00000000-0000-0000-0000-0000000241a1/a.jpg'),
  false,
  'portal_can_read_file is false for non-clients (staff use their own policies)'
);

-- An invited account that was never linked has the default officer role: not a client.
set local role postgres;
select pg_temp.login_as('00000000-0000-0000-0000-0000000240cc', 'aal1');
set local role authenticated;
select is(public.portal_client_id(), null, 'an unlinked account has no portal access');

-- ---------------------------------------------------------------------------
-- Suspended client
-- ---------------------------------------------------------------------------

set local role postgres;
update public.profiles set employment_status = 'suspended' where id = '00000000-0000-0000-0000-0000000240ca';
-- Old token, still saying active: the live profile wins.
select set_config('request.jwt.claims', jsonb_build_object(
  'sub', '00000000-0000-0000-0000-0000000240ca', 'role', 'authenticated', 'aal', 'aal1',
  'user_role', 'client', 'employment_status', 'active')::text, true);
set local role authenticated;
select throws_ok($$ select * from public.portal_sites() $$, '42501', 'Not allowed', 'a suspended client loses access at once');
select is(
  public.portal_can_read_file('incident-photos', '00000000-0000-0000-0000-0000000240a1/00000000-0000-0000-0000-0000000241a1/a.jpg'),
  false,
  '...including photos'
);

set local role postgres;
select is(
  (select count(*)::int from public.audit_log where action = 'user_suspended' and target_id = '00000000-0000-0000-0000-0000000240ca'),
  1,
  'suspending a client login is audited like any account'
);

select * from finish();
rollback;
