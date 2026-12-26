import 'server-only';

// Why Supabase Auth refused an invite (admins only see this). Supabase sends
// the email through the Send Email hook (Edge Function send-email -> Resend);
// its error comes back as the invite's error. Messages name where to look,
// never the raw error.

type AuthErrorLike = { code?: unknown; status?: unknown; message?: unknown } | null | undefined;

export function inviteFailureMessage(error: AuthErrorLike): string {
  const code = typeof error?.code === 'string' ? error.code : '';
  const status = typeof error?.status === 'number' ? error.status : 0;
  const message = typeof error?.message === 'string' ? error.message : '';

  if (code === 'over_email_send_rate_limit' || status === 429) {
    return 'Supabase’s hourly email limit was reached, so the invite wasn’t sent. Wait an hour, or raise “Rate limit for sending emails” in Supabase: Authentication > Rate Limits.';
  }
  if (code.startsWith('hook_') || /could not (send|prepare) the email/i.test(message)) {
    return /prepare/i.test(message)
      ? 'The email function is missing a setting (PORTAL_URL or ADMIN_CONSOLE_URL), so the invite wasn’t sent.'
      : 'The email service didn’t accept the invite email. Check the send-email function’s logs in Supabase (Edge Functions > send-email > Logs) and your Resend account.';
  }
  return 'The invite could not be sent. Try again.';
}
