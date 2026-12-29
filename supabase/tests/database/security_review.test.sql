-- Security review tests (findings H1, M1, M3, M4). Run with: pnpm db:test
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

select plan(45);

-- The privacy switches are off by default (phase 26).
update public.settings set location_enabled = true, ai_enabled = true;

-- ---------------------------------------------------------------------------
-- Fixtures
-- ---------------------------------------------------------------------------

insert into auth.users (id, email, raw_app_meta_data, raw_user_meta_data) values
  ('00000000-0000-0000-0000-0000005ec0a1', 'sec.o1@test.local', '{"role":"officer","employment_status":"active"}', '{"full_name":"Sec Officer One"}'),
  ('00000000-0000-0000-0000-0000005ec0a2', 'sec.o2@test.local', '{"role":"officer","employment_status":"active"}', '{"full_name":"Sec Officer Two"}'),
  ('00000000-0000-0000-0000-0000005ec0e1', 'sec.sup@test.local', '{"role":"supervisor","employment_status":"active"}', '{"full_name":"Sec Supervisor"}'),
  ('00000000-0000-0000-0000-0000005ec0f1', 'sec.admin@test.local', '{"role":"admin","employment_status":"active"}', '{"full_name":"Sec Admin"}');

insert into public.user_devices (user_id, device_id, platform) values
  ('00000000-0000-0000-0000-0000005ec0a1', 'sec-phone-1', 'ios');
update public.user_devices set integrity_status = 'verified', integrity_checked_at = now();

insert into public.clients (id, name) values ('00000000-0000-0000-0000-0000005ecc01', 'Sec Client');
insert into public.sites (id, client_id, name, address) values
  ('00000000-0000-0000-0000-0000005ecb01', '00000000-0000-0000-0000-0000005ecc01', 'Sec Site', '1 Test St');
insert into public.site_assignments (site_id, officer_id) values
  ('00000000-0000-0000-0000-0000005ecb01', '00000000-0000-0000-0000-0000005ec0a1'),
  ('00000000-0000-0000-0000-0000005ecb01', '00000000-0000-0000-0000-0000005ec0a2'),
  ('00000000-0000-0000-0000-0000005ecb01', '00000000-0000-0000-0000-0000005ec0e1');

insert into public.shifts (id, site_id, officer_id, starts_at, ends_at, status) values
  ('00000000-0000-0000-0000-0000005ecd01', '00000000-0000-0000-0000-0000005ecb01', '00000000-0000-0000-0000-0000005ec0a1', now() - interval '1 hour', now() + interval '1 hour', 'in_progress'),
  ('00000000-0000-0000-0000-0000005ecd02', '00000000-0000-0000-0000-0000005ecb01', '00000000-0000-0000-0000-0000005ec0a1', now() - interval '9 hours', now() - interval '8 hours', 'missed'),
  ('00000000-0000-0000-0000-0000005ecd03', '00000000-0000-0000-0000-0000005ecb01', '00000000-0000-0000-0000-0000005ec0a1', now() + interval '1 day', now() + interval '26 hours', 'acknowledged'),
  ('00000000-0000-0000-0000-0000005ecd04', '00000000-0000-0000-0000-0000005ecb01', '00000000-0000-0000-0000-0000005ec0a1', now() + interval '2 days', now() + interval '50 hours', 'scheduled'),
  ('00000000-0000-0000-0000-0000005ecd05', '00000000-0000-0000-0000-0000005ecb01', '00000000-0000-0000-0000-0000005ec0a2', now() - interval '5 minutes', now() + interval '1 hour', 'scheduled');

/** Signs in; `mfa_minutes` = how long ago the authenticator code was entered (null: no time in the token). */
create function pg_temp.login_as(uid uuid, mfa_minutes integer default 1) returns void
language sql security definer as $$
  select set_config(
    'request.jwt.claims',
    (public.custom_access_token_hook(jsonb_build_object(
      'user_id', uid,
      'claims', jsonb_build_object('sub', uid, 'role', 'authenticated', 'aal', 'aal2')
        || case when mfa_minutes is null then '{}'::jsonb else jsonb_build_object('amr', jsonb_build_array(
             jsonb_build_object('method', 'password', 'timestamp', extract(epoch from now())::bigint),
             jsonb_build_object('method', 'totp', 'timestamp',
               extract(epoch from now() - make_interval(mins => mfa_minutes))::bigint))) end
    )) -> 'claims')::text,
    true
  );
$$;

create function pg_temp.try_password(uid uuid, valid boolean) returns text
language sql security definer as $$
  select coalesce(r #>> '{error,http_code}', r ->> 'decision')
    from public.hook_password_verification_attempt(jsonb_build_object('user_id', uid, 'valid', valid)) r
$$;

-- ---------------------------------------------------------------------------
-- H1: wrong passwords per account
-- ---------------------------------------------------------------------------

select ok(
  not has_function_privilege('anon', 'public.hook_password_verification_attempt(jsonb)', 'execute')
  and not has_function_privilege('authenticated', 'public.hook_password_verification_attempt(jsonb)', 'execute')
  and has_function_privilege('supabase_auth_admin', 'public.hook_password_verification_attempt(jsonb)', 'execute'),
  'only Supabase Auth can call the password hook'
);
select is(pg_temp.try_password('00000000-0000-0000-0000-0000005ec0a1', false), 'continue', 'wrong password 1 is answered as usual');
select is(pg_temp.try_password('00000000-0000-0000-0000-0000005ec0a1', false), 'continue', 'wrong password 2');
select is(pg_temp.try_password('00000000-0000-0000-0000-0000005ec0a1', false), 'continue', 'wrong password 3');
select is(pg_temp.try_password('00000000-0000-0000-0000-0000005ec0a1', false), 'continue', 'wrong password 4');
select is(pg_temp.try_password('00000000-0000-0000-0000-0000005ec0a1', false), 'continue', 'wrong password 5');
select is(pg_temp.try_password('00000000-0000-0000-0000-0000005ec0a1', false), '429', 'the 6th try is refused');
select is(pg_temp.try_password('00000000-0000-0000-0000-0000005ec0a1', true), '429', '...even with the right password');
select is(pg_temp.try_password('00000000-0000-0000-0000-0000005ec0a2', true), 'continue', 'other accounts are not affected');

update public.password_failures set locked_until = now() - interval '1 second', first_failed_at = now() - interval '16 minutes';
select is(pg_temp.try_password('00000000-0000-0000-0000-0000005ec0a1', false), 'continue', 'after 15 minutes they can try again');
select is(
  (select failed_count from public.password_failures where user_id = '00000000-0000-0000-0000-0000005ec0a1'),
  1, '...with a new count'
);
select is(pg_temp.try_password('00000000-0000-0000-0000-0000005ec0a1', true), 'continue', 'the right password signs in');
select is(
  (select count(*)::int from public.password_failures where user_id = '00000000-0000-0000-0000-0000005ec0a1'),
  0, '...and clears the count'
);
select is(
  pg_temp.try_password('00000000-0000-0000-0000-0000005effff', false), 'continue',
  'a failure inside the hook (unknown user) never blocks Auth'
);

select is(
  public.hook_password_verification_attempt('{"user_id": "not-a-uuid", "valid": false}') ->> 'decision',
  'continue', '...and neither does an event it can''t read'
);
-- Calls that really overlap: apps/admin/src/__tests__/password-lockout.test.ts.
select ok(
  exists (
    select 1 from pg_locks l,
           hashtextextended('password_failures:00000000-0000-0000-0000-0000005ec0a1', 0) k
     where l.locktype = 'advisory' and l.pid = pg_backend_pid() and l.granted
       and l.classid::bigint = (k >> 32) & 4294967295 and l.objid::bigint = k & 4294967295
  ),
  'attempts on one account wait for each other (advisory lock until the transaction ends)'
);

-- ---------------------------------------------------------------------------
-- M1: shift status
-- ---------------------------------------------------------------------------

select pg_temp.login_as('00000000-0000-0000-0000-0000005ec0e1');
set local role authenticated;

select throws_ok(
  $$ update public.shifts set status = 'completed' where id = '00000000-0000-0000-0000-0000005ecd01' $$,
  '42501', null, 'a supervisor can''t end a running shift (it would cancel the welfare check)'
);
select throws_ok(
  $$ update public.shifts set status = 'completed' where id = '00000000-0000-0000-0000-0000005ecd02' $$,
  '42501', null, 'a supervisor can''t hide a missed shift'
);
select throws_ok(
  $$ update public.shifts set ends_at = now() where id = '00000000-0000-0000-0000-0000005ecd01' $$,
  '42501', null, 'a running shift can''t be moved'
);
select throws_ok(
  $$ update public.shifts set status = 'in_progress' where id = '00000000-0000-0000-0000-0000005ecd04' $$,
  '42501', null, 'a shift can''t be started without clocking in'
);
select throws_ok(
  $$ insert into public.shifts (site_id, officer_id, starts_at, ends_at, status)
     values ('00000000-0000-0000-0000-0000005ecb01', '00000000-0000-0000-0000-0000005ec0a1',
             now() + interval '5 days', now() + interval '122 hours', 'completed') $$,
  '42501', null, 'a new shift can only be scheduled'
);
select lives_ok(
  $$ insert into public.shifts (site_id, officer_id, starts_at, ends_at)
     values ('00000000-0000-0000-0000-0000005ecb01', '00000000-0000-0000-0000-0000005ec0a1',
             now() + interval '5 days', now() + interval '122 hours') $$,
  'scheduling still works'
);
select lives_ok(
  $$ update public.shifts set status = 'scheduled', starts_at = starts_at + interval '10 minutes'
      where id = '00000000-0000-0000-0000-0000005ecd03' $$,
  'editing an acknowledged shift still works'
);
select lives_ok(
  $$ update public.shifts set status = 'cancelled' where id = '00000000-0000-0000-0000-0000005ecd04' $$,
  'cancelling a shift that hasn''t started still works'
);
set local role postgres;
select is(
  (select status::text from public.shifts where id = '00000000-0000-0000-0000-0000005ecd04'),
  'cancelled', '...and is saved'
);

select pg_temp.login_as('00000000-0000-0000-0000-0000005ec0a1', null);
set local role authenticated;
select lives_ok(
  $$ select public.clock_event('00000000-0000-0000-0000-0000005ecd01', 'clock_in', 32.7, -96.8, 5, false, 'other-phone') $$,
  'a clock attempt from an unregistered phone is still recorded'
);

-- ---------------------------------------------------------------------------
-- M4: more rate limits
-- ---------------------------------------------------------------------------

select lives_ok(
  $$ select public.clock_event('00000000-0000-0000-0000-0000005ecd01', 'clock_in', 32.7, -96.8, 5, false, 'other-phone')
       from generate_series(1, 9) $$,
  '10 refused clock attempts an hour are kept'
);
select throws_ok(
  $$ select public.clock_event('00000000-0000-0000-0000-0000005ecd01', 'clock_in', 32.7, -96.8, 5, false, 'other-phone') $$,
  'DG429', null, 'the 11th is refused'
);
set local role postgres;

insert into public.conversations (id, type, name, created_by) values
  ('00000000-0000-0000-0000-0000005ece01', 'group', 'Sec group', '00000000-0000-0000-0000-0000005ec0f1');
insert into public.conversation_members (conversation_id, user_id) values
  ('00000000-0000-0000-0000-0000005ece01', '00000000-0000-0000-0000-0000005ec0a1');
set local role authenticated;
select lives_ok(
  $$ insert into public.messages (conversation_id, sender_id, body)
     select '00000000-0000-0000-0000-0000005ece01', '00000000-0000-0000-0000-0000005ec0a1', 'hi ' || i
       from generate_series(1, 30) i $$,
  '30 messages in a minute are allowed'
);
select throws_ok(
  $$ insert into public.messages (conversation_id, sender_id, body)
     values ('00000000-0000-0000-0000-0000005ece01', '00000000-0000-0000-0000-0000005ec0a1', 'one more') $$,
  'DG429', null, 'the 31st is refused'
);

select throws_ok(
  $$ select public.enforce_user_rate_limit('00000000-0000-0000-0000-0000005ec0a1', 'password_reset') $$,
  '42501', null, 'users can''t use up someone''s limits through the API'
);
set local role service_role;
select lives_ok(
  $$ select public.enforce_user_rate_limit('00000000-0000-0000-0000-0000005ec0a1', 'password_reset') from generate_series(1, 5) $$,
  '5 password reset emails an hour are allowed'
);
select throws_ok(
  $$ select public.enforce_user_rate_limit('00000000-0000-0000-0000-0000005ec0a1', 'password_reset') $$,
  'DG429', null, 'the 6th is refused'
);
select throws_ok(
  $$ select public.enforce_user_rate_limit('00000000-0000-0000-0000-0000005ec0a1', 'sos_raise') $$,
  '22023', null, 'only the listed actions can be counted this way'
);
set local role postgres;

-- Uploads: all buckets together; admins have their own, higher limit.
insert into storage.objects (bucket_id, name, owner_id)
select case when i % 2 = 0 then 'dar-photos' else 'incident-photos' end,
       'sec/' || i || '.jpg', u
  from generate_series(1, 20) i,
       unnest(array['00000000-0000-0000-0000-0000005ec0a2', '00000000-0000-0000-0000-0000005ec0f1']) u
on conflict do nothing;
insert into storage.objects (bucket_id, name, owner_id)
select 'dar-photos', 'sec/admin-' || i || '.jpg', '00000000-0000-0000-0000-0000005ec0f1' from generate_series(1, 25) i;
insert into storage.objects (bucket_id, name, owner_id)
select 'dar-photos', 'sec/o2-' || i || '.jpg', '00000000-0000-0000-0000-0000005ec0a2' from generate_series(1, 20) i;
select pg_temp.login_as('00000000-0000-0000-0000-0000005ec0a2', null);
set local role authenticated;
select throws_ok(
  $$ select public.storage_upload_allowed('incident-photos') $$,
  'DG429', null, 'uploads to one bucket count for the others too'
);
select pg_temp.login_as('00000000-0000-0000-0000-0000005ec0f1');
select ok(public.storage_upload_allowed('form-templates'), 'an admin publishing a long form is not stopped at 20');
set local role postgres;

-- ---------------------------------------------------------------------------
-- M3: a fresh authenticator code, in the database
-- ---------------------------------------------------------------------------

select pg_temp.login_as('00000000-0000-0000-0000-0000005ec0f1', 30);
set local role authenticated;
select throws_ok(
  $$ update public.profiles set role = 'admin' where id = '00000000-0000-0000-0000-0000005ec0a2' $$,
  'DG030', null, 'an old code can''t change a role through the API'
);
select throws_ok(
  $$ update public.profiles set employment_status = 'terminated' where id = '00000000-0000-0000-0000-0000005ec0a2' $$,
  'DG030', null, '...or suspend / terminate'
);
select throws_ok(
  $$ update public.user_devices set revoked_at = now() where user_id = '00000000-0000-0000-0000-0000005ec0a1' $$,
  'DG030', null, '...or reset a phone'
);
select throws_ok(
  $$ delete from public.user_devices where user_id = '00000000-0000-0000-0000-0000005ec0a1' $$,
  'DG030', null, '...or remove one'
);
select lives_ok(
  $$ update public.profiles set phone = '+12145550111' where id = '00000000-0000-0000-0000-0000005ec0a2' $$,
  'other profile changes don''t need a fresh code'
);
select pg_temp.login_as('00000000-0000-0000-0000-0000005ec0f1', null);
select throws_ok(
  $$ update public.profiles set role = 'admin' where id = '00000000-0000-0000-0000-0000005ec0a2' $$,
  'DG030', null, 'a token that doesn''t say when is refused'
);
select pg_temp.login_as('00000000-0000-0000-0000-0000005ec0f1', 2);
select lives_ok(
  $$ update public.profiles set role = 'supervisor' where id = '00000000-0000-0000-0000-0000005ec0a2' $$,
  'a fresh code can change a role'
);
select lives_ok(
  $$ update public.user_devices set revoked_at = now() where user_id = '00000000-0000-0000-0000-0000005ec0a1' $$,
  '...and reset a phone'
);
set local role postgres;

select ok(
  (select bool_and(r.max_hits > 0 and r.window_seconds > 0)
     from unnest(array['login_failed', 'password_reset', 'upload', 'upload_admin', 'photo_analysis',
                       'form_pdf', 'message_send', 'clock_refused']) a
     left join lateral public.rate_limit_rule(a) r on true),
  'every limit is set in rate_limit_rule()'
);

select * from finish();
rollback;
