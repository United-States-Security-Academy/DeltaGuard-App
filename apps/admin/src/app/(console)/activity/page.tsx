import {
  addDaysIso,
  firstParam,
  formatDate,
  formatTimeRange,
  fromZoned,
  isoDateSchema,
  toZoned,
} from '@deltaguard/shared';
import Form from 'next/form';
import Link from 'next/link';
import { Suspense } from 'react';
import { z } from 'zod';

import { ShiftStatusBadge } from '@/components/status';
import { Button, EmptyState, ErrorText, Select, Table } from '@/components/ui';
import { requireStaff } from '@/lib/auth';
import { loadFailed } from '@/lib/server-errors';
import { createClient } from '@/lib/supabase/server';

import { getTimeZone, siteZoneOr } from '../schedule/data';

const LIMIT = 200;

const filtersSchema = z.object({
  site: z.preprocess(firstParam, z.uuid().optional()).catch(undefined),
  officer: z.preprocess(firstParam, z.uuid().optional()).catch(undefined),
  from: z.preprocess(firstParam, isoDateSchema.optional()).catch(undefined),
  to: z.preprocess(firstParam, isoDateSchema.optional()).catch(undefined),
});

type SearchParams = PageProps<'/activity'>['searchParams'];

/** Daily activity reports: what officers logged during each shift (phase 6). */
export default function ActivityPage({ searchParams }: PageProps<'/activity'>) {
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-bold">Activity logs</h1>
        <p className="text-sm text-muted">
          What officers recorded during each shift: patrols, visitors, observations and handovers.
        </p>
      </div>
      <Suspense fallback={<p className="text-muted">Loading activity logs…</p>}>
        <ActivityContent searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function ActivityContent({ searchParams }: { searchParams: SearchParams }) {
  await requireStaff();
  const f = filtersSchema.parse(await searchParams);
  const supabase = await createClient();
  const companyZone = await getTimeZone(supabase);

  // RLS: admins see every log, supervisors those of their sites.
  let query = supabase
    .from('daily_activity_reports')
    .select(
      `id, officer_id,
       officer:profiles!daily_activity_reports_officer_id_fkey(full_name),
       shifts!inner(starts_at, ends_at, status, site_id, sites(name, time_zone)),
       dar_entries(count)`,
    )
    // Logs are created at clock-in.
    .order('created_at', { ascending: false })
    .limit(LIMIT);
  if (f.site) query = query.eq('shifts.site_id', f.site);
  if (f.officer) query = query.eq('officer_id', f.officer);
  // Dates are the day the shift starts, in the company time zone.
  if (f.from)
    query = query.gte('shifts.starts_at', fromZoned(f.from, '00:00', companyZone).toISOString());
  if (f.to)
    query = query.lt(
      'shifts.starts_at',
      fromZoned(addDaysIso(f.to, 1), '00:00', companyZone).toISOString(),
    );

  const [reports, sites, officers] = await Promise.all([
    query,
    supabase.from('sites').select('id, name').order('name'),
    supabase.from('profiles').select('id, full_name').eq('role', 'officer').order('full_name'),
  ]);
  if (reports.error) return <ErrorText>{loadFailed('activity logs', reports.error)}</ErrorText>;
  const rows = reports.data;
  const filtered = Boolean(f.site || f.officer || f.from || f.to);

  return (
    <>
      <Form action="/activity" className="flex flex-wrap items-end gap-3">
        <Select label="Site" name="site" defaultValue={f.site ?? ''}>
          <option value="">All sites</option>
          {(sites.data ?? []).map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </Select>
        <Select label="Officer" name="officer" defaultValue={f.officer ?? ''}>
          <option value="">All officers</option>
          {(officers.data ?? []).map((o) => (
            <option key={o.id} value={o.id}>
              {o.full_name ?? 'Unnamed officer'}
            </option>
          ))}
        </Select>
        <DateInput label="From" name="from" value={f.from} />
        <DateInput label="To" name="to" value={f.to} />
        <Button type="submit">Apply</Button>
        <Link href="/activity" className="py-2 text-sm text-muted hover:underline">
          Reset
        </Link>
      </Form>

      {rows.length === 0 ? (
        <EmptyState>
          {filtered
            ? 'No activity logs match these filters.'
            : 'No activity logs yet. A log starts when an officer clocks in.'}
        </EmptyState>
      ) : (
        <>
          <Table head={['Shift', 'Site', 'Officer', 'Entries', 'Status']}>
            {rows.map((r) => {
              const zone = siteZoneOr(r.shifts.sites?.time_zone, companyZone);
              return (
                <tr key={r.id} className="hover:bg-slate-50 dark:hover:bg-slate-900/50">
                  <td className="px-3 py-3 whitespace-nowrap">
                    <Link href={`/activity/${r.id}`} className="font-medium hover:underline">
                      {formatDate(toZoned(r.shifts.starts_at, zone).date)}
                    </Link>
                    <span className="block text-xs text-muted">
                      {formatTimeRange(r.shifts.starts_at, r.shifts.ends_at, zone)}
                    </span>
                  </td>
                  <td className="px-3 py-3">{r.shifts.sites?.name ?? '—'}</td>
                  <td className="px-3 py-3">{r.officer?.full_name ?? '—'}</td>
                  <td className="px-3 py-3 tabular-nums">{r.dar_entries[0]?.count ?? 0}</td>
                  <td className="px-3 py-3">
                    <ShiftStatusBadge status={r.shifts.status} />
                  </td>
                </tr>
              );
            })}
          </Table>
          <p className="text-sm text-muted">
            Times are local to each site.
            {rows.length === LIMIT
              ? ` Showing the latest ${LIMIT}. Narrow the filters to see older logs.`
              : ''}
          </p>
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
        className="rounded-lg border border-slate-300 bg-transparent px-2 py-1 dark:border-slate-700"
      />
    </label>
  );
}
