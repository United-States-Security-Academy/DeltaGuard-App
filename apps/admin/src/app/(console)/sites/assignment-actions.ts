'use server';

import { siteAssignmentSchema } from '@deltaguard/shared';
import { refresh } from 'next/cache';

import { failed } from '@/lib/server-errors';
import { type ActionState, invalid } from '@/lib/action-state';
import { requireAdmin } from '@/lib/auth';
import { text, UNIQUE_VIOLATION } from '@/lib/form-data';
import { createClient } from '@/lib/supabase/server';
import { publicMessage } from '@/lib/server-errors';

// Used from both the officer page (pick a site) and the site page (pick an
// officer or a supervisor). Only admins assign; RLS enforces the same rule.
// A supervisor's assignments decide which sites they see and manage (phase 22b).

export async function assignOfficer(_prev: ActionState, fd: FormData): Promise<ActionState> {
  await requireAdmin();
  const parsed = siteAssignmentSchema.safeParse({
    site_id: text(fd, 'site_id'),
    officer_id: text(fd, 'officer_id'),
  });
  if (!parsed.success) return invalid(parsed.error);

  const supabase = await createClient();

  // Only active officers and supervisors can be assigned.
  const { data: person } = await supabase
    .from('profiles')
    .select('role, employment_status')
    .eq('id', parsed.data.officer_id)
    .maybeSingle();
  if (
    (person?.role !== 'officer' && person?.role !== 'supervisor') ||
    person.employment_status !== 'active'
  ) {
    return {
      ok: false,
      message: 'Only active officers and supervisors can be assigned to a site.',
    };
  }

  const { error } = await supabase.from('site_assignments').insert(parsed.data);
  if (error) {
    return {
      ok: false,
      message:
        error.code === UNIQUE_VIOLATION
          ? 'Already assigned to this site.'
          : publicMessage(error, 'assign'),
    };
  }
  refresh();
  return { ok: true, message: 'Assigned.' };
}

export async function unassignOfficer(_prev: ActionState, fd: FormData): Promise<ActionState> {
  await requireAdmin();
  const parsed = siteAssignmentSchema.safeParse({
    site_id: text(fd, 'site_id'),
    officer_id: text(fd, 'officer_id'),
  });
  if (!parsed.success) return invalid(parsed.error);

  const supabase = await createClient();
  const { error } = await supabase
    .from('site_assignments')
    .delete()
    .eq('site_id', parsed.data.site_id)
    .eq('officer_id', parsed.data.officer_id);
  if (error) return failed(error);

  refresh();
  return { ok: true, message: 'Removed from site.' };
}
