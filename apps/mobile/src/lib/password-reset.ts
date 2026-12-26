import { RESET_REQUESTED_MESSAGE } from '@deltaguard/shared';
import { isAuthRetryableFetchError } from '@supabase/supabase-js';

import { supabase } from './supabase';

export type ResetRequestResult = { ok: true; message: string } | { ok: false; message: string };

/**
 * "Forgot password?": asks Supabase Auth to email a reset link. The email comes
 * from the send-email hook and opens set-password (type=recovery) in this app.
 *
 * Every answer from the server, including "too many requests" and errors,
 * shows the same message: an answer that differs only for real accounts
 * would tell anyone who has one. Only "couldn't reach the server" differs,
 * since nothing was sent at all.
 */
export async function requestPasswordReset(email: string): Promise<ResetRequestResult> {
  try {
    const { error } = await supabase.auth.resetPasswordForEmail(email);
    if (error && isAuthRetryableFetchError(error)) return offline();
  } catch {
    return offline();
  }
  return { ok: true, message: RESET_REQUESTED_MESSAGE };
}

function offline(): ResetRequestResult {
  return {
    ok: false,
    message: 'Couldn’t reach DeltaGuard. Check your connection and try again.',
  };
}
