import {
  DAR_ENTRY_LABELS,
  type DarEntryType,
  DAR_PHOTOS_BUCKET,
  recordIdSchema,
  SIGNED_URL_MAX_SECONDS,
} from '@deltaguard/shared';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';

import { Badge, Card, ErrorText } from '@/components/ui';
import { requireClient } from '@/lib/auth';
import { loadFailed } from '@/lib/server-errors';
import { createClient } from '@/lib/supabase/server';

import { fmtDay, fmtShiftTimes, fmtTime } from '@/lib/format';

type Props = PageProps<'/activity/[id]'>;

export default function PortalActivityReportPage({ params }: Props) {
  return (
    <Suspense fallback={<p className="text-muted">Loading the log…</p>}>
      <Report params={params} />
    </Suspense>
  );
}

async function Report({ params }: Pick<Props, 'params'>) {
  await requireClient();
  const id = recordIdSchema.safeParse(await params);
  if (!id.success) notFound();

  const supabase = await createClient();
  const [report, entries] = await Promise.all([
    supabase.rpc('portal_activity_report', { p_id: id.data.id }).maybeSingle(),
    supabase.rpc('portal_activity_entries', { p_report_id: id.data.id }),
  ]);
  if (report.error) return <ErrorText>{loadFailed('this activity log', report.error)}</ErrorText>;
  if (!report.data) notFound();
  if (entries.error) return <ErrorText>{loadFailed('the entries', entries.error)}</ErrorText>;

  const r = report.data;
  const tz = r.site_time_zone;
  const paths = entries.data.flatMap((e) => (e.photo_path ? [e.photo_path] : []));
  const signed = paths.length
    ? await supabase.storage.from(DAR_PHOTOS_BUCKET).createSignedUrls(paths, SIGNED_URL_MAX_SECONDS)
    : { data: [] };
  const urls = new Map(
    (signed.data ?? []).flatMap((s) => (s.signedUrl && s.path ? [[s.path, s.signedUrl]] : [])),
  );

  return (
    <>
      <Link href={`/?site=${r.site_id}`} className="text-muted text-sm hover:underline">
        ← Back to {r.site_name}
      </Link>
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-bold">
          {r.site_name}: {fmtDay(r.shift_starts_at, tz)}
        </h1>
        <p className="text-muted">
          {r.officer_name} · {fmtShiftTimes(r.shift_starts_at, r.shift_ends_at, tz)}
        </p>
      </div>

      <Card title="Log">
        {entries.data.length === 0 ? (
          <p className="text-muted text-sm">Nothing was recorded during this shift.</p>
        ) : (
          <ol className="flex flex-col">
            {entries.data.map((e) => {
              const url = e.photo_path ? urls.get(e.photo_path) : undefined;
              return (
                <li key={e.id} className="border-gold/50 flex gap-4 border-l-2 pb-5 pl-4 last:pb-0">
                  <span className="w-20 shrink-0 text-sm font-semibold tabular-nums">
                    {fmtTime(e.occurred_at, tz)}
                  </span>
                  <div className="flex min-w-0 flex-1 flex-col gap-2">
                    {/* The div keeps the label as wide as its text (flex children stretch). */}
                    <div>
                      <Badge>{DAR_ENTRY_LABELS[e.type as DarEntryType] ?? e.type}</Badge>
                    </div>
                    <p className="leading-7 whitespace-pre-line">{e.description}</p>
                    {url ? (
                      <a href={url} target="_blank" rel="noreferrer" className="max-w-sm">
                        {/* Signed link to the private bucket, valid for a few minutes. */}
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={url}
                          alt={`Photo at ${fmtTime(e.occurred_at, tz)}`}
                          className="bg-surface-2 aspect-4/3 w-full rounded-2xl object-cover"
                        />
                      </a>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </Card>
    </>
  );
}
