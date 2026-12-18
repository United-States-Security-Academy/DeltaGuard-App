-- Phase 21: AI-assisted photo analysis on incident photos.
--
-- The phone sends a photo to the Edge Function `analyze-photo`, which asks a
-- vision model what is visible and returns a suggestion. The officer accepts,
-- edits or dismisses each field; only what they confirmed reaches the
-- database, with the report (submit_incident's new p_photo_details).
--
--   incident_photos            new columns: caption, plate_numbers, visible_text,
--                              damage, people_count, ai_assisted, ai_edited.
--                              Existing columns unchanged. Still read-only to
--                              the API: written by submit_incident() only.
--   photo_analysis_log         one row per analysis request: officer, time,
--                              ok / error code. Never the image or the AI output.
--                              Written by the Edge Function (service role); admins read.
--   photo_analysis_rate_limit  30 analyses per officer per hour (DG429); service role only.
--   submit_incident()          + p_photo_details jsonb default '[]' (old callers unchanged).

-- ---------------------------------------------------------------------------
-- incident_photos: confirmed details
-- ---------------------------------------------------------------------------

alter table public.incident_photos
  add column caption text check (char_length(caption) between 1 and 300),
  add column plate_numbers text[] not null default '{}' check (cardinality(plate_numbers) <= 20),
  add column visible_text text[] not null default '{}' check (cardinality(visible_text) <= 30),
  add column damage text check (char_length(damage) between 1 and 500),
  add column people_count integer check (people_count between 0 and 500),
  add column ai_assisted boolean not null default false,
  add column ai_edited boolean not null default false,
  add constraint incident_photos_ai_edited_needs_assisted check (not ai_edited or ai_assisted);

comment on column public.incident_photos.caption is
  'Officer-confirmed caption (AI-assisted when ai_assisted). Null = none.';
comment on column public.incident_photos.ai_assisted is
  'The officer accepted or edited at least one AI suggestion for this photo.';
comment on column public.incident_photos.ai_edited is
  'The officer changed at least one AI suggestion before accepting it.';

-- ---------------------------------------------------------------------------
-- photo_analysis_log
-- ---------------------------------------------------------------------------

create table public.photo_analysis_log (
  id bigint generated always as identity primary key,
  -- No foreign key: entries outlive the people in them (like audit_log).
  officer_id uuid not null,
  at timestamptz not null default now(),
  ok boolean not null,
  error_code text check (char_length(error_code) <= 40),
  check (ok = (error_code is null))
);
comment on table public.photo_analysis_log is
  'AI photo analysis requests: who, when, success or failure. No image, no AI output.';
create index photo_analysis_log_officer_idx on public.photo_analysis_log (officer_id, at desc);
create index photo_analysis_log_at_idx on public.photo_analysis_log (at desc);

alter table public.photo_analysis_log enable row level security;
revoke all on public.photo_analysis_log from anon, authenticated;
grant select on public.photo_analysis_log to authenticated;
grant select, insert on public.photo_analysis_log to service_role;
grant usage on sequence public.photo_analysis_log_id_seq to service_role;

create policy "photo_analysis_log: admins read"
  on public.photo_analysis_log for select to authenticated
  using ((select public.is_active_user()) and (select public.auth_role()) = 'admin');

-- ---------------------------------------------------------------------------
-- Rate limit (called by analyze-photo with the service role, before the AI call)
-- ---------------------------------------------------------------------------

create function public.photo_analysis_rate_limit(p_officer uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_officer is null then
    raise exception 'Officer required' using errcode = '22023';
  end if;
  perform public.rate_limit_hit(p_officer, 'photo_analysis', 30, 3600);
end;
$$;
comment on function public.photo_analysis_rate_limit is
  'AI photo analysis: 30 per officer per hour (DG429 when used up). Service role only.';
revoke execute on function public.photo_analysis_rate_limit(uuid) from public, anon, authenticated;
grant execute on function public.photo_analysis_rate_limit(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- Helper: a jsonb array of strings -> text[] (trimmed, validated)
-- ---------------------------------------------------------------------------

create function public.photo_detail_text_list(
  p_value jsonb,
  p_max_items integer,
  p_max_length integer,
  p_label text
)
returns text[]
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_item jsonb;
  v_text text;
  v_out text[] := '{}';
begin
  if p_value is null or p_value = 'null'::jsonb then
    return v_out;
  end if;
  if jsonb_typeof(p_value) <> 'array' or jsonb_array_length(p_value) > p_max_items then
    raise exception '%: at most % entries', p_label, p_max_items using errcode = '22023';
  end if;
  for v_item in select value from jsonb_array_elements(p_value) loop
    if jsonb_typeof(v_item) <> 'string' then
      raise exception '%: invalid entry', p_label using errcode = '22023';
    end if;
    v_text := btrim(v_item #>> '{}');
    if char_length(v_text) not between 1 and p_max_length then
      raise exception '%: entries must be 1 to % characters', p_label, p_max_length
        using errcode = '22023';
    end if;
    v_out := v_out || v_text;
  end loop;
  return v_out;
end;
$$;
revoke execute on function public.photo_detail_text_list(jsonb, integer, integer, text)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- submit_incident(): + p_photo_details
-- Same as phase 20e, plus the confirmed details of the photos sent in this
-- call. A new argument changes the signature, so the old one is dropped
-- (same name, every earlier argument unchanged: existing callers keep working).
-- ---------------------------------------------------------------------------

drop function public.submit_incident(
  uuid, uuid, uuid, timestamptz, text, public.incident_severity, text, text, boolean, text[]
);

create function public.submit_incident(
  p_id uuid,
  p_site_id uuid,
  p_shift_id uuid,
  p_occurred_at timestamptz,
  p_category text,
  p_severity public.incident_severity,
  p_description text,
  p_people_involved text,
  p_police_called boolean,
  p_photo_paths text[] default '{}',
  -- [{ path, caption, plate_numbers, visible_text, damage, people_count,
  --    ai_assisted, ai_edited }], one per photo in p_photo_paths the AI analysed.
  p_photo_details jsonb default '[]'
)
returns public.incidents
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_existing public.incidents;
  v_result public.incidents;
  v_shift public.shifts;
  v_path text;
  v_paths text[] := coalesce(p_photo_paths, '{}');
  v_description text := btrim(coalesce(p_description, ''));
  v_people text := nullif(btrim(coalesce(p_people_involved, '')), '');
  v_details jsonb := coalesce(p_photo_details, '[]'::jsonb);
  v_detail jsonb;
  v_seen text[] := '{}';
  v_caption text;
  v_damage text;
  v_count integer;
begin
  if v_uid is null or not public.is_active_user() then
    raise exception 'Not allowed' using errcode = '42501';
  end if;

  -- Retries first: an id that was already submitted returns as it is. ------
  select * into v_existing from public.incidents where id = p_id for update;
  if found then
    if v_existing.officer_id <> v_uid then
      raise exception 'Incident not found' using errcode = '42501';
    end if;
    if v_existing.status <> 'returned' then
      return v_existing;
    end if;
  end if;

  -- Inputs ------------------------------------------------------------------
  if p_id is null or p_site_id is null or p_occurred_at is null or p_severity is null then
    raise exception 'The report is incomplete' using errcode = '22023';
  end if;
  if char_length(v_description) not between 1 and 10000 then
    raise exception 'Describe what happened (10,000 characters at most)' using errcode = '22023';
  end if;
  if char_length(v_people) > 4000 then
    raise exception 'People involved: 4,000 characters at most' using errcode = '22023';
  end if;
  if p_occurred_at > now() + interval '5 minutes' then
    raise exception 'The incident time can''t be in the future' using errcode = '22023';
  end if;
  if p_occurred_at < now() - interval '30 days' then
    raise exception 'The incident time is more than 30 days ago. Tell your supervisor instead'
      using errcode = '22023';
  end if;

  -- Where and when ------------------------------------------------------------
  if not exists (select 1 from public.sites s where s.id = p_site_id and s.active)
     or not (
       exists (select 1 from public.site_assignments sa
                where sa.site_id = p_site_id and sa.officer_id = v_uid)
       or coalesce(public.auth_role()::text, '') in ('admin', 'supervisor')
     )
  then
    raise exception 'You are not assigned to this site' using errcode = '42501';
  end if;
  if p_shift_id is not null then
    select * into v_shift from public.shifts where id = p_shift_id;
    if not found or v_shift.officer_id <> v_uid or v_shift.site_id <> p_site_id then
      raise exception 'That shift isn''t yours at this site' using errcode = '42501';
    end if;
  end if;

  -- Photos: in the caller's folder for this report, and really uploaded. -----
  if cardinality(v_paths) > 10 then
    raise exception 'At most 10 photos per report' using errcode = '22023';
  end if;
  foreach v_path in array v_paths loop
    if split_part(v_path, '/', 1) <> v_uid::text
       or split_part(v_path, '/', 2) <> p_id::text
       or split_part(v_path, '/', 3) = ''
       or split_part(v_path, '/', 4) <> ''
    then
      raise exception 'Invalid photo' using errcode = '22023';
    end if;
    if not exists (
      select 1 from storage.objects o where o.bucket_id = 'incident-photos' and o.name = v_path
    ) then
      raise exception 'A photo hasn''t finished uploading' using errcode = 'P0001';
    end if;
  end loop;

  -- Photo details: shape only here; written after the photo rows. ---------------
  if jsonb_typeof(v_details) <> 'array' or jsonb_array_length(v_details) > 10 then
    raise exception 'Invalid photo details' using errcode = '22023';
  end if;
  for v_detail in select value from jsonb_array_elements(v_details) loop
    if jsonb_typeof(v_detail) <> 'object'
       or jsonb_typeof(v_detail -> 'path') is distinct from 'string'
       or not ((v_detail ->> 'path') = any (v_paths))
       or (v_detail ->> 'path') = any (v_seen)
    then
      raise exception 'Photo details must belong to a photo in this report' using errcode = '22023';
    end if;
    v_seen := v_seen || (v_detail ->> 'path');
    if jsonb_typeof(v_detail -> 'ai_assisted') is distinct from 'boolean'
       or jsonb_typeof(v_detail -> 'ai_edited') is distinct from 'boolean'
       or ((v_detail ->> 'ai_edited')::boolean and not (v_detail ->> 'ai_assisted')::boolean)
    then
      raise exception 'Invalid photo details' using errcode = '22023';
    end if;
    if coalesce(jsonb_typeof(v_detail -> 'caption'), 'null') not in ('string', 'null')
       or coalesce(jsonb_typeof(v_detail -> 'damage'), 'null') not in ('string', 'null')
       or coalesce(jsonb_typeof(v_detail -> 'people_count'), 'null') not in ('number', 'null')
    then
      raise exception 'Invalid photo details' using errcode = '22023';
    end if;
    if char_length(btrim(v_detail ->> 'caption')) > 300 then
      raise exception 'Photo caption: 300 characters at most' using errcode = '22023';
    end if;
    if char_length(btrim(v_detail ->> 'damage')) > 500 then
      raise exception 'Photo damage: 500 characters at most' using errcode = '22023';
    end if;
    if jsonb_typeof(v_detail -> 'people_count') = 'number'
       and ((v_detail ->> 'people_count')::numeric <> floor((v_detail ->> 'people_count')::numeric)
            or (v_detail ->> 'people_count')::numeric not between 0 and 500)
    then
      raise exception 'Photo people count: a whole number from 0 to 500' using errcode = '22023';
    end if;
    -- Raises on bad entries.
    perform public.photo_detail_text_list(v_detail -> 'plate_numbers', 20, 20, 'Plate numbers');
    perform public.photo_detail_text_list(v_detail -> 'visible_text', 30, 200, 'Visible text');
  end loop;

  -- Write -----------------------------------------------------------------------
  if v_existing.id is null then
    insert into public.incidents (
      id, site_id, shift_id, officer_id, occurred_at, category, severity, description,
      people_involved, police_called, status, submitted_at
    ) values (
      p_id, p_site_id, p_shift_id, v_uid, p_occurred_at, p_category, p_severity, v_description,
      v_people, coalesce(p_police_called, false), 'submitted', now()
    )
    returning * into v_result;
  else
    update public.incidents
       set site_id = p_site_id,
           shift_id = p_shift_id,
           occurred_at = p_occurred_at,
           category = p_category,
           severity = p_severity,
           description = v_description,
           people_involved = v_people,
           police_called = coalesce(p_police_called, false),
           status = 'submitted',
           submitted_at = now()
     where id = p_id
    returning * into v_result;
  end if;

  insert into public.incident_photos (incident_id, storage_path)
  select p_id, path from unnest(v_paths) as path
  on conflict (storage_path) do nothing;

  if (select count(*) from public.incident_photos where incident_id = p_id) > 10 then
    raise exception 'At most 10 photos per report' using errcode = '22023';
  end if;

  for v_detail in select value from jsonb_array_elements(v_details) loop
    v_caption := nullif(btrim(v_detail ->> 'caption'), '');
    v_damage := nullif(btrim(v_detail ->> 'damage'), '');
    v_count := (v_detail ->> 'people_count')::numeric::integer;
    update public.incident_photos
       set caption = v_caption,
           plate_numbers = public.photo_detail_text_list(v_detail -> 'plate_numbers', 20, 20, 'Plate numbers'),
           visible_text = public.photo_detail_text_list(v_detail -> 'visible_text', 30, 200, 'Visible text'),
           damage = v_damage,
           people_count = v_count,
           ai_assisted = (v_detail ->> 'ai_assisted')::boolean,
           ai_edited = (v_detail ->> 'ai_edited')::boolean
     where incident_id = p_id and storage_path = v_detail ->> 'path';
  end loop;

  return v_result;
end;
$$;

comment on function public.submit_incident is
  'Officer submits (or resubmits a returned) incident report with photos already in storage, '
  'plus the AI-assisted photo details they confirmed. Idempotent per report id.';

revoke execute on function public.submit_incident(
  uuid, uuid, uuid, timestamptz, text, public.incident_severity, text, text, boolean, text[], jsonb
) from public, anon;
grant execute on function public.submit_incident(
  uuid, uuid, uuid, timestamptz, text, public.incident_severity, text, text, boolean, text[], jsonb
) to authenticated, service_role;
