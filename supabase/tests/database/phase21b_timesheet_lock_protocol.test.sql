-- Phase 21b tests: pay-period locking and timesheet writers share one lock
-- protocol (advisory locks per work date: writers shared, lock_pay_period
-- exclusive). One pgTAP transaction can't run two sessions, so these check that
-- each path TAKES the right lock (pg_locks for this backend) and still behaves
-- as before around a locked period. Run with: pnpm db:test
--
-- Fixture entries are inserted with the guard trigger disabled, so that no
-- lock is held on their dates before the function under test runs.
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

select plan(15);

-- UTC: work_date = the UTC day the shift starts.
update public.settings set time_zone = 'UTC';

-- ---------------------------------------------------------------------------
-- Fixtures
-- ---------------------------------------------------------------------------

insert into auth.users (id, email, raw_app_meta_data, raw_user_meta_data) values
  ('00000000-0000-0000-0000-00000021b0a1', 'p21b.officer@test.local', '{"role":"officer","employment_status":"active"}', '{"full_name":"P21b Officer"}'),
  ('00000000-0000-0000-0000-00000021b0e1', 'p21b.supervisor@test.local', '{"role":"supervisor","employment_status":"active"}', '{"full_name":"P21b Supervisor"}'),
  ('00000000-0000-0000-0000-00000021b0f1', 'p21b.admin@test.local', '{"role":"admin","employment_status":"active"}', '{"full_name":"P21b Admin"}');

insert into public.clients (id, name) values ('00000000-0000-0000-0000-00000021bc01', 'P21b Client');
insert into public.sites (id, client_id, name) values
  ('00000000-0000-0000-0000-00000021b5e1', '00000000-0000-0000-0000-00000021bc01', 'P21b Site');
insert into public.site_assignments (site_id, officer_id) values
  ('00000000-0000-0000-0000-00000021b5e1', '00000000-0000-0000-0000-00000021b0a1');

-- One shift per day, 08:00-16:00 UTC, March 2025 (long past: periods can lock).
insert into public.shifts (id, site_id, officer_id, starts_at, ends_at, status) values
  -- C1 2025-03-02: corrected
  ('00000000-0000-0000-0000-00000021b001', '00000000-0000-0000-0000-00000021b5e1', '00000000-0000-0000-0000-00000021b0a1', '2025-03-02 08:00+00', '2025-03-02 16:00+00', 'completed'),
  -- P1 2025-03-03, P2 2025-03-04: approved in bulk
  ('00000000-0000-0000-0000-00000021b002', '00000000-0000-0000-0000-00000021b5e1', '00000000-0000-0000-0000-00000021b0a1', '2025-03-03 08:00+00', '2025-03-03 16:00+00', 'completed'),
  ('00000000-0000-0000-0000-00000021b003', '00000000-0000-0000-0000-00000021b5e1', '00000000-0000-0000-0000-00000021b0a1', '2025-03-04 08:00+00', '2025-03-04 16:00+00', 'completed'),
  -- T1 2025-03-05: attendance arrives
  ('00000000-0000-0000-0000-00000021b004', '00000000-0000-0000-0000-00000021b5e1', '00000000-0000-0000-0000-00000021b0a1', '2025-03-05 08:00+00', '2025-03-05 16:00+00', 'completed'),
  -- M1 2025-03-06: marked missed
  ('00000000-0000-0000-0000-00000021b005', '00000000-0000-0000-0000-00000021b5e1', '00000000-0000-0000-0000-00000021b0a1', '2025-03-06 08:00+00', '2025-03-06 16:00+00', 'scheduled'),
  -- L1 2025-03-10, L2 2025-03-11: in the period that gets locked (10-12 Mar)
  ('00000000-0000-0000-0000-00000021b006', '00000000-0000-0000-0000-00000021b5e1', '00000000-0000-0000-0000-00000021b0a1', '2025-03-10 08:00+00', '2025-03-10 16:00+00', 'completed'),
  ('00000000-0000-0000-0000-00000021b007', '00000000-0000-0000-0000-00000021b5e1', '00000000-0000-0000-0000-00000021b0a1', '2025-03-11 08:00+00', '2025-03-11 16:00+00', 'completed');

alter table public.timesheet_entries disable trigger timesheet_entries_guard_locked;
insert into public.timesheet_entries (
  id, shift_id, officer_id, site_id, work_date, original_clock_in_at, original_clock_out_at, status
) values
  ('00000000-0000-0000-0000-00000021be01', '00000000-0000-0000-0000-00000021b001', '00000000-0000-0000-0000-00000021b0a1', '00000000-0000-0000-0000-00000021b5e1', '2025-03-02', '2025-03-02 08:10+00', '2025-03-02 16:00+00', 'pending'),
  ('00000000-0000-0000-0000-00000021be02', '00000000-0000-0000-0000-00000021b002', '00000000-0000-0000-0000-00000021b0a1', '00000000-0000-0000-0000-00000021b5e1', '2025-03-03', '2025-03-03 08:00+00', '2025-03-03 16:00+00', 'pending'),
  ('00000000-0000-0000-0000-00000021be03', '00000000-0000-0000-0000-00000021b003', '00000000-0000-0000-0000-00000021b0a1', '00000000-0000-0000-0000-00000021b5e1', '2025-03-04', '2025-03-04 08:00+00', '2025-03-04 16:00+00', 'pending'),
  ('00000000-0000-0000-0000-00000021be06', '00000000-0000-0000-0000-00000021b006', '00000000-0000-0000-0000-00000021b0a1', '00000000-0000-0000-0000-00000021b5e1', '2025-03-10', '2025-03-10 08:00+00', '2025-03-10 16:00+00', 'approved'),
  ('00000000-0000-0000-0000-00000021be07', '00000000-0000-0000-0000-00000021b007', '00000000-0000-0000-0000-00000021b0a1', '00000000-0000-0000-0000-00000021b5e1', '2025-03-11', '2025-03-11 08:00+00', null, 'approved');
alter table public.timesheet_entries enable trigger timesheet_entries_guard_locked;

insert into public.pay_periods (id, starts_on, ends_on) values
  ('00000000-0000-0000-0000-00000021bd01', '2025-03-10', '2025-03-12');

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

-- Modes of this backend's protocol locks on these dates (one row per date
-- held; ShareLock for writers, ExclusiveLock for lock_pay_period).
create function pg_temp.date_locks(p_from date, p_to date, p_mode text) returns integer
language sql as $$
  select count(*)::int from pg_catalog.pg_locks l
   where l.locktype = 'advisory' and l.pid = pg_catalog.pg_backend_pid()
     and l.classid = 72100821 and l.objsubid = 2 and l.granted and l.mode = p_mode
     and l.objid::int between p_from - date '2000-01-01' and p_to - date '2000-01-01'
$$;

-- ---------------------------------------------------------------------------
-- The helper is internal
-- ---------------------------------------------------------------------------

select ok(
  not has_function_privilege('authenticated', 'public.lock_timesheet_dates(date[], boolean)', 'execute')
  and not has_function_privilege('anon', 'public.lock_timesheet_dates(date[], boolean)', 'execute'),
  'API roles cannot call lock_timesheet_dates'
);

select is(pg_temp.date_locks('2025-03-01', '2025-03-31', 'ShareLock')
          + pg_temp.date_locks('2025-03-01', '2025-03-31', 'ExclusiveLock'), 0,
  'no protocol lock is held before the tests (fixtures bypassed the guard)');

-- ---------------------------------------------------------------------------
-- Writers take a shared lock on their work date
-- ---------------------------------------------------------------------------

select pg_temp.login_as('00000000-0000-0000-0000-00000021b0e1');
set local role authenticated;

select lives_ok(
  $$ select public.correct_timesheet_entry('00000000-0000-0000-0000-00000021be01',
       '2025-03-02 08:00+00', '2025-03-02 16:00+00', 'Phone clock was late') $$,
  'a supervisor corrects an entry'
);

set local role postgres;
select is(pg_temp.date_locks('2025-03-02', '2025-03-02', 'ShareLock'), 1,
  'correct_timesheet_entry takes the shared lock on the entry''s work date');

set local role authenticated;
select is(
  public.approve_timesheet_entries(array[
    '00000000-0000-0000-0000-00000021be02', '00000000-0000-0000-0000-00000021be03'
  ]::uuid[]),
  2,
  'a supervisor approves two entries'
);

set local role postgres;
select is(pg_temp.date_locks('2025-03-03', '2025-03-04', 'ShareLock'), 2,
  'approve_timesheet_entries takes the shared lock on every work date it touches');

insert into public.attendance_events (shift_id, officer_id, type, recorded_at, device_time, latitude, longitude, device_id, flags, accepted) values
  ('00000000-0000-0000-0000-00000021b004', '00000000-0000-0000-0000-00000021b0a1', 'clock_in', '2025-03-05 08:00+00', null, 29.7, -95.3, 'p', '{}', true);

select is(pg_temp.date_locks('2025-03-05', '2025-03-05', 'ShareLock'), 1,
  'attendance reaching the timesheet takes the shared lock on the shift''s work date');

update public.shifts set status = 'missed' where id = '00000000-0000-0000-0000-00000021b005';

select ok(
  pg_temp.date_locks('2025-03-06', '2025-03-06', 'ShareLock') = 1
  and exists (select 1 from public.timesheet_entries where shift_id = '00000000-0000-0000-0000-00000021b005'),
  'a missed shift takes the shared lock and still gets its entry'
);

-- ---------------------------------------------------------------------------
-- lock_pay_period takes the exclusive lock on every date of the period
-- ---------------------------------------------------------------------------

select is(pg_temp.date_locks('2025-03-10', '2025-03-12', 'ShareLock')
          + pg_temp.date_locks('2025-03-10', '2025-03-12', 'ExclusiveLock'), 0,
  'nothing holds the period''s dates yet');

select pg_temp.login_as('00000000-0000-0000-0000-00000021b0f1');
set local role authenticated;

select is(
  (public.lock_pay_period('00000000-0000-0000-0000-00000021bd01')).status::text,
  'locked',
  'an admin locks the period (every entry approved)'
);

set local role postgres;
select is(pg_temp.date_locks('2025-03-10', '2025-03-12', 'ExclusiveLock'), 3,
  'lock_pay_period took the exclusive lock on all three dates, including one with no entries');

-- ---------------------------------------------------------------------------
-- After the lock, writers still behave as before
-- ---------------------------------------------------------------------------

insert into public.attendance_events (shift_id, officer_id, type, recorded_at, device_time, latitude, longitude, device_id, flags, accepted) values
  ('00000000-0000-0000-0000-00000021b007', '00000000-0000-0000-0000-00000021b0a1', 'clock_out', '2025-03-11 16:00+00', null, 29.7, -95.3, 'p', '{}', true);

select is(
  (select status::text || ':' || coalesce(original_clock_out_at::text, 'none')
     from public.timesheet_entries where id = '00000000-0000-0000-0000-00000021be07'),
  'approved:none',
  'late attendance for a locked date is kept but skipped quietly (no error, entry untouched)'
);

select pg_temp.login_as('00000000-0000-0000-0000-00000021b0e1');
set local role authenticated;

select throws_ok(
  $$ select public.correct_timesheet_entry('00000000-0000-0000-0000-00000021be06',
       '2025-03-10 08:00+00', '2025-03-10 15:00+00', 'Left early') $$,
  'P0001',
  'This pay period is locked',
  'a correction in the locked period is refused'
);

select is(
  public.approve_timesheet_entries(array['00000000-0000-0000-0000-00000021be06']::uuid[]),
  0,
  'approval skips entries in the locked period'
);

set local role postgres;
select throws_ok(
  $$ update public.timesheet_entries set status = 'pending'
      where id = '00000000-0000-0000-0000-00000021be06' $$,
  'P0001',
  'This pay period is locked',
  'the guard (which takes the lock too) still refuses any direct change'
);

select * from finish();
rollback;
