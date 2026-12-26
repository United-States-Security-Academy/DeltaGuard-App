import {
  addDaysIso,
  fromZoned,
  type IncidentSeverity,
  incidentCategoryLabel,
  todayInZone,
  zoneAbbreviation,
} from '@deltaguard/shared';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { Suspense } from 'react';

import { ChevronRightIcon } from '@/components/icons';
import { SeverityBadge } from '@/components/severity-badge';
import { Badge, ErrorText } from '@/components/ui';
import { requireClient } from '@/lib/auth';
import { activeSites, type PortalSite, pickSite } from '@/lib/data';
import { fmtDay, fmtShiftTimes, fmtTime, shiftDetail, shiftState } from '@/lib/format';
import { caughtMessage, loadFailed } from '@/lib/server-errors';
import { createClient } from '@/lib/supabase/server';

import { AutoRefresh } from './auto-refresh';

// The client portal is this one page: for one site at a time, who is on duty
// right now, today's shifts, recent incident reports and recent activity logs.
// Tapping a report or a log opens it.

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** How far back the two lists go. */
const INCIDENT_DAYS = 30;
const ACTIVITY_DAYS = 7;

type Shift = {
  id: string;
  officer_name: string;
  starts_at: string;
  ends_at: string;
  status: string;
  clock_in_at: string | null;
  clock_out_at: string | null;
  arrived_late: boolean;
};

export default function HomePage({ searchParams }: PageProps<'/'>) {
  return (
    <Suspense fallback={<p className="text-muted">Loading your sites…</p>}>
      <Home searchParams={searchParams} />
    </Suspense>
  );
}

async function Home({ searchParams }: Pick<PageProps<'/'>, 'searchParams'>) {
  const me = await requireClient();
  let sites: PortalSite[];
  try {
    sites = await activeSites();
  } catch (e) {
    return <ErrorText>{caughtMessage(e, 'your sites')}</ErrorText>;
  }

  const site = pickSite((await searchParams).site, sites);
  const firstName = me.fullName?.trim().split(/\s+/)[0];

  return (
    <>
      <AutoRefresh />
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-bold">{firstName ? `Hello, ${firstName}` : 'Your sites'}</h1>
        <p className="text-muted text-sm">
          What is happening at your {sites.length > 1 ? 'sites' : 'site'}. This page updates by
          itself every minute.
        </p>
      </div>

      {sites.length > 1 ? <SitePicker sites={sites} current={site} /> : null}

      {site ? (
        <SiteView site={site} />
      ) : (
        <p className="panel text-muted p-8 text-center">
          You don’t have any active sites with us yet.
        </p>
      )}
    </>
  );
}

/** One button per site; the chosen one is filled. Plain links: no JavaScript needed. */
function SitePicker({ sites, current }: { sites: PortalSite[]; current: PortalSite | null }) {
  return (
    <nav aria-label="Your sites" className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
      {sites.map((s) => {
        const active = s.id === current?.id;
        return (
          <Link
            key={s.id}
            href={`/?site=${s.id}`}
            aria-current={active ? 'page' : undefined}
            className={`rounded-full px-4 py-2 text-sm font-medium whitespace-nowrap transition-colors ${
              active
                ? 'bg-ink dark:bg-gold dark:text-ink text-white'
                : 'bg-surface text-muted hover:text-fg shadow-sm'
            }`}
          >
            {s.name}
          </Link>
        );
      })}
    </nav>
  );
}

async function SiteView({ site }: { site: PortalSite }) {
  const supabase = await createClient();
  const now = new Date();
  const tz = site.time_zone;

  const [shifts, incidents, reports] = await Promise.all([
    supabase.rpc('portal_shifts', {
      p_from: new Date(now.getTime() - 36 * HOUR).toISOString(),
      p_to: new Date(now.getTime() + 36 * HOUR).toISOString(),
      p_site_id: site.id,
    }),
    supabase.rpc('portal_incidents', {
      p_from: new Date(now.getTime() - INCIDENT_DAYS * DAY).toISOString(),
      p_to: new Date(now.getTime() + HOUR).toISOString(),
      p_site_id: site.id,
    }),
    supabase.rpc('portal_activity_reports', {
      p_from: new Date(now.getTime() - ACTIVITY_DAYS * DAY).toISOString(),
      p_to: new Date(now.getTime() + HOUR).toISOString(),
      p_site_id: site.id,
    }),
  ]);
  if (shifts.error) return <ErrorText>{loadFailed('today’s shifts', shifts.error)}</ErrorText>;

  // Today = the site's own calendar day.
  const today = todayInZone(tz, now);
  const dayStart = fromZoned(today, '00:00', tz).getTime();
  const dayEnd = fromZoned(addDaysIso(today, 1), '00:00', tz).getTime();
  const todays: Shift[] = shifts.data.filter(
    (s) => Date.parse(s.starts_at) < dayEnd && Date.parse(s.ends_at) > dayStart,
  );
  const current = todays.filter(
    (s) =>
      s.status === 'in_progress' ||
      (s.status !== 'missed' &&
        s.status !== 'completed' &&
        Date.parse(s.starts_at) <= now.getTime() &&
        Date.parse(s.ends_at) > now.getTime()),
  );
  const next = shifts.data.find(
    (s) => Date.parse(s.starts_at) > now.getTime() && s.status !== 'missed',
  );

  return (
    <>
      <section className="panel flex flex-col gap-4 p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="text-xl font-semibold">{site.name}</h2>
            {site.address ? <p className="text-muted text-sm">{site.address}</p> : null}
          </div>
          <p className="text-muted text-sm">
            Local time {fmtTime(now.toISOString(), tz)} {zoneAbbreviation(tz, now)}
          </p>
        </div>
        <RightNow current={current} next={next} tz={tz} />
      </section>

      <Section title="Today’s shifts">
        {todays.length === 0 ? (
          <Empty>No shifts today.</Empty>
        ) : (
          <ul className="divide-line divide-y">
            {todays.map((s) => {
              const state = shiftState(s, now);
              const detail = shiftDetail(s, tz, now);
              return (
                <li key={s.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-3">
                  <span className="w-44 shrink-0 text-sm tabular-nums">
                    {fmtShiftTimes(s.starts_at, s.ends_at, tz)}
                  </span>
                  <span className="min-w-0 flex-1 font-medium">{s.officer_name}</span>
                  <Badge tone={state.tone}>{state.label}</Badge>
                  {detail ? <span className="text-muted w-full text-sm">{detail}</span> : null}
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      <Section
        title="Incident reports"
        note={`Last ${INCIDENT_DAYS} days. Reports appear here once Deltacon has reviewed them.`}
      >
        {incidents.error ? (
          <ErrorText>{loadFailed('incident reports', incidents.error)}</ErrorText>
        ) : incidents.data.length === 0 ? (
          <Empty>No incident reports in the last {INCIDENT_DAYS} days.</Empty>
        ) : (
          <ul className="divide-line divide-y">
            {incidents.data.map((i) => (
              <Row key={i.id} href={`/incidents/${i.id}`}>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{incidentCategoryLabel(i.category)}</span>
                  <SeverityBadge severity={i.severity as IncidentSeverity} />
                </div>
                <p className="text-muted text-sm">
                  {fmtDay(i.occurred_at, tz)} at {fmtTime(i.occurred_at, tz)}
                  {i.photo_count > 0
                    ? ` · ${i.photo_count} photo${i.photo_count === 1 ? '' : 's'}`
                    : ''}
                </p>
                <p className="line-clamp-2 text-sm">{i.summary}</p>
              </Row>
            ))}
          </ul>
        )}
      </Section>

      <Section
        title="Activity logs"
        note={`Last ${ACTIVITY_DAYS} days: what the officers recorded during each shift.`}
      >
        {reports.error ? (
          <ErrorText>{loadFailed('activity logs', reports.error)}</ErrorText>
        ) : reports.data.length === 0 ? (
          <Empty>No activity logs in the last {ACTIVITY_DAYS} days.</Empty>
        ) : (
          <ul className="divide-line divide-y">
            {reports.data.map((r) => (
              <Row key={r.id} href={`/activity/${r.id}`}>
                <span className="font-medium">
                  {fmtDay(r.shift_starts_at, tz)} · {r.officer_name}
                </span>
                <p className="text-muted text-sm">
                  {fmtShiftTimes(r.shift_starts_at, r.shift_ends_at, tz)} ·{' '}
                  {r.entry_count === 1 ? '1 entry' : `${r.entry_count} entries`}
                  {r.photo_count > 0
                    ? `, ${r.photo_count} photo${r.photo_count === 1 ? '' : 's'}`
                    : ''}
                </p>
              </Row>
            ))}
          </ul>
        )}
      </Section>
    </>
  );
}

function RightNow({ current, next, tz }: { current: Shift[]; next?: Shift; tz: string }) {
  return (
    <div className="bg-surface-2 rounded-2xl p-4">
      <p className="text-muted mb-2 text-xs font-semibold tracking-wider uppercase">Right now</p>
      {current.length === 0 ? (
        <div>
          <p className="font-medium">No officer is scheduled at this moment.</p>
          {next ? (
            <p className="text-muted text-sm">
              Next: {next.officer_name}, {fmtDay(next.starts_at, tz)} at{' '}
              {fmtTime(next.starts_at, tz)}
            </p>
          ) : null}
        </div>
      ) : (
        <ul className="flex flex-col gap-3">
          {current.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
              {s.status === 'in_progress' ? (
                <>
                  <span aria-hidden="true" className="size-2.5 rounded-full bg-emerald-500" />
                  <span className="font-semibold">{s.officer_name} is on duty</span>
                  <span className="text-muted text-sm">
                    since {fmtTime(s.clock_in_at ?? s.starts_at, tz)}, until{' '}
                    {fmtTime(s.ends_at, tz)}
                  </span>
                </>
              ) : (
                <>
                  <span aria-hidden="true" className="size-2.5 rounded-full bg-amber-500" />
                  <span className="font-semibold">{s.officer_name} has not clocked in yet</span>
                  <span className="text-muted text-sm">
                    The shift started at {fmtTime(s.starts_at, tz)}.
                  </span>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className="panel p-5 sm:p-6">
      <h2 className="text-lg font-semibold">{title}</h2>
      {note ? <p className="text-muted text-sm">{note}</p> : null}
      <div className="mt-3">{children}</div>
    </section>
  );
}

function Row({ href, children }: { href: string; children: ReactNode }) {
  return (
    <li>
      <Link
        href={href}
        className="hover:bg-surface-2 -mx-2 flex items-center gap-3 rounded-xl px-2 py-3 transition-colors"
      >
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">{children}</div>
        <ChevronRightIcon className="text-muted size-5 shrink-0" />
      </Link>
    </li>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="text-muted py-2 text-sm">{children}</p>;
}
