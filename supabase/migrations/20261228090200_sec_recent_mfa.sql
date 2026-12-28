-- Security review M3: "enter your code again" enforced by the database.
--
-- The console asks for a fresh authenticator code before role, status and
-- phone changes, but only in Next.js: a stolen admin access token could make
-- the same changes straight through the API for up to an hour. These triggers
-- check when the code was entered (amr claim) for every API request.
-- The console allows 10 minutes; 12 here, so a slow request isn't refused.

create function public.has_recent_mfa()
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(public.has_mfa() and exists (
    select 1
      from jsonb_array_elements(
        case when jsonb_typeof(auth.jwt() -> 'amr') = 'array' then auth.jwt() -> 'amr' else '[]' end
      ) as a
     where a ->> 'method' = 'totp'
       and jsonb_typeof(a -> 'timestamp') = 'number'
       and to_timestamp((a ->> 'timestamp')::double precision) > now() - interval '12 minutes'
  ), false)
$$;
comment on function public.has_recent_mfa() is
  'True when this session''s authenticator code was entered in the last 12 minutes.';
revoke execute on function public.has_recent_mfa() from public, anon;
grant execute on function public.has_recent_mfa() to authenticated, service_role;

create function public.require_recent_mfa()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user in ('anon', 'authenticated') and not public.has_recent_mfa() then
    raise exception 'Confirm it''s you with your authenticator code, then try again'
      using errcode = 'DG030';
  end if;
  return coalesce(new, old);
end;
$$;
revoke execute on function public.require_recent_mfa() from public, anon, authenticated;

-- Names start with "zz": they run after the guards that refuse non-admins.
create trigger zz_profiles_recent_mfa_update
  before update on public.profiles for each row
  when (new.role is distinct from old.role
        or new.employment_status is distinct from old.employment_status)
  execute function public.require_recent_mfa();
create trigger zz_profiles_recent_mfa_write
  before insert or delete on public.profiles
  for each row execute function public.require_recent_mfa();

create trigger zz_user_devices_recent_mfa_update
  before update on public.user_devices for each row
  when (new.revoked_at is distinct from old.revoked_at
        or new.user_id is distinct from old.user_id
        or new.device_id is distinct from old.device_id)
  execute function public.require_recent_mfa();
create trigger zz_user_devices_recent_mfa_delete
  before delete on public.user_devices
  for each row execute function public.require_recent_mfa();
