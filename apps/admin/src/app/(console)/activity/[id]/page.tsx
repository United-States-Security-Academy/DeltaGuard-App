import {
  DAR_ENTRY_LABELS,
  DAR_PHOTOS_BUCKET,
  formatDate,
  formatTimeRange,
  recordIdSchema,
  SIGNED_URL_MAX_SECONDS,
  toZoned,
  zoneAbbreviation,
} from '@deltaguard/shared';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';

import { ShiftStatusBadge } from '@/components/status';
import { Badge, Card, EmptyState, ErrorText } from '@/components/ui';
import { requireStaff } from '@/lib/auth';
import { loadFailed } from '@/lib/server-errors';
import { createClient } from '@/lib/supabase/server';

import { getTimeZone, siteZoneOr } from '../../schedule/data';

type Props = PageProps<'/activity/[id]'>;

export default function ActivityLogPage({ params }: Props) {
  return (
    <div className="flex flex-col gap-6">
      <Link href="/activity" className="text-sm text-muted hover:underline">
        ← Activity logs
      </Link>
      <Suspense fallback={<p className="text-muted">Loading the log…</p>}>
        <LogContent params={params} />
      </Suspense>
    </div>
  );
}

async function LogContent({ params }: Pick<Props, 'params'>) {
  await requireStaff();
  const id = recordIdSchema.safeParse(await params);
  if (!id.success) notFound();

  const supabase = await createClient();
  const [report, entries, companyZone] = await Promise.all([
    supabase
      .from('daily_activity_reports')
      .select(
        `id, shift_id, officer_id,
         officer:profiles!daily_activity_reports_officer_id_fkey(full_name),
         shifts(starts_at, ends_at, status, sites(name, time_zone))`,
      )
      .eq('id', id.data.id)
      .maybeSingle(),
    supabase
      .from('dar_entries')
      .select('id, occurred_at, type, description, photo_path')
      .eq('report_id', id.data.id)
      .order('occurred_at'),
    getTimeZone(supabase),
  ]);
  if (report.error) return <ErrorText>{loadFailed('this activity log', report.error)}</ErrorText>;
  if (!report.data?.shifts) notFound();
  if (entries.error) return <ErrorText>{loadFailed('the entries', entries.error)}</ErrorText>;

  const { shifts: shift, officer, officer_id, shift_id } = report.data;
  const zone = siteZoneOr(shift.sites?.time_zone, companyZone);

  const paths = entries.data.flatMap((e) => (e.photo_path ? [e.photo_path] : []));
  const signed = paths.length
    ? await supabase.storage.from(DAR_PHOTOS_BUCKET).createSignedUrls(paths, SIGNED_URL_MAX_SECONDS)
    : { data: [] };
  const urls = new Map(
    (signed.data ?? []).flatMap((s) =>
      s.signedUrl && s.path ? [[s.path, s.signedUrl] as const] : [],
    ),
  );

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">
            {shift.sites?.name ?? 'Unknown site'} ·{' '}
            {formatDate(toZoned(shift.starts_at, zone).date)}
          </h1>
          <p className="text-muted">
            <Link href={`/officers/${officer_id}`} className="hover:underline">
              {officer?.full_name ?? 'Unnamed officer'}
            </Link>
            {' · '}
            <Link href={`/schedule/${shift_id}`} className="hover:underline">
              {formatTimeRange(shift.starts_at, shift.ends_at, zone)}{' '}
              {zoneAbbreviation(zone, shift.starts_at)}
            </Link>
          </p>
        </div>
        <ShiftStatusBadge status={shift.status} />
      </div>

      <Card title={`Entries (${entries.data.length})`}>
        {entries.data.length === 0 ? (
          <EmptyState>Nothing has been recorded during this shift.</EmptyState>
        ) : (
          <ol className="flex flex-col">
            {entries.data.map((e) => {
              const at = toZoned(e.occurred_at, zone);
              const url = e.photo_path ? urls.get(e.photo_path) : undefined;
              return (
                <li key={e.id} className="flex gap-4 border-l-2 border-gold/50 pb-5 pl-4 last:pb-0">
                  <span className="w-24 shrink-0 text-sm font-semibold tabular-nums">
                    {at.time}
                    <span className="block text-xs font-normal text-muted">
                      {formatDate(at.date)}
                    </span>
                  </span>
                  <div className="flex min-w-0 flex-1 flex-col items-start gap-2">
                    <Badge tone="neutral">{DAR_ENTRY_LABELS[e.type]}</Badge>
                    <p className="text-sm leading-6 break-words whitespace-pre-wrap">
                      {e.description}
                    </p>
                    {url ? (
                      <a href={url} target="_blank" rel="noreferrer" className="w-full max-w-sm">
                        {/* Signed URL to a private bucket: next/image can't optimise it. */}
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={url}
                          alt={`Photo added at ${at.time}`}
                          className="aspect-[4/3] w-full rounded-lg object-cover"
                        />
                      </a>
                    ) : e.photo_path ? (
                      // Still being checked, or it was refused (phase 19).
                      <p className="text-sm text-muted">The photo isn’t available.</p>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </Card>
      <p className="text-sm text-muted">
        The client can see this log in the client portal for 7 days, without the handover entries.
        Entries can’t be edited.
      </p>
    </>
  );
}
