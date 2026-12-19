-- Phase 23a tests: per-site time zones. Company zone America/Chicago; site D
-- is in America/Denver (one hour behind), site C has no zone (= company).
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

select plan(13);

update public.settings set time_zone = 'America/Chicago';

insert into auth.users (id, email, raw_app_meta_data, raw_user_meta_data) values
  ('00000000-0000-0000-0000-00000023a0a1', 'p23a.officer@test.local', '{"role":"officer","employment_status":"active"}', '{"full_name":"P23a Officer"}'),
  ('00000000-0000-0000-0000-00000023a0e1', 'p23a.supervisor@test.local', '{"role":"supervisor","employment_status":"active"}', '{"full_name":"P23a Supervisor"}'),
  ('00000000-0000-0000-0000-00000023a0f1', 'p23a.admin@test.local', '{"role":"admin","employment_status":"active"}', '{"full_name":"P23a Admin"}');

insert into public.clients (id, name) values ('00000000-0000-0000-0000-00000023ac01', 'P23a Client');
insert into public.sites (id, client_id, name, time_zone) values
  ('00000000-0000-0000-0000-00000023a5d1', '00000000-0000-0000-0000-00000023ac01', 'P23a Denver site', 'America/Denver'),
  ('00000000-0000-0000-0000-00000023a5c1', '00000000-0000-0000-0000-00000023ac01', 'P23a Company-zone site', null);
insert into public.site_assignments (site_id, officer_id) values
  ('00000000-0000-0000-0000-00000023a5d1', '00000000-0000-0000-0000-00000023a0a1'),
  ('00000000-0000-0000-0000-00000023a5d1', '00000000-0000-0000-0000-00000023a0e1'),
  ('00000000-0000-0000-0000-00000023a5c1', '00000000-0000-0000-0000-00000023a0a1');

-- 2025-06-02 05:30Z = 00:30 on 2 Jun in Chicago (CDT) but 23:30 on 1 Jun in Denver (MDT).
insert into public.shifts (id, site_id, officer_id, starts_at, ends_at, status) values
  ('00000000-0000-0000-0000-00000023a5f1', '00000000-0000-0000-0000-00000023a5d1', '00000000-0000-0000-0000-00000023a0a1', '2025-06-02 05:30+00', '2025-06-02 13:30+00', 'in_progress'),
  ('00000000-0000-0000-0000-00000023a5f2', '00000000-0000-0000-0000-00000023a5c1', '00000000-0000-0000-0000-00000023a0a1', '2025-06-03 05:30+00', '2025-06-03 13:30+00', 'in_progress');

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

-- ---------------------------------------------------------------------------
-- Zone resolution
-- ---------------------------------------------------------------------------

select is(public.site_time_zone('00000000-0000-0000-0000-00000023a5d1'), 'America/Denver',
  'a site with its own zone uses it');
select is(public.site_time_zone('00000000-0000-0000-0000-00000023a5c1'), 'America/Chicago',
  'a site without one uses the company zone');

select is(public.shift_work_date('2025-06-02 05:30+00', '00000000-0000-0000-0000-00000023a5d1'), '2025-06-01'::date,
  'work date is the day the shift starts at the site (23:30 on 1 Jun in Denver)');
select is(public.shift_work_date('2025-06-02 05:30+00'), '2025-06-02'::date,
  '...while the one-argument version still uses the company zone (00:30 on 2 Jun in Chicago)');

select is(
  public.format_shift_time('2025-06-02 05:30+00', '2025-06-02 13:30+00', '00000000-0000-0000-0000-00000023a5d1'),
  'Sun 1 Jun 23:30–07:30',
  'shift times in notifications are in the site''s local time'
);
select is(
  public.welfare_local_time('2025-06-02 05:30+00', '00000000-0000-0000-0000-00000023a5d1'),
  '11:30 PM',
  'welfare alert times are in the site''s local time'
);
select ok(public.earliest_today() <= (now() at time zone 'America/Chicago')::date,
  'earliest_today is never after today in the company zone');

-- ---------------------------------------------------------------------------
-- Timesheets use the site zone
-- ---------------------------------------------------------------------------

insert into public.attendance_events (shift_id, officer_id, type, recorded_at, device_time, latitude, longitude, device_id, flags, accepted) values
  ('00000000-0000-0000-0000-00000023a5f1', '00000000-0000-0000-0000-00000023a0a1', 'clock_in', '2025-06-02 05:30+00', null, 31.8, -106.4, 'p', '{}', true),
  ('00000000-0000-0000-0000-00000023a5f2', '00000000-0000-0000-0000-00000023a0a1', 'clock_in', '2025-06-03 05:30+00', null, 32.8, -96.8, 'p', '{}', true);

select is(
  (select work_date from public.timesheet_entries where shift_id = '00000000-0000-0000-0000-00000023a5f1'),
  '2025-06-01'::date,
  'a clock-in at the Denver site lands on the Denver day'
);
select is(
  (select work_date from public.timesheet_entries where shift_id = '00000000-0000-0000-0000-00000023a5f2'),
  '2025-06-03'::date,
  'a clock-in at a company-zone site lands on the company day'
);

-- ---------------------------------------------------------------------------
-- Who can set it, and validation
-- ---------------------------------------------------------------------------

select throws_ok(
  $$ update public.sites set time_zone = 'Mars/Olympus' where id = '00000000-0000-0000-0000-00000023a5c1' $$,
  '22023', 'Unknown time zone: Mars/Olympus',
  'an unknown zone is refused'
);

select pg_temp.login_as('00000000-0000-0000-0000-00000023a0e1');
set local role authenticated;
select throws_ok(
  $$ update public.sites set time_zone = 'America/Phoenix' where id = '00000000-0000-0000-0000-00000023a5d1' $$,
  '42501', 'Only admins can change sites.time_zone',
  'a supervisor cannot change their site''s zone'
);

set local role postgres;
select pg_temp.login_as('00000000-0000-0000-0000-00000023a0f1');
set local role authenticated;
select lives_ok(
  $$ update public.sites set time_zone = 'America/Phoenix' where id = '00000000-0000-0000-0000-00000023a5d1' $$,
  'an admin can'
);
set local role postgres;
select is(public.site_time_zone('00000000-0000-0000-0000-00000023a5d1'), 'America/Phoenix',
  '...and it takes effect at once');

select * from finish();
rollback;
