'use server';

import { setPasswordSchema } from '@deltaguard/shared';
import { redirect } from 'next/navigation';

import { type ActionState, invalid } from '@/lib/action-state';
import { failed } from '@/lib/server-errors';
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
  // A new password ends every other session of this login (after a reset,
  // whoever else knew the old one). Best effort.
  await supabase.auth.signOut({ scope: 'others' }).catch(() => undefined);

  if (data.claims.user_role === 'client') redirect('/');

  // Staff and officers have nothing here: sign them out.
  await supabase.auth.signOut({ scope: 'local' });
  return {
    ok: true,
    message: 'Password set. This account isn’t a client portal login: use the DeltaGuard app.',
  };
}
