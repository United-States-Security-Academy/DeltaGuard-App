-- Phase 24c: client portal logins are not chat contacts.
--
-- Staff's contact list (chat_contacts) listed every active profile, which
-- now includes client logins, and add_members_internal would add them to a
-- group. They could never read it (is_active_user() is false for clients), but
-- they must not appear in the console's messaging at all.

create or replace function public.chat_contacts()
returns table (user_id uuid, full_name text, role public.user_role)
language sql
stable
security definer
set search_path = ''
as $$
  select p.id, p.full_name, p.role
    from public.profiles p
   where public.is_active_user()
     and p.id <> auth.uid()
     and p.employment_status = 'active'
     and p.role <> 'client'
     and (public.is_staff() or p.role = 'supervisor')
   order by p.full_name
$$;

create or replace function public.add_members_internal(
  p_conversation_id uuid,
  p_user_ids uuid[],
  p_added_by uuid
)
returns uuid[]
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_added uuid[];
begin
  with inserted as (
    insert into public.conversation_members (conversation_id, user_id, added_by)
    select p_conversation_id, p.id, p_added_by
      from public.profiles p
     where p.id = any (p_user_ids) and p.employment_status = 'active' and p.role <> 'client'
    on conflict do nothing
    returning user_id
  )
  select coalesce(array_agg(user_id), '{}') into v_added from inserted;

  -- New members start with everything already sent marked as read.
  insert into public.conversation_reads (conversation_id, user_id, last_read_at)
  select p_conversation_id, u, now() from unnest(v_added) u
  on conflict (conversation_id, user_id) do update set last_read_at = excluded.last_read_at;

  return v_added;
end;
$$;
