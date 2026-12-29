-- Phase 26 tests: privacy consent, the location / AI / retention switches.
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

select plan(32);

insert into auth.users (id, email, raw_app_meta_data, raw_user_meta_data) values
  ('00000000-0000-0000-0000-0000000026a1', 'p26.a@test.local', '{"role":"officer","employment_status":"active"}', '{"full_name":"P26 Officer A"}'),
  ('00000000-0000-0000-0000-0000000026b1', 'p26.b@test.local', '{"role":"officer","employment_status":"active"}', '{"full_name":"P26 Officer B"}'),
  ('00000000-0000-0000-0000-0000000026f1', 'p26.f@test.local', '{"role":"admin","employment_status":"active"}', '{"full_name":"P26 Admin"}');
update public.profiles set phone = '+12145550126' where id = '00000000-0000-0000-0000-0000000026f1';

insert into public.clients (id, name) values ('00000000-0000-0000-0000-00000026c001', 'P26 Client');
insert into public.sites (id, client_id, name, latitude, longitude) values
  ('00000000-0000-0000-0000-000000265001', '00000000-0000-0000-0000-00000026c001', 'P26 Site', 29.7, -95.3);
insert into public.site_assignments (site_id, officer_id) values
  ('00000000-0000-0000-0000-000000265001', '00000000-0000-0000-0000-0000000026a1'),
  ('00000000-0000-0000-0000-000000265001', '00000000-0000-0000-0000-0000000026b1');
insert into public.user_devices (user_id, device_id, platform) values
  ('00000000-0000-0000-0000-0000000026a1', 'p26-a', 'android'),
  ('00000000-0000-0000-0000-0000000026b1', 'p26-b', 'android');
insert into public.shifts (id, site_id, officer_id, starts_at, ends_at) values
  ('00000000-0000-0000-0000-0000002651a1', '00000000-0000-0000-0000-000000265001', '00000000-0000-0000-0000-0000000026a1', now() - interval '1 minute', now() + interval '8 hours'),
  ('00000000-0000-0000-0000-0000002651b1', '00000000-0000-0000-0000-000000265001', '00000000-0000-0000-0000-0000000026b1', now() - interval '1 minute', now() + interval '8 hours');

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

-- Switches -------------------------------------------------------------------
select ok(
  (select not location_enabled and not ai_enabled and not retention_enabled from public.settings),
  'every privacy switch is off by default'
);

-- Consent ----------------------------------------------------------------------
select pg_temp.login_as('00000000-0000-0000-0000-0000000026a1');
set local role authenticated;
select lives_ok($$select public.record_consent('2026-12-30', now() - interval '1 hour')$$, 'an officer agrees');
select lives_ok($$select public.record_consent('2026-12-30')$$, 'agreeing twice is harmless');
select is(
  (select agreed_at from public.user_consents where version = '2026-12-30'), now() - interval '1 hour',
  'the first record stands, with who, when and which version'
);
select lives_ok($$select public.record_consent('2027-01-01', now() + interval '1 day')$$, 'a newer version is a second record');
select is((select agreed_at from public.user_consents where version = '2027-01-01'), now(), 'a time in the future is not believed');
select throws_ok($$select public.record_consent('latest')$$, '23514', null, 'the version must be a date');
select throws_ok($$insert into public.user_consents values (auth.uid(), '2027-01-02', now(), now())$$, '42501', null, 'no direct writes');
select throws_ok($$update public.user_consents set agreed_at = now()$$, '42501', null, 'no changes');
select throws_ok($$delete from public.user_consents$$, '42501', null, 'no deletes');
with u as (update public.settings set location_enabled = true returning 1)
  select is((select count(*)::int from u), 0, 'an officer cannot flip a switch');
reset role;
select pg_temp.login_as('00000000-0000-0000-0000-0000000026b1');
set local role authenticated;
select is((select count(*)::int from public.user_consents), 0, 'others'' consents are private');
reset role;
select pg_temp.login_as('00000000-0000-0000-0000-0000000026f1');
set local role authenticated;
select is((select count(*)::int from public.user_consents where user_id::text like '%26a1'), 2, 'admins see who agreed');

-- AI -----------------------------------------------------------------------------
reset role;
select throws_ok($$select public.photo_analysis_rate_limit('00000000-0000-0000-0000-0000000026a1')$$, 'DG040', null, 'AI off: refused');
select pg_temp.login_as('00000000-0000-0000-0000-0000000026f1');
set local role authenticated;
update public.settings set ai_enabled = true;
reset role;
select lives_ok($$select public.photo_analysis_rate_limit('00000000-0000-0000-0000-0000000026a1')$$, 'AI on and agreed: allowed');
select throws_ok($$select public.photo_analysis_rate_limit('00000000-0000-0000-0000-0000000026b1')$$, 'DG040', null, 'AI on but not agreed: refused');
select is(
  (select details ->> 'ai' from public.audit_log
    where action = 'privacy_setting_changed' and actor_id = '00000000-0000-0000-0000-0000000026f1' order by id desc limit 1),
  'true', 'switching it on is in the audit log'
);

-- Location off -------------------------------------------------------------------
select pg_temp.login_as('00000000-0000-0000-0000-0000000026a1');
set local role authenticated;
select lives_ok(
  $$select public.clock_event('00000000-0000-0000-0000-0000002651a1', 'clock_in', null, null, null, false, 'p26-a')$$,
  'location off: clock-in without a position'
);
reset role;
select pg_temp.login_as('00000000-0000-0000-0000-0000000026b1');
set local role authenticated;
select lives_ok(
  $$select public.clock_event('00000000-0000-0000-0000-0000002651b1', 'clock_in', 10, 10, 5, false, 'p26-b')$$,
  'location off: an older app that still sends one is accepted'
);
select lives_ok(
  $$select public.raise_sos('00000000-0000-0000-0000-000000265051', 29.7, -95.3, 5)$$, 'location off: SOS still goes out'
);
select is(public.sos_location_update('00000000-0000-0000-0000-000000265051', 29.7, -95.3), false, 'its updates are ignored');
reset role;
select is(
  (select count(*)::int from public.attendance_events
    where officer_id::text like '%0000000026_1' and latitude is null and distance_from_site_m is null and not 'low_accuracy' = any (flags)),
  2, 'nothing sent was stored, and nothing is flagged'
);
select ok(
  (select a.latitude is null and not exists (select 1 from public.sos_locations l where l.alert_id = a.id)
     from public.sos_alerts a where a.id = '00000000-0000-0000-0000-000000265051'),
  'no position on the SOS'
);
select ok((select count(*) > 0 from public.sos_sms_outbox where alert_id = '00000000-0000-0000-0000-000000265051' and body <> ''), 'the SOS text has content');

-- A missed welfare check must still produce a text without a clock-in position.
insert into public.welfare_checks (id, shift_id, officer_id, site_id, policy, scheduled_at, status, prompted_at)
  values ('00000000-0000-0000-0000-000000265c01', '00000000-0000-0000-0000-0000002651a1', '00000000-0000-0000-0000-0000000026a1',
          '00000000-0000-0000-0000-000000265001', '{}', now(), 'calling', now());
select lives_ok(
  $$select public.welfare_escalate((select c from public.welfare_checks c where id = '00000000-0000-0000-0000-000000265c01'), now(), 'test')$$,
  'welfare escalation works without a clock-in position'
);

-- Location on --------------------------------------------------------------------
update public.settings set location_enabled = true;
select pg_temp.login_as('00000000-0000-0000-0000-0000000026a1');
set local role authenticated;
select throws_ok(
  $$select public.clock_event('00000000-0000-0000-0000-0000002651a1', 'clock_out', null, null, null, false, 'p26-a')$$,
  '22023', null, 'location on: a position is required again'
);
select ok((public.raise_sos('00000000-0000-0000-0000-000000265052', 29.7, -95.3, 5)).id is not null, 'location on: SOS with a position');
reset role;
select is((select latitude from public.sos_alerts where id = '00000000-0000-0000-0000-000000265052'), 29.7, 'the position is stored');

-- Retention ----------------------------------------------------------------------
update public.sos_alerts set created_at = now() - interval '2 years', status = 'resolved' where id = '00000000-0000-0000-0000-000000265052';
select public.purge_old_locations();
select is((select latitude from public.sos_alerts where id = '00000000-0000-0000-0000-000000265052'), 29.7, 'retention off: nothing is removed');
update public.settings set retention_enabled = true, retention_months = 12;
select public.purge_old_locations();
select ok(
  (select a.latitude is null
     and not exists (select 1 from public.sos_locations where alert_id = a.id)
     and not exists (select 1 from public.sos_events where alert_id = a.id and data ? 'latitude')
     and not exists (select 1 from public.sos_sms_outbox where alert_id = a.id and body like '%maps.google%')
     from public.sos_alerts a where a.id = '00000000-0000-0000-0000-000000265052'),
  'retention on: an old alert loses its position everywhere, but the alert stays'
);
select throws_ok($$update public.settings set retention_months = 0$$, '23514', null, 'at least one month');
select ok(not has_function_privilege('authenticated', 'public.purge_old_locations()', 'execute'), 'only the nightly job deletes');

select * from finish();
rollback;
