'use server';

import {
  recordIdSchema,
  siteCreateSchema,
  siteDetailsSchema,
  siteTimeZoneSchema,
} from '@deltaguard/shared';
import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';

import { failed } from '@/lib/server-errors';
import { type ActionState, invalid } from '@/lib/action-state';
import { requireAdmin, requireStaff } from '@/lib/auth';
import { checked, FOREIGN_KEY_VIOLATION, json, num, text } from '@/lib/form-data';
import { createClient } from '@/lib/supabase/server';
import { publicMessage } from '@/lib/server-errors';

// Sites: admins create, delete and move sites between clients; admins and
// supervisors edit a site's details (RLS + a guard trigger enforce the same).

/** Drop blank optional fields from contacts edited in the browser. */
function cleanContacts(value: unknown): unknown {
  if (!Array.isArray(value)) return value ?? [];
  return value.map((c: unknown) =>
    c && typeof c === 'object'
      ? Object.fromEntries(
          Object.entries(c).flatMap(([k, v]) => {
            const s = typeof v === 'string' ? v.trim() : v;
            return s === '' || s === undefined ? [] : [[k, s]];
          }),
        )
      : c,
  );
}

function siteFields(fd: FormData) {
  return {
    name: text(fd, 'name') ?? '',
    address: text(fd, 'address'),
    latitude: num(fd, 'latitude'),
    longitude: num(fd, 'longitude'),
    clock_in_radius_m: num(fd, 'clock_in_radius_m') ?? undefined,
    emergency_instructions: text(fd, 'emergency_instructions'),
    site_contacts: cleanContacts(json(fd, 'site_contacts')),
    active: checked(fd, 'active'),
  };
}

/**
 * The site's time zone (admins only; a guard trigger refuses it from anyone else).
 * Missing from the form = leave it alone.
 */
function timeZoneField(
  fd: FormData,
): { ok: true; value?: { time_zone: string | null } } | { ok: false; state: ActionState } {
  if (!fd.has('time_zone')) return { ok: true };
  const parsed = siteTimeZoneSchema.safeParse(fd.get('time_zone'));
  if (!parsed.success) {
    const message = 'Choose a time zone from the list.';
    return { ok: false, state: { ok: false, message, fieldErrors: { time_zone: message } } };
  }
  return { ok: true, value: { time_zone: parsed.data } };
}

export async function createSite(_prev: ActionState, fd: FormData): Promise<ActionState> {
  await requireAdmin();
  const parsed = siteCreateSchema.safeParse({
    client_id: text(fd, 'client_id'),
    ...siteFields(fd),
  });
  if (!parsed.success) return invalid(parsed.error);
  const zone = timeZoneField(fd);
  if (!zone.ok) return zone.state;

  const supabase = await createClient();
  const { data, error } = await supabase
    .from('sites')
    .insert({ ...parsed.data, ...zone.value })
    .select('id')
    .single();
  if (error) return failed(error);

  redirect(`/sites/${data.id}`);
}

export async function updateSite(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const staff = await requireStaff();
  const id = recordIdSchema.safeParse({ id: text(fd, 'id') });
  if (!id.success) return invalid(id.error);
  const parsed = siteDetailsSchema.safeParse(siteFields(fd));
  if (!parsed.success) return invalid(parsed.error);

  // Only admins may set the time zone (supervisors' forms don't send it).
  const zone = staff.role === 'admin' ? timeZoneField(fd) : { ok: true as const };
  if (!zone.ok) return zone.state;

  // Only admins may move a site to another client.
  let clientId: string | undefined;
  if (staff.role === 'admin' && fd.has('client_id')) {
    const client = recordIdSchema.safeParse({ id: text(fd, 'client_id') });
    if (!client.success) {
      return {
        ok: false,
        message: 'Choose a client.',
        fieldErrors: { client_id: 'Choose a client' },
      };
    }
    clientId = client.data.id;
  }

  const supabase = await createClient();
  const { data, error } = await supabase
    .from('sites')
    .update({
      ...parsed.data,
      ...(clientId ? { client_id: clientId } : {}),
      ...('value' in zone ? zone.value : {}),
    })
    .eq('id', id.data.id)
    .select('id');
  if (error) return failed(error);
  if (!data.length) return { ok: false, message: 'Site not found.' };

  refresh();
  return { ok: true, message: 'Site saved.' };
}

export async function deleteSite(_prev: ActionState, fd: FormData): Promise<ActionState> {
  await requireAdmin();
  const id = recordIdSchema.safeParse({ id: text(fd, 'id') });
  if (!id.success) return invalid(id.error);

  const supabase = await createClient();
  const { error } = await supabase.from('sites').delete().eq('id', id.data.id);
  if (error) {
    return {
      ok: false,
      message:
        error.code === FOREIGN_KEY_VIOLATION
          ? 'This site has shifts on record, so it can’t be deleted. Untick “Active” instead.'
          : publicMessage(error, 'save'),
    };
  }

  redirect('/sites');
}
