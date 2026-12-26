'use server';

import { signInSchema } from '@deltaguard/shared';
import { redirect } from 'next/navigation';

import { type ActionState, invalid } from '@/lib/action-state';
import { createClient } from '@/lib/supabase/server';

export async function signIn(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = signInSchema.safeParse({
    email: formData.get('email'),
    password: formData.get('password'),
  });
  if (!parsed.success) return invalid(parsed.error);

  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword(parsed.data);
  if (error) {
    // Same message for unknown email and wrong password.
    return { ok: false, message: 'Incorrect email or password.' };
  }

  const { data } = await supabase.auth.getClaims();
  const claims = data?.claims;
  if (claims?.user_role === 'client' && claims.employment_status === 'active') redirect('/');

  // Anyone else (staff, officers, suspended logins) keeps no session here.
  await supabase.auth.signOut({ scope: 'local' });
  return {
    ok: false,
    message: 'This account does not have access to the client portal.',
  };
}
