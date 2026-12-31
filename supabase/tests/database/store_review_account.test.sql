-- App store review logins: only a listed officer gives up the registered phone
-- at a new sign-in.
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

select plan(17);

insert into auth.users (id, email, raw_app_meta_data, raw_user_meta_data) values
  ('00000000-0000-0000-0000-0000000027a1', 'review@test.local', '{"role":"officer","employment_status":"active"}', '{"full_name":"Store Reviewer"}'),
  ('00000000-0000-0000-0000-0000000027b1', 'officer@test.local', '{"role":"officer","employment_status":"active"}', '{"full_name":"Real Officer"}'),
  ('00000000-0000-0000-0000-0000000027f1', 'admin@test.local', '{"role":"admin","employment_status":"active"}', '{"full_name":"Admin"}');
insert into public.user_devices (user_id, device_id, platform) values
  ('00000000-0000-0000-0000-0000000027a1', 'review-1', 'android'),
  ('00000000-0000-0000-0000-0000000027b1', 'officer-1', 'android');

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
create function pg_temp.new_session(uid uuid) returns void language sql as $$
  insert into auth.sessions (id, user_id, created_at, updated_at, aal)
  values (gen_random_uuid(), uid, now(), now(), 'aal1');
$$;
create function pg_temp.active_phone(uid uuid) returns text language sql as $$
  select device_id from public.user_devices where user_id = uid and revoked_at is null;
$$;

-- Not listed: nothing changes.
select pg_temp.new_session('00000000-0000-0000-0000-0000000027a1');
select is(pg_temp.active_phone('00000000-0000-0000-0000-0000000027a1'), 'review-1',
  'a login that is not listed keeps its phone at a new sign-in');

-- Who may be listed.
select throws_ok($$select public.set_store_review_account('admin@test.local')$$, 'P0002', null, 'an admin cannot be listed');
select throws_ok($$select public.set_store_review_account('nobody@test.local')$$, 'P0002', null, 'an unknown email is refused');
select throws_ok($$select public.set_store_review_account('review@test.local', 366)$$, '22023', null, 'at most a year');
select lives_ok($$select public.set_store_review_account(' Review@test.local ', 90)$$, 'an officer login can be listed');

-- Listed: a new sign-in frees the place for the next phone.
select pg_temp.new_session('00000000-0000-0000-0000-0000000027a1');
select is(pg_temp.active_phone('00000000-0000-0000-0000-0000000027a1'), null, 'a new sign-in releases the phone');
select pg_temp.login_as('00000000-0000-0000-0000-0000000027a1');
set local role authenticated;
select lives_ok(
  $$insert into public.user_devices (user_id, device_id, platform) values ('00000000-0000-0000-0000-0000000027a1', 'review-2', 'ios')$$,
  'the reviewer registers a second phone');
select throws_ok(
  $$insert into public.user_devices (user_id, device_id, platform) values ('00000000-0000-0000-0000-0000000027a1', 'review-3', 'ios')$$,
  '23505', null, 'still one active phone at a time');
select throws_ok($$select public.set_store_review_account('officer@test.local')$$, '42501', null, 'officers cannot list anyone');
select is((select count(*)::int from public.store_review_accounts), 0, 'officers cannot read the list');
set local role postgres;

-- Real officers are untouched.
select pg_temp.new_session('00000000-0000-0000-0000-0000000027b1');
select is(pg_temp.active_phone('00000000-0000-0000-0000-0000000027b1'), 'officer-1', 'a real officer keeps their phone');

-- Not through the API, not even by an admin.
select pg_temp.login_as('00000000-0000-0000-0000-0000000027f1');
set local role authenticated;
select is((select count(*)::int from public.store_review_accounts), 1, 'admins can read the list');
select throws_ok(
  $$insert into public.store_review_accounts (user_id, expires_at) values ('00000000-0000-0000-0000-0000000027b1', now() + interval '1 day')$$,
  '42501', null, 'admins cannot add to it through the API');
set local role postgres;

-- Role changed later, expiry, and ending it.
update public.profiles set role = 'supervisor' where id = '00000000-0000-0000-0000-0000000027a1';
select pg_temp.new_session('00000000-0000-0000-0000-0000000027a1');
select is(pg_temp.active_phone('00000000-0000-0000-0000-0000000027a1'), 'review-2', 'no exception once the login is staff');
update public.profiles set role = 'officer' where id = '00000000-0000-0000-0000-0000000027a1';

update public.store_review_accounts set expires_at = now() - interval '1 second';
select pg_temp.new_session('00000000-0000-0000-0000-0000000027a1');
select is(pg_temp.active_phone('00000000-0000-0000-0000-0000000027a1'), 'review-2', 'no exception after it expires');

select lives_ok($$select public.set_store_review_account('review@test.local', 0)$$, 'it can be ended');
select is((select count(*)::int from public.store_review_accounts), 0, 'and is then gone');

select * from finish();
rollback;
