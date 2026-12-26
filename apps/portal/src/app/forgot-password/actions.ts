'use server';

import { forgotPasswordSchema } from '@deltaguard/shared';

import { type ActionState, invalid } from '@/lib/action-state';
import { requestPasswordReset } from '@/lib/password-reset';

export async function requestReset(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = forgotPasswordSchema.safeParse({ email: formData.get('email') });
  if (!parsed.success) return invalid(parsed.error);
  return requestPasswordReset(parsed.data.email);
}
