import {
  INCIDENT_PHOTOS_BUCKET,
  type IncidentSeverity,
  incidentCategoryLabel,
  PHOTO_AI_LABEL,
  recordIdSchema,
  SIGNED_URL_MAX_SECONDS,
} from '@deltaguard/shared';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';

import { SeverityBadge } from '@/components/severity-badge';
import { Card, ErrorText } from '@/components/ui';
import { requireClient } from '@/lib/auth';
import { loadFailed } from '@/lib/server-errors';
import { createClient } from '@/lib/supabase/server';

import { fmtDateTime, fmtDay, fmtShiftTimes } from '@/lib/format';

type Props = PageProps<'/incidents/[id]'>;
type Photo = { path: string; caption: string | null; ai_assisted?: boolean };

export default function PortalIncidentPage({ params }: Props) {
  return (
    <Suspense fallback={<p className="text-muted">Loading the report…</p>}>
      <Incident params={params} />
    </Suspense>
  );
}

async function Incident({ params }: Pick<Props, 'params'>) {
  await requireClient();
  const id = recordIdSchema.safeParse(await params);
  if (!id.success) notFound();

  const supabase = await createClient();
  const { data: incident, error } = await supabase
    .rpc('portal_incident', { p_id: id.data.id })
    .maybeSingle();
  if (error) return <ErrorText>{loadFailed('this report', error)}</ErrorText>;
  // Not theirs, or not approved yet: the same "not found" either way.
  if (!incident) notFound();

  const tz = incident.site_time_zone;
  const photos = (incident.photos as Photo[] | null) ?? [];
  const signed = photos.length
    ? await supabase.storage.from(INCIDENT_PHOTOS_BUCKET).createSignedUrls(
        photos.map((p) => p.path),
        SIGNED_URL_MAX_SECONDS,
      )
    : { data: [] };
  const details = new Map(photos.map((p) => [p.path, p]));
  const shown = (signed.data ?? []).flatMap((s) =>
    s.signedUrl && s.path
      ? [
          {
            url: s.signedUrl,
            caption: details.get(s.path)?.caption ?? null,
            ai: details.get(s.path)?.ai_assisted === true,
          },
        ]
      : [],
  );

  return (
    <>
      <Link href={`/?site=${incident.site_id}`} className="text-muted text-sm hover:underline">
        ← Back to {incident.site_name}
      </Link>
      <div className="flex flex-col gap-2">
        <h1 className="text-2xl font-bold">
          {incidentCategoryLabel(incident.category)} at {incident.site_name}
        </h1>
        <div className="text-muted flex flex-wrap items-center gap-2 text-sm">
          <SeverityBadge severity={incident.severity as IncidentSeverity} />
          <span>{fmtDateTime(incident.occurred_at, tz)}</span>
        </div>
      </div>

      <Card title="Details">
        <dl className="grid gap-4 sm:grid-cols-2">
          {[
            ['When it happened', fmtDateTime(incident.occurred_at, tz)],
            ['Site', [incident.site_name, incident.site_address].filter(Boolean).join(', ')],
            ['Reported by', incident.officer_name],
            [
              'During the shift',
              incident.shift_starts_at && incident.shift_ends_at
                ? `${fmtDay(incident.shift_starts_at, tz)}, ${fmtShiftTimes(incident.shift_starts_at, incident.shift_ends_at, tz)}`
                : 'Not during a scheduled shift',
            ],
            ['Police called', incident.police_called ? 'Yes' : 'No'],
            [
              'Reviewed by DeltaGuard',
              incident.approved_at ? fmtDateTime(incident.approved_at, tz) : 'Yes',
            ],
          ].map(([label, value]) => (
            <div key={label}>
              <dt className="text-muted text-sm">{label}</dt>
              <dd className="font-medium">{value}</dd>
            </div>
          ))}
        </dl>
      </Card>

      <Card title="What happened">
        <p className="leading-7 whitespace-pre-line">{incident.description}</p>
      </Card>

      {incident.people_involved ? (
        <Card title="People involved">
          <p className="leading-7 whitespace-pre-line">{incident.people_involved}</p>
        </Card>
      ) : null}

      {shown.length > 0 ? (
        <Card title={`Photos (${shown.length})`}>
          <ul className="grid gap-4 sm:grid-cols-2">
            {shown.map((p, i) => (
              <li key={p.url} className="flex flex-col gap-2">
                <a href={p.url} target="_blank" rel="noreferrer">
                  {/* Signed link to the private bucket, valid for a few minutes. */}
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={p.url}
                    alt={p.caption ?? `Photo ${i + 1}`}
                    className="bg-surface-2 aspect-4/3 w-full rounded-2xl object-cover"
                  />
                </a>
                {p.caption ? <p className="text-muted text-sm">{p.caption}</p> : null}
                {p.caption && p.ai ? <p className="text-muted text-xs">{PHOTO_AI_LABEL}</p> : null}
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
    </>
  );
}
