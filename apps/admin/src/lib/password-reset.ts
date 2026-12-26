import 'server-only';

import { RESET_REQUESTED_MESSAGE } from '@deltaguard/shared';
import { createClient, isAuthRetryableFetchError } from '@supabase/supabase-js';

import type { ActionState } from './action-state';
import { logFailure } from './server-errors';
import { supabaseEnv } from './supabase/env';

/**
 * "Forgot password?": asks Supabase Auth to email a reset link. The email comes
 * from the send-email hook and links to /auth/accept here (staff and officers).
 *
 * A separate client with no cookies and the plain (implicit) flow: the emailed
 * token must work with verifyOtp in /auth/confirm, even when the link is opened
 * in another browser. The anon key only: never the service role.
 *
 * Every answer from the server shows the same message (unknown email, rate
 * limit, suspended login), so the form can't tell anyone who has an account.
 * Only "couldn't reach the server" differs: nothing was sent at all.
 */
export async function requestPasswordReset(email: string): Promise<ActionState> {
  const supabase = createClient(supabaseEnv.url, supabaseEnv.anonKey, {
    auth: { persistSession: false, autoRefreshToken: false, flowType: 'implicit' },
  });
  try {
    const { error } = await supabase.auth.resetPasswordForEmail(email);
    if (error) {
      logFailure('password_reset_request', error);
      if (isAuthRetryableFetchError(error)) return unreachable();
    }
  } catch (error) {
    logFailure('password_reset_request', error);
    return unreachable();
  }
  return { ok: true, message: RESET_REQUESTED_MESSAGE };
}

function unreachable(): ActionState {
  return { ok: false, message: 'We couldn’t send the email just now. Try again in a minute.' };
}
