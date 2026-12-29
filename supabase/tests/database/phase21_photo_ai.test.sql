-- Phase 21 tests: AI-assisted photo details on incident photos, the analysis
-- log and its rate limit.
-- Run with: pnpm db:test
begin;

set local role postgres;

create extension if not exists pgtap with schema extensions;

select set_config(
  'search_path',
  current_setting('search_path') || ', '
    || (select extnamespace::regnamespace::text from pg_extension where extname = 'pgtap'),
  true
);

select plan(28);

-- The privacy switches are off by default (phase 26).
update public.settings set location_enabled = true, ai_enabled = true;

-- ---------------------------------------------------------------------------
-- Fixtures (as postgres)
-- Site S: officers A and B assigned. Incidents: E1 ...21e001 (A, with details),
-- E2 ...21e002 (B, old-style call), E3 ...21e003 (A, refused attempts).
-- ---------------------------------------------------------------------------

insert into auth.users (id, email, raw_app_meta_data, raw_user_meta_data) values
  ('00000000-0000-0000-0000-0000000021a1', 'p21.officer.a@test.local', '{"role":"officer","employment_status":"active"}', '{"full_name":"P21 Officer A"}'),
  ('00000000-0000-0000-0000-0000000021b1', 'p21.officer.b@test.local', '{"role":"officer","employment_status":"active"}', '{"full_name":"P21 Officer B"}'),
  ('00000000-0000-0000-0000-0000000021f1', 'p21.admin@test.local', '{"role":"admin","employment_status":"active"}', '{"full_name":"P21 Admin"}');

insert into public.user_consents (user_id, version, agreed_at)
  select id, '2026-12-30', now() from public.profiles where id::text like '%0000000021__';

insert into public.clients (id, name) values ('00000000-0000-0000-0000-00000021c001', 'P21 Client');

insert into public.sites (id, client_id, name, latitude, longitude, active) values
  ('00000000-0000-0000-0000-00000021501e', '00000000-0000-0000-0000-00000021c001', 'P21 Site S', 29.7, -95.3, true);

insert into public.site_assignments (site_id, officer_id) values
  ('00000000-0000-0000-0000-00000021501e', '00000000-0000-0000-0000-0000000021a1'),
  ('00000000-0000-0000-0000-00000021501e', '00000000-0000-0000-0000-0000000021b1');

insert into storage.objects (bucket_id, name) values
  ('incident-photos', '00000000-0000-0000-0000-0000000021a1/00000000-0000-0000-0000-00000021e001/p1.jpg'),
  ('incident-photos', '00000000-0000-0000-0000-0000000021a1/00000000-0000-0000-0000-00000021e001/p2.jpg'),
  ('incident-photos', '00000000-0000-0000-0000-0000000021b1/00000000-0000-0000-0000-00000021e002/p1.jpg'),
  ('incident-photos', '00000000-0000-0000-0000-0000000021a1/00000000-0000-0000-0000-00000021e003/p1.jpg');
update public.upload_checks set status = 'clean'
 where bucket_id = 'incident-photos' and name like '00000000-0000-0000-0000-0000000021%';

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

-- One valid details entry for E3's photo, with one key replaced.
create function pg_temp.e3_details(patch jsonb) returns jsonb language sql as $$
  select jsonb_build_array(jsonb_build_object(
    'path', '00000000-0000-0000-0000-0000000021a1/00000000-0000-0000-0000-00000021e003/p1.jpg',
    'caption', 'A car parked by the gate.',
    'plate_numbers', '[]'::jsonb,
    'visible_text', '[]'::jsonb,
    'damage', null,
    'people_count', 0,
    'ai_assisted', true,
    'ai_edited', false
  ) || patch);
$$;

-- ---------------------------------------------------------------------------
-- Schema and privileges
-- ---------------------------------------------------------------------------

select is(
  (select count(*)::int from information_schema.columns
    where table_schema = 'public' and table_name = 'incident_photos'
      and column_name in ('caption', 'plate_numbers', 'visible_text', 'damage', 'people_count',
                          'ai_assisted', 'ai_edited')),
  7,
  'incident_photos has the seven new columns'
);

select ok(
  (select relrowsecurity from pg_class where oid = 'public.photo_analysis_log'::regclass),
  'RLS is enabled on photo_analysis_log'
);

select ok(
  not has_table_privilege('authenticated', 'public.photo_analysis_log', 'insert')
  and not has_table_privilege('authenticated', 'public.photo_analysis_log', 'update')
  and not has_table_privilege('authenticated', 'public.photo_analysis_log', 'delete'),
  'signed-in users cannot write the analysis log'
);

select ok(
  not has_table_privilege('authenticated', 'public.incident_photos', 'update'),
  'signed-in users still cannot update incident_photos directly'
);

select ok(
  not has_function_privilege('authenticated', 'public.photo_analysis_rate_limit(uuid)', 'execute')
  and not has_function_privilege('anon', 'public.photo_analysis_rate_limit(uuid)', 'execute')
  and has_function_privilege('service_role', 'public.photo_analysis_rate_limit(uuid)', 'execute'),
  'only the service role can count an analysis against the rate limit'
);

select ok(
  not has_function_privilege('authenticated',
    'public.photo_detail_text_list(jsonb, integer, integer, text)', 'execute'),
  'the details helper is internal'
);

select ok(
  not has_function_privilege('anon',
    'public.submit_incident(uuid, uuid, uuid, timestamptz, text, public.incident_severity, text, text, boolean, text[], jsonb)',
    'execute')
  and has_function_privilege('authenticated',
    'public.submit_incident(uuid, uuid, uuid, timestamptz, text, public.incident_severity, text, text, boolean, text[], jsonb)',
    'execute'),
  'submit_incident (new signature): officers yes, anon no'
);

-- ---------------------------------------------------------------------------
-- Submitting with details (officer A)
-- ---------------------------------------------------------------------------

select pg_temp.login_as('00000000-0000-0000-0000-0000000021a1');
set local role authenticated;

select is(
  (public.submit_incident(
    '00000000-0000-0000-0000-00000021e001', '00000000-0000-0000-0000-00000021501e', null,
    now() - interval '10 minutes', 'theft', 'medium', 'Car window broken.', null, false,
    array['00000000-0000-0000-0000-0000000021a1/00000000-0000-0000-0000-00000021e001/p1.jpg',
          '00000000-0000-0000-0000-0000000021a1/00000000-0000-0000-0000-00000021e001/p2.jpg'],
    jsonb_build_array(jsonb_build_object(
      'path', '00000000-0000-0000-0000-0000000021a1/00000000-0000-0000-0000-00000021e001/p1.jpg',
      'caption', '  Silver sedan with a broken rear window.  ',
      'plate_numbers', jsonb_build_array(' ABC 123 '),
      'visible_text', jsonb_build_array('NO PARKING', 'Gate 3'),
      'damage', 'Rear passenger window shattered',
      'people_count', 1,
      'ai_assisted', true,
      'ai_edited', true
    ))
  )).status::text,
  'submitted',
  'an officer submits a report with confirmed photo details'
);

select is(
  (select caption from public.incident_photos
    where storage_path = '00000000-0000-0000-0000-0000000021a1/00000000-0000-0000-0000-00000021e001/p1.jpg'),
  'Silver sedan with a broken rear window.',
  'the caption is stored trimmed'
);

select is(
  (select plate_numbers from public.incident_photos
    where storage_path = '00000000-0000-0000-0000-0000000021a1/00000000-0000-0000-0000-00000021e001/p1.jpg'),
  array['ABC 123'],
  'plate numbers are stored trimmed'
);

select is(
  (select row(visible_text, damage, people_count, ai_assisted, ai_edited)::text from public.incident_photos
    where storage_path = '00000000-0000-0000-0000-0000000021a1/00000000-0000-0000-0000-00000021e001/p1.jpg'),
  row(array['NO PARKING', 'Gate 3'], 'Rear passenger window shattered', 1, true, true)::text,
  'visible text, damage, people count and both flags are stored'
);

select is(
  (select row(caption, plate_numbers, visible_text, damage, people_count, ai_assisted, ai_edited)::text
     from public.incident_photos
    where storage_path = '00000000-0000-0000-0000-0000000021a1/00000000-0000-0000-0000-00000021e001/p2.jpg'),
  row(null::text, '{}'::text[], '{}'::text[], null::text, null::int, false, false)::text,
  'a photo without details keeps the defaults (not AI-assisted)'
);

select is(
  (public.submit_incident(
    '00000000-0000-0000-0000-00000021e001', '00000000-0000-0000-0000-00000021501e', null,
    now() - interval '10 minutes', 'theft', 'medium', 'Changed on retry', null, false,
    array['00000000-0000-0000-0000-0000000021a1/00000000-0000-0000-0000-00000021e001/p1.jpg'],
    pg_temp.e3_details('{}') -- wrong path: never looked at, the report is returned as it is
  )).description,
  'Car window broken.',
  'a retry of a submitted report returns it unchanged'
);

select is(
  (select caption from public.incident_photos
    where storage_path = '00000000-0000-0000-0000-0000000021a1/00000000-0000-0000-0000-00000021e001/p1.jpg'),
  'Silver sedan with a broken rear window.',
  'a retry does not change confirmed details'
);

-- ---------------------------------------------------------------------------
-- Refused details (officer A, report E3)
-- ---------------------------------------------------------------------------

select throws_ok(
  $$ select public.submit_incident(
       '00000000-0000-0000-0000-00000021e003', '00000000-0000-0000-0000-00000021501e', null,
       now(), 'theft', 'low', 'x', null, false, '{}', pg_temp.e3_details('{}')) $$,
  '22023', 'Photo details must belong to a photo in this report',
  'details for a photo not sent in this call are refused'
);

select throws_ok(
  $$ select public.submit_incident(
       '00000000-0000-0000-0000-00000021e003', '00000000-0000-0000-0000-00000021501e', null,
       now(), 'theft', 'low', 'x', null, false,
       array['00000000-0000-0000-0000-0000000021a1/00000000-0000-0000-0000-00000021e003/p1.jpg'],
       pg_temp.e3_details('{}') || pg_temp.e3_details('{}')) $$,
  '22023', 'Photo details must belong to a photo in this report',
  'two details entries for the same photo are refused'
);

select throws_ok(
  $$ select public.submit_incident(
       '00000000-0000-0000-0000-00000021e003', '00000000-0000-0000-0000-00000021501e', null,
       now(), 'theft', 'low', 'x', null, false,
       array['00000000-0000-0000-0000-0000000021a1/00000000-0000-0000-0000-00000021e003/p1.jpg'],
       pg_temp.e3_details('{"ai_assisted": false, "ai_edited": true}')) $$,
  '22023', 'Invalid photo details',
  'ai_edited without ai_assisted is refused'
);

select throws_ok(
  $$ select public.submit_incident(
       '00000000-0000-0000-0000-00000021e003', '00000000-0000-0000-0000-00000021501e', null,
       now(), 'theft', 'low', 'x', null, false,
       array['00000000-0000-0000-0000-0000000021a1/00000000-0000-0000-0000-00000021e003/p1.jpg'],
       pg_temp.e3_details('{"people_count": 2.5}')) $$,
  '22023', 'Photo people count: a whole number from 0 to 500',
  'a fractional people count is refused'
);

select throws_ok(
  $$ select public.submit_incident(
       '00000000-0000-0000-0000-00000021e003', '00000000-0000-0000-0000-00000021501e', null,
       now(), 'theft', 'low', 'x', null, false,
       array['00000000-0000-0000-0000-0000000021a1/00000000-0000-0000-0000-00000021e003/p1.jpg'],
       pg_temp.e3_details('{"people_count": -1}')) $$,
  '22023', 'Photo people count: a whole number from 0 to 500',
  'a negative people count is refused'
);

select throws_ok(
  $$ select public.submit_incident(
       '00000000-0000-0000-0000-00000021e003', '00000000-0000-0000-0000-00000021501e', null,
       now(), 'theft', 'low', 'x', null, false,
       array['00000000-0000-0000-0000-0000000021a1/00000000-0000-0000-0000-00000021e003/p1.jpg'],
       pg_temp.e3_details(jsonb_build_object('plate_numbers', jsonb_build_array(repeat('A', 21))))) $$,
  '22023', 'Plate numbers: entries must be 1 to 20 characters',
  'an over-long plate number is refused'
);

select throws_ok(
  $$ select public.submit_incident(
       '00000000-0000-0000-0000-00000021e003', '00000000-0000-0000-0000-00000021501e', null,
       now(), 'theft', 'low', 'x', null, false,
       array['00000000-0000-0000-0000-0000000021a1/00000000-0000-0000-0000-00000021e003/p1.jpg'],
       pg_temp.e3_details(jsonb_build_object('caption', repeat('a', 301)))) $$,
  '22023', 'Photo caption: 300 characters at most',
  'an over-long caption is refused'
);

select is(
  (select count(*)::int from public.incidents where id = '00000000-0000-0000-0000-00000021e003'),
  0,
  'refused submissions wrote nothing'
);

-- ---------------------------------------------------------------------------
-- Old callers (no p_photo_details): officer B
-- ---------------------------------------------------------------------------

-- login_as calls custom_access_token_hook, which authenticated can't execute.
set local role postgres;
select pg_temp.login_as('00000000-0000-0000-0000-0000000021b1');
set local role authenticated;

select is(
  (public.submit_incident(
    p_id => '00000000-0000-0000-0000-00000021e002',
    p_site_id => '00000000-0000-0000-0000-00000021501e',
    p_shift_id => null,
    p_occurred_at => now() - interval '5 minutes',
    p_category => 'trespass',
    p_severity => 'low',
    p_description => 'Person at the gate.',
    p_people_involved => null,
    p_police_called => false,
    p_photo_paths => array['00000000-0000-0000-0000-0000000021b1/00000000-0000-0000-0000-00000021e002/p1.jpg']
  )).status::text,
  'submitted',
  'a call without photo details (older app versions) still works'
);

-- ---------------------------------------------------------------------------
-- Analysis log
-- ---------------------------------------------------------------------------

set local role postgres;
insert into public.photo_analysis_log (officer_id, ok, error_code) values
  ('00000000-0000-0000-0000-0000000021a1', true, null),
  ('00000000-0000-0000-0000-0000000021a1', false, 'ai_failed');

select throws_ok(
  $$ insert into public.photo_analysis_log (officer_id, ok, error_code)
     values ('00000000-0000-0000-0000-0000000021a1', true, 'ai_failed') $$,
  '23514', null,
  'a successful entry cannot carry an error code'
);

select pg_temp.login_as('00000000-0000-0000-0000-0000000021a1');
set local role authenticated;

select is(
  (select count(*)::int from public.photo_analysis_log),
  0,
  'officers cannot read the analysis log, not even their own entries'
);

set local role postgres;
select pg_temp.login_as('00000000-0000-0000-0000-0000000021f1');
set local role authenticated;

select is(
  (select count(*)::int from public.photo_analysis_log
    where officer_id = '00000000-0000-0000-0000-0000000021a1'),
  2,
  'admins read the analysis log'
);

-- ---------------------------------------------------------------------------
-- Rate limit: 20 a day per officer
-- ---------------------------------------------------------------------------

set local role postgres;
set local role service_role;

select lives_ok(
  $$ select public.photo_analysis_rate_limit('00000000-0000-0000-0000-0000000021b1')
       from generate_series(1, 20) $$,
  '20 analyses in a day are allowed'
);

select throws_ok(
  $$ select public.photo_analysis_rate_limit('00000000-0000-0000-0000-0000000021b1') $$,
  'DG429', 'Too many requests. Wait a few minutes and try again',
  'the 21st analysis in the day is refused'
);

select * from finish();
rollback;
