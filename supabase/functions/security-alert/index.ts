// security-alert: emails every active admin about high-risk audit events
// (phase 22c). The database already put the alert in their Alerts inbox and
// sent a push; this adds an email so admins who work in the console hear too.
//
// Called by the database only (audit trigger right away, pg_cron every 5 min
// for retries) with the shared secret header (_shared/cron-auth.ts). Deployed
// with verify_jwt = false (see supabase/config.toml).
//
// POST { "action": "deliver" }
//
// Secrets: RESEND_API_KEY, EMAIL_FROM (_shared/resend.ts), ADMIN_CONSOLE_URL
// (link to the audit log), CRON_SECRET. Without email configured, alerts are
// marked "skipped" (the push and inbox alerts still happened).

import { createClient } from 'npm:@supabase/supabase-js@2';

import { isCronRequest, unauthorized } from '../_shared/cron-auth.ts';
import { renderEmail } from '../_shared/email-layout.ts';
import { sendEmail } from '../_shared/resend.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const ADMIN_CONSOLE_URL = Deno.env.get('ADMIN_CONSOLE_URL')?.replace(/\/+$/, '') ?? '';

const db = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

type AlertRow = {
  id: number;
  action: string;
  title: string;
  body: string;
  at: string;
  recipients: string[];
};

async function companyTimeZone(): Promise<string> {
  const { data } = await db.from('settings').select('time_zone').maybeSingle();
  return data?.time_zone ?? 'UTC';
}

function formatWhen(at: string, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone,
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZoneName: 'short',
    }).format(new Date(at));
  } catch {
    return new Date(at).toISOString();
  }
}

/** One email per admin (addresses aren't shared); same key per alert + admin = never sent twice. */
async function emailAdmins(
  row: AlertRow,
  timeZone: string,
): Promise<{ status: string; error?: string }> {
  if (row.recipients.length === 0)
    return { status: 'skipped', error: 'No active admin with an email' };

  const { html, text } = renderEmail({
    preheader: row.body,
    heading: `Security alert: ${row.title}`,
    paragraphs: [
      row.body,
      `When: ${formatWhen(row.at, timeZone)}.`,
      'If you or another admin did this, no action is needed. If not, suspend the account ' +
        'involved in the console straight away and change its password.',
    ],
    button: ADMIN_CONSOLE_URL
      ? { label: 'Open the audit log', url: `${ADMIN_CONSOLE_URL}/audit` }
      : undefined,
    footnote: 'Sent to every DeltaGuard admin for high-risk actions.',
  });

  const errors: string[] = [];
  for (const to of row.recipients) {
    const result = await sendEmail({
      to,
      subject: `DeltaGuard security alert: ${row.title}`,
      html,
      text,
      idempotencyKey: `security-alert-${row.id}-${to}`,
    });
    if (!result.ok) {
      // Not configured: nothing will change on retry.
      if (result.error.startsWith('Email is not configured')) {
        return { status: 'skipped', error: result.error };
      }
      errors.push(result.error);
    }
  }
  return errors.length ? { status: 'failed', error: errors.join('; ') } : { status: 'sent' };
}

async function deliver(): Promise<Record<string, number>> {
  const counts: Record<string, number> = { sent: 0, failed: 0, skipped: 0 };
  const timeZone = await companyTimeZone();
  for (let round = 0; round < 5; round++) {
    const { data, error } = await db.rpc('claim_security_alerts', { p_limit: 20 });
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as AlertRow[];
    if (rows.length === 0) break;

    for (const row of rows) {
      const result = await emailAdmins(row, timeZone);
      counts[result.status] = (counts[result.status] ?? 0) + 1;
      const { error: finishError } = await db.rpc('finish_security_alert', {
        p_id: row.id,
        p_status: result.status,
        p_error: result.error ?? null,
      });
      if (finishError) console.error('finish_security_alert', row.id, finishError.message);
    }
  }
  return counts;
}

Deno.serve(async (request) => {
  if (request.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Use POST' }), { status: 405 });
  }
  if (!isCronRequest(request)) return unauthorized();
  try {
    const counts = await deliver();
    return new Response(JSON.stringify({ ok: true, ...counts }), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    console.error('security-alert', err instanceof Error ? err.message : err);
    return new Response(JSON.stringify({ ok: false }), { status: 500 });
  }
});
