'use server';

import {
  clientSchema,
  inviteClientUserSchema,
  recordIdSchema,
  setClientUserAccessSchema,
} from '@deltaguard/shared';
import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';

import { inviteFailureMessage } from '@/lib/invite-errors';
import { failed } from '@/lib/server-errors';
import { type ActionState, invalid } from '@/lib/action-state';
import { recordAudit } from '@/lib/audit';
import { reauthRequired, requireAdmin } from '@/lib/auth';
import { FOREIGN_KEY_VIOLATION, text } from '@/lib/form-data';
import { createAdminClient } from '@/lib/supabase/admin';
import { createClient } from '@/lib/supabase/server';
import { logFailure, publicMessage } from '@/lib/server-errors';

// Clients: admins write, supervisors read (RLS enforces the same).

function readClient(fd: FormData) {
  return clientSchema.safeParse({
    name: text(fd, 'name') ?? '',
    contact_person: text(fd, 'contact_person'),
    phone: text(fd, 'phone'),
    email: text(fd, 'email'),
    notes: text(fd, 'notes'),
  });
}

export async function addClient(_prev: ActionState, fd: FormData): Promise<ActionState> {
  await requireAdmin();
  const parsed = readClient(fd);
  if (!parsed.success) return invalid(parsed.error);

  const supabase = await createClient();
  const { data, error } = await supabase.from('clients').insert(parsed.data).select('id').single();
  if (error) return failed(error);

  redirect(`/clients/${data.id}`);
}

export async function updateClient(_prev: ActionState, fd: FormData): Promise<ActionState> {
  await requireAdmin();
  const id = recordIdSchema.safeParse({ id: text(fd, 'id') });
  if (!id.success) return invalid(id.error);
  const parsed = readClient(fd);
  if (!parsed.success) return invalid(parsed.error);

  const supabase = await createClient();
  const { data, error } = await supabase
    .from('clients')
    .update(parsed.data)
    .eq('id', id.data.id)
    .select('id');
  if (error) return failed(error);
  if (!data.length) return { ok: false, message: 'Client not found.' };

  refresh();
  return { ok: true, message: 'Client saved.' };
}

export async function deleteClient(_prev: ActionState, fd: FormData): Promise<ActionState> {
  await requireAdmin();
  const id = recordIdSchema.safeParse({ id: text(fd, 'id') });
  if (!id.success) return invalid(id.error);

  const supabase = await createClient();
  const { error } = await supabase.from('clients').delete().eq('id', id.data.id);
  if (error) {
    return {
      ok: false,
      message:
        error.code === FOREIGN_KEY_VIOLATION
          ? 'This client still has sites. Delete or deactivate them first.'
          : publicMessage(error, 'save'),
    };
  }
  redirect('/clients');
}

// ---------------------------------------------------------------------------
// Client portal logins (phase 24b)
// ---------------------------------------------------------------------------

/** Long enough to be permanent; lifted again with 'none' on reactivation. */
const BAN_FOREVER = '876000h';

/**
 * Invites someone from the client's company to the client portal. The account
 * is created by the invite, then link_client_user() (admin's own session)
 * makes it a client login for this client only.
 */
export async function inviteClientUser(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const me = await requireAdmin();
  const clientId = z.uuid().safeParse(fd.get('client_id'));
  const reauth = reauthRequired(me, clientId.success ? `/clients/${clientId.data}` : '/clients');
  if (reauth) return reauth;

  const parsed = inviteClientUserSchema.safeParse({
    client_id: fd.get('client_id'),
    full_name: fd.get('full_name'),
    email: fd.get('email'),
  });
  if (!parsed.success) return invalid(parsed.error);
  const { client_id, full_name, email } = parsed.data;

  const supabase = await createClient();
  const limit = await supabase.rpc('enforce_rate_limit', { p_action: 'invite' });
  if (limit.error) {
    return {
      ok: false,
      message:
        limit.error.code === 'DG429'
          ? 'Too many invites in the last hour. Try again later.'
          : 'You are not allowed to invite users.',
    };
  }

  const admin = createAdminClient();
  // portal_invite: send-email links this invite to the client portal (PORTAL_URL).
  const { data, error } = await admin.auth.admin.inviteUserByEmail(email, {
    data: { full_name, portal_invite: true },
  });
  if (error || !data.user) {
    if (error?.code === 'email_exists' || error?.status === 422) {
      return { ok: false, message: 'Someone with this email already has an account.' };
    }
    logFailure('invite client user', error);
    return { ok: false, message: inviteFailureMessage(error) };
  }

  const link = await supabase.rpc('link_client_user', {
    p_user_id: data.user.id,
    p_client_id: client_id,
  });
  if (link.error) {
    // Don't leave a half-created account behind.
    await admin.auth.admin.deleteUser(data.user.id);
    return { ok: false, message: `The invite was cancelled. ${publicMessage(link.error)}` };
  }

  await recordAudit(
    supabase,
    'user_invited',
    { type: 'user', id: data.user.id },
    { email, role: 'client', client_id },
  );

  refresh();
  return {
    ok: true,
    message: `Invite sent to ${email}. They can sign in once they set a password.`,
  };
}

/** Suspends or restores a client login (signed out everywhere and sign-in blocked while suspended). */
export async function setClientUserAccess(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const me = await requireAdmin();
  const clientId = z.uuid().safeParse(fd.get('client_id'));
  const reauth = reauthRequired(me, clientId.success ? `/clients/${clientId.data}` : '/clients');
  if (reauth) return reauth;

  const parsed = setClientUserAccessSchema.safeParse({
    client_id: fd.get('client_id'),
    user_id: fd.get('user_id'),
    access: fd.get('access'),
  });
  if (!parsed.success) return invalid(parsed.error);
  const { client_id, user_id, access } = parsed.data;

  // Only this client's portal logins: never staff through this action.
  const supabase = await createClient();
  const { data: login, error: loginError } = await supabase
    .from('client_users')
    .select('user_id')
    .eq('user_id', user_id)
    .eq('client_id', client_id)
    .maybeSingle();
  if (loginError) return failed(loginError);
  if (!login) return { ok: false, message: 'Portal login not found.' };

  // The database trigger signs them out everywhere; the audit log records it.
  const { error } = await supabase
    .from('profiles')
    .update({ employment_status: access })
    .eq('id', user_id);
  if (error) return failed(error);

  const { error: banError } = await createAdminClient().auth.admin.updateUserById(user_id, {
    ban_duration: access === 'active' ? 'none' : BAN_FOREVER,
  });

  refresh();
  if (banError) {
    logFailure('client login sign-in block', banError);
    return {
      ok: false,
      message:
        access === 'active'
          ? 'Access restored, but their sign-in is still blocked. Try again.'
          : 'Access suspended (they see nothing), but blocking their sign-in failed. Try again.',
    };
  }
  return {
    ok: true,
    message: access === 'active' ? 'Access restored.' : 'Access suspended and signed out.',
  };
}
