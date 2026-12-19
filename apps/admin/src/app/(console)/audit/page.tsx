import { addDaysIso, firstParam, fromZoned, isoDateSchema } from '@deltaguard/shared';
import Form from 'next/form';
import Link from 'next/link';
import { Suspense } from 'react';
import { z } from 'zod';

import {
  Badge,
  type BadgeTone,
  Button,
  EmptyState,
  ErrorText,
  Select,
  Table,
} from '@/components/ui';
import { requireAdmin } from '@/lib/auth';
import { loadFailed } from '@/lib/server-errors';
import { createClient } from '@/lib/supabase/server';

import { formatWhen } from '../incidents/data';
import { getTimeZone } from '../schedule/data';
import { ALERT_ACTIONS, AUDIT_ACTIONS, auditActionLabel, summarizeDetails } from './labels';

// Admin-only view of the append-only audit log (phase 18), with the security
// alerts it raised (phase 22c). RLS: only admins can read audit_log and
// security_alerts.

const LIMIT = 100;

const filtersSchema = z.object({
  action: z.preprocess(firstParam, z.enum(AUDIT_ACTIONS).optional()).catch(undefined),
  person: z.preprocess(firstParam, z.uuid().optional()).catch(undefined),
  from: z.preprocess(firstParam, isoDateSchema.optional()).catch(undefined),
  to: z.preprocess(firstParam, isoDateSchema.optional()).catch(undefined),
  alerts: z.preprocess(firstParam, z.enum(['1']).optional()).catch(undefined),
  // Paging: entries older than this id.
  before: z.preprocess(firstParam, z.coerce.number().int().positive().optional()).catch(undefined),
});

type Filters = z.infer<typeof filtersSchema>;

const EMAIL_TONE: Record<string, BadgeTone> = {
  sent: 'good',
  pending: 'warn',
  sending: 'warn',
  failed: 'bad',
  skipped: 'neutral',
};

export default function AuditPage({ searchParams }: PageProps<'/audit'>) {
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-bold">Audit log</h1>
        <p className="max-w-3xl text-sm text-muted">
          Every sign-in, permission change, phone reset, export and other sensitive action. Entries
          can&apos;t be changed or deleted. High-risk actions (marked Alert) also notify every admin
          by push and email.
        </p>
      </div>
      <Suspense fallback={<p className="text-muted">Loading the audit log…</p>}>
        <AuditContent searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

function pageHref(f: Filters, before: number): string {
  const params = new URLSearchParams();
  if (f.action) params.set('action', f.action);
  if (f.person) params.set('person', f.person);
  if (f.from) params.set('from', f.from);
  if (f.to) params.set('to', f.to);
  if (f.alerts) params.set('alerts', f.alerts);
  params.set('before', String(before));
  return `/audit?${params.toString()}`;
}

async function AuditContent({
  searchParams,
}: {
  searchParams: PageProps<'/audit'>['searchParams'];
}) {
  await requireAdmin();
  const f = filtersSchema.parse(await searchParams);
  const supabase = await createClient();
  const timeZone = await getTimeZone(supabase);

  let query = supabase
    .from('audit_log')
    .select('id, at, actor_id, actor_role, action, target_type, target_id, details, ip')
    .order('id', { ascending: false })
    .limit(LIMIT + 1);
  if (f.action) query = query.eq('action', f.action);
  else if (f.alerts) query = query.in('action', [...ALERT_ACTIONS]);
  if (f.person) query = query.or(`actor_id.eq.${f.person},target_id.eq.${f.person}`);
  // Dates are days in the company time zone.
  if (f.from) query = query.gte('at', fromZoned(f.from, '00:00', timeZone).toISOString());
  if (f.to) query = query.lt('at', fromZoned(addDaysIso(f.to, 1), '00:00', timeZone).toISOString());
  if (f.before) query = query.lt('id', f.before);

  const [entries, people] = await Promise.all([
    query,
    supabase.from('profiles').select('id, full_name, role').order('full_name'),
  ]);
  if (entries.error) return <ErrorText>{loadFailed('audit log', entries.error)}</ErrorText>;

  const rows = entries.data.slice(0, LIMIT);
  const hasMore = entries.data.length > LIMIT;
  const names = new Map((people.data ?? []).map((p) => [p.id, p.full_name ?? 'Unnamed']));

  const alertIds = rows.filter((r) => ALERT_ACTIONS.includes(r.action as never)).map((r) => r.id);
  const alerts = alertIds.length
    ? await supabase
        .from('security_alerts')
        .select('audit_id, email_status')
        .in('audit_id', alertIds)
    : { data: [] as { audit_id: number; email_status: string }[] };
  const emailByAudit = new Map((alerts.data ?? []).map((a) => [a.audit_id, a.email_status]));

  const personName = (id: string | null) => (id ? (names.get(id) ?? 'Former user') : 'System');

  return (
    <>
      <Form action="/audit" className="flex flex-wrap items-end gap-3">
        <Select label="Action" name="action" defaultValue={f.action ?? ''}>
          <option value="">Any</option>
          {AUDIT_ACTIONS.map((a) => (
            <option key={a} value={a}>
              {auditActionLabel(a)}
            </option>
          ))}
        </Select>
        <Select label="Person (did it or affected)" name="person" defaultValue={f.person ?? ''}>
          <option value="">Anyone</option>
          {(people.data ?? []).map((p) => (
            <option key={p.id} value={p.id}>
              {p.full_name ?? 'Unnamed'} · {p.role}
            </option>
          ))}
        </Select>
        <DateInput label="From" name="from" value={f.from} />
        <DateInput label="To" name="to" value={f.to} />
        <label className="flex items-center gap-2 pb-2 text-sm">
          <input type="checkbox" name="alerts" value="1" defaultChecked={f.alerts === '1'} />
          Alerts only
        </label>
        <Button type="submit">Apply</Button>
        <Link href="/audit" className="py-2 text-sm text-muted hover:underline">
          Reset
        </Link>
      </Form>

      {rows.length === 0 ? (
        <EmptyState>No audit entries match these filters.</EmptyState>
      ) : (
        <>
          <Table head={['When', 'Who', 'Action', 'Affected', 'Details', 'IP']}>
            {rows.map((r) => {
              const alert = ALERT_ACTIONS.includes(r.action as never);
              const email = emailByAudit.get(r.id);
              return (
                <tr key={r.id} className={alert ? 'bg-amber-50/60 dark:bg-amber-950/20' : ''}>
                  <td className="px-3 py-3 whitespace-nowrap tabular-nums">
                    {formatWhen(r.at, timeZone)}
                  </td>
                  <td className="px-3 py-3">
                    {personName(r.actor_id)}
                    {r.actor_role ? (
                      <span className="block text-xs text-muted">{r.actor_role}</span>
                    ) : null}
                  </td>
                  <td className="px-3 py-3">
                    <span className="flex flex-wrap items-center gap-1.5">
                      {auditActionLabel(r.action)}
                      {alert ? <Badge tone="bad">Alert</Badge> : null}
                      {email ? (
                        <Badge tone={EMAIL_TONE[email] ?? 'neutral'}>email {email}</Badge>
                      ) : null}
                    </span>
                  </td>
                  <td className="px-3 py-3">
                    {r.target_type === 'user' && r.target_id ? (
                      personName(r.target_id)
                    ) : r.target_id ? (
                      <span className="break-all text-muted">
                        {r.target_type}: {r.target_id}
                      </span>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td className="max-w-md px-3 py-3 text-xs text-muted">
                    {summarizeDetails(r.details)}
                  </td>
                  <td className="px-3 py-3 text-xs text-muted tabular-nums">{r.ip || '—'}</td>
                </tr>
              );
            })}
          </Table>
          {hasMore ? (
            <Link
              href={pageHref(f, rows[rows.length - 1]!.id)}
              className="self-start text-sm font-medium text-accent-ink hover:underline"
            >
              Older entries →
            </Link>
          ) : null}
        </>
      )}
    </>
  );
}

function DateInput({ label, name, value }: { label: string; name: string; value?: string }) {
  return (
    <label className="flex flex-col gap-1 text-sm">
      <span className="font-medium">{label}</span>
      <input
        type="date"
        name={name}
        defaultValue={value ?? ''}
        className="rounded-xl border border-line bg-surface px-3 py-2"
      />
    </label>
  );
}
