'use server';

import { setPasswordSchema } from '@deltaguard/shared';
import { redirect } from 'next/navigation';

import { failed } from '@/lib/server-errors';
import { type ActionState, invalid } from '@/lib/action-state';
import { MFA_REQUIRED } from '@/lib/mfa';
import { createClient } from '@/lib/supabase/server';

export async function setPassword(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = setPasswordSchema.safeParse({
    password: formData.get('password'),
    confirm: formData.get('confirm'),
  });
  if (!parsed.success) return invalid(parsed.error);

  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  if (!data?.claims) redirect('/login?error=link_invalid');

  const { error } = await supabase.auth.updateUser({ password: parsed.data.password });
  if (error) return failed(error);
  // A new password ends every other session of this account (after a reset,
  // whoever else knew the old one). Best effort.
  await supabase.auth.signOut({ scope: 'others' }).catch(() => undefined);

  const role = data.claims.user_role;
  if (role === 'admin' || role === 'supervisor') redirect(MFA_REQUIRED ? '/mfa' : '/');

  // Officers and clients never use the console: sign them out here.
  await supabase.auth.signOut({ scope: 'local' });
  if (role === 'client') {
    return { ok: true, message: 'Password set. Sign in to the DeltaGuard client portal.' };
  }
  return {
    ok: true,
    message: 'Password set. You can now sign in on the DeltaGuard mobile app.',
  };
}
