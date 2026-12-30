-- App store review logins.
--
-- Every user has one registered phone, and only an admin can reset it. Google
-- and Apple reviewers sign in to ONE test login from several phones, at times
-- nobody at Deltacon knows, so all but the first would be refused.
--
-- A login listed here gives up its registered phone each time someone signs in
-- with its password, so the new phone can register. It still has one active
-- phone at a time and gets no other right: it is an ordinary officer. Every
-- other account works exactly as before.
--
-- The list can't be changed through the API, not even by an admin: only in the
-- project's SQL editor, with set_store_review_account(). Entries expire.

create table public.store_review_accounts (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
comment on table public.store_review_accounts is
  'Test logins for app store reviewers: a new sign-in may replace the registered phone until expires_at.';

alter table public.store_review_accounts enable row level security;
revoke all on public.store_review_accounts from public, anon, authenticated, service_role;
grant select on public.store_review_accounts to authenticated;
create policy "store_review_accounts: admins read"
  on public.store_review_accounts for select to authenticated
  using ((select public.is_active_user()) and (select public.auth_role()) = 'admin');

-- SQL editor only. p_days = 0 ends the exception now.
create function public.set_store_review_account(p_email text, p_days integer default 90)
returns text
language plpgsql
set search_path = ''
as $$
declare
  v_user uuid;
  v_expires timestamptz;
begin
  if p_days is null or p_days < 0 or p_days > 365 then
    raise exception 'Days must be between 0 and 365' using errcode = '22023';
  end if;
  select p.id into v_user
    from auth.users u
    join public.profiles p on p.id = u.id
   where lower(u.email) = lower(btrim(p_email))
     and p.role = 'officer' and p.employment_status = 'active';
  if v_user is null then
    raise exception 'No active officer has this email' using errcode = 'P0002';
  end if;

  if p_days = 0 then
    delete from public.store_review_accounts where user_id = v_user;
    return 'Ended: this login is back to one phone';
  end if;

  v_expires := now() + make_interval(days => p_days);
  insert into public.store_review_accounts (user_id, expires_at) values (v_user, v_expires)
  on conflict (user_id) do update set expires_at = excluded.expires_at;
  return 'Store review login until ' || to_char(v_expires, 'YYYY-MM-DD');
end;
$$;
revoke execute on function public.set_store_review_account(text, integer)
  from public, anon, authenticated, service_role;

-- A new session of a listed login releases its phone. The app then finds no
-- registered phone and registers the one in use.
create function public.release_store_review_phone()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  begin
    if exists (
      select 1
        from public.store_review_accounts a
        join public.profiles p on p.id = a.user_id
       where a.user_id = new.user_id and a.expires_at > now()
         -- Never staff, even if the account's role was changed later.
         and p.role = 'officer' and p.employment_status = 'active'
    ) then
      update public.user_devices
         set revoked_at = greatest(now(), registered_at)
       where user_id = new.user_id and revoked_at is null;
    end if;
  exception when others then
    -- This runs for every sign-in: a problem here must not stop anyone.
    raise warning 'release_store_review_phone: %', sqlerrm;
  end;
  return null;
end;
$$;
revoke execute on function public.release_store_review_phone()
  from public, anon, authenticated;

create trigger release_store_review_phone
  after insert on auth.sessions
  for each row execute function public.release_store_review_phone();
