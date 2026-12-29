import {
  formatTimeRange,
  INCIDENT_PHOTOS_BUCKET,
  INCIDENT_STATUS_LABELS,
  incidentCategoryLabel,
  PHOTO_AI_LABEL,
  recordIdSchema,
  SIGNED_URL_MAX_SECONDS,
} from '@deltaguard/shared';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';

import { IncidentStatusBadge, SeverityBadge } from '@/components/status';
import { Card, ErrorText } from '@/components/ui';
import { requireStaff } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';

import { getTimeZone, siteZoneOr } from '../../schedule/data';
import { formatWhen, type LoadedIncident, loadIncident } from '../data';
import { ReviewForm } from './review-form';
import { caughtMessage } from '@/lib/server-errors';

type Props = PageProps<'/incidents/[id]'>;

/** Photos are shown through signed links that expire after this long. */
const PHOTO_URL_SECONDS = SIGNED_URL_MAX_SECONDS;

export default function IncidentPage({ params }: Props) {
  return (
    <div className="flex flex-col gap-6">
      <Link href="/incidents" className="text-sm text-slate-500 hover:underline">
        ← Incidents
      </Link>
      <Suspense fallback={<p className="text-slate-500">Loading report…</p>}>
        <IncidentContent params={params} />
      </Suspense>
    </div>
  );
}

async function IncidentContent({ params }: Pick<Props, 'params'>) {
  const staff = await requireStaff();
  const id = recordIdSchema.safeParse(await params);
  if (!id.success) notFound();

  const supabase = await createClient();
  let incident;
  try {
    incident = await loadIncident(supabase, id.data.id);
  } catch (e) {
    return <ErrorText>{caughtMessage(e, 'this report')}</ErrorText>;
  }
  if (!incident) notFound();
  // In the site's local time (phase 23a), else the company's.
  const timeZone = siteZoneOr(incident.sites?.time_zone, await getTimeZone(supabase));
  const when = (iso: string) => formatWhen(iso, timeZone);

  const paths = incident.incident_photos.map((p) => p.storage_path);
  const signed = paths.length
    ? await supabase.storage.from(INCIDENT_PHOTOS_BUCKET).createSignedUrls(paths, PHOTO_URL_SECONDS)
    : { data: [] };
  const photoRows = new Map(incident.incident_photos.map((p) => [p.storage_path, p]));
  const photos = (signed.data ?? []).flatMap((s) =>
    s.signedUrl && s.path
      ? [{ path: s.path, signedUrl: s.signedUrl, details: photoRows.get(s.path) ?? null }]
      : [],
  );

  const reviewable =
    (incident.status === 'submitted' || incident.status === 'under_review') &&
    incident.officer_id !== staff.userId;

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-2">
          <h1 className="text-2xl font-bold">
            {incidentCategoryLabel(incident.category)} at {incident.sites?.name ?? 'unknown site'}
          </h1>
          <div className="flex flex-wrap items-center gap-2 text-sm text-slate-500">
            <SeverityBadge severity={incident.severity} />
            <IncidentStatusBadge status={incident.status} />
            <span>{when(incident.occurred_at)}</span>
          </div>
        </div>
        <a
          href={`/incidents/${incident.id}/pdf`}
          className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
        >
          Export PDF
        </a>
      </div>

      {reviewable ? (
        <Card title="Review">
          <ReviewForm id={incident.id} status={incident.status} />
        </Card>
      ) : incident.status === 'returned' ? (
        <Card title="Returned to the officer">
          <p className="text-sm whitespace-pre-wrap">{incident.review_notes}</p>
          <p className="mt-2 text-xs text-slate-500">
            Waiting for {incident.officer?.full_name ?? 'the officer'} to edit and resubmit it.
          </p>
        </Card>
      ) : incident.officer_id === staff.userId ? (
        <p className="text-sm text-slate-500">You filed this report, so someone else reviews it.</p>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="flex flex-col gap-6 lg:col-span-2">
          <Card title="What happened">
            <p className="text-sm leading-6 whitespace-pre-wrap">{incident.description}</p>
          </Card>
          <Card title="People involved">
            <p className="text-sm leading-6 whitespace-pre-wrap">
              {incident.people_involved ?? 'None recorded.'}
            </p>
          </Card>
          <Card title={`Photos (${photos.length})`}>
            {photos.length === 0 ? (
              <p className="text-sm text-slate-500">No photos.</p>
            ) : (
              <div className="grid gap-4 sm:grid-cols-2">
                {photos.map((p, i) => (
                  <figure key={p.path} className="flex flex-col gap-2">
                    <a href={p.signedUrl} target="_blank" rel="noreferrer">
                      {/* Signed URL to a private bucket: next/image can't optimise it. */}
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={p.signedUrl}
                        alt={p.details?.caption ?? `Incident photo ${i + 1}`}
                        className="aspect-[4/3] w-full rounded-lg object-cover"
                      />
                    </a>
                    {p.details?.ai_assisted ? <PhotoDetails details={p.details} /> : null}
                  </figure>
                ))}
              </div>
            )}
          </Card>
        </div>

        <div className="flex flex-col gap-6">
          <Card title="Details">
            <dl className="flex flex-col gap-3 text-sm">
              <Detail label="Reported by">
                <Link href={`/officers/${incident.officer_id}`} className="hover:underline">
                  {incident.officer?.full_name ?? 'Unknown'}
                </Link>
                {incident.officer?.phone ? ` · ${incident.officer.phone}` : ''}
              </Detail>
              <Detail label="Site">
                {incident.sites?.name ?? '—'}
                {incident.sites?.clients?.name ? ` (${incident.sites.clients.name})` : ''}
                {incident.sites?.address ? (
                  <span className="block text-slate-500">{incident.sites.address}</span>
                ) : null}
              </Detail>
              <Detail label="Shift">
                {incident.shifts
                  ? formatTimeRange(incident.shifts.starts_at, incident.shifts.ends_at, timeZone)
                  : 'Not linked to a shift'}
              </Detail>
              <Detail label="Police called">{incident.police_called ? 'Yes' : 'No'}</Detail>
              <Detail label="Submitted">{when(incident.submitted_at)}</Detail>
              {incident.reviewed_at ? (
                <Detail label="Reviewed">
                  {when(incident.reviewed_at)}
                  {incident.reviewer?.full_name ? ` by ${incident.reviewer.full_name}` : ''}
                </Detail>
              ) : null}
            </dl>
          </Card>

          <Card title="History">
            <ol className="flex flex-col gap-3 text-sm">
              {incident.history.map((h) => (
                <li key={h.id} className="border-l-2 border-slate-200 pl-3 dark:border-slate-700">
                  <p className="font-medium">
                    {h.from_status ? INCIDENT_STATUS_LABELS[h.from_status] : 'Filed'} →{' '}
                    {INCIDENT_STATUS_LABELS[h.to_status]}
                  </p>
                  <p className="text-slate-500">
                    {when(h.changed_at)}
                    {h.profiles?.full_name ? ` · ${h.profiles.full_name}` : ''}
                  </p>
                  {h.notes ? <p className="mt-1 whitespace-pre-wrap">{h.notes}</p> : null}
                </li>
              ))}
            </ol>
          </Card>
        </div>
      </div>
    </>
  );
}

type PhotoRow = LoadedIncident['incident_photos'][number];

/** Details the officer confirmed from the AI suggestion (phase 21). */
function PhotoDetails({ details }: { details: PhotoRow }) {
  const rows: [string, string][] = [];
  if (details.plate_numbers.length) rows.push(['Plates', details.plate_numbers.join(', ')]);
  if (details.visible_text.length) rows.push(['Visible text', details.visible_text.join(' · ')]);
  if (details.damage) rows.push(['Damage', details.damage]);
  if (details.people_count !== null) rows.push(['People', String(details.people_count)]);
  return (
    <figcaption className="flex flex-col gap-1.5 text-sm">
      <span
        className="self-start rounded-full border border-slate-300 px-2 py-0.5 text-[11px] font-semibold tracking-wide text-slate-500 uppercase dark:border-slate-700"
        title="The officer checked an AI suggestion before submitting"
      >
        {details.ai_edited
          ? 'AI-assisted · edited by officer'
          : 'AI-assisted · confirmed by officer'}
      </span>
      <p className="text-xs text-muted">{PHOTO_AI_LABEL}</p>
      {details.caption ? <p className="leading-5">{details.caption}</p> : null}
      {rows.length ? (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
          {rows.map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-xs tracking-wide text-slate-500 uppercase">{label}</dt>
              <dd className="break-words">{value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </figcaption>
  );
}

function Detail({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs tracking-wide text-slate-500 uppercase">{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}
