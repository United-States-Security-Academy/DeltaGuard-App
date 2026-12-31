import {
  addDaysIso,
  fromZoned,
  INCIDENT_SEVERITY_LABELS,
  type IncidentSeverity,
  incidentCategoryLabel,
  todayInZone,
  zoneAbbreviation,
} from '@deltaguard/shared';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { Suspense } from 'react';

import { ChevronRightIcon } from '@/components/icons';
import { type BadgeTone, ErrorText } from '@/components/ui';
import { requireClient } from '@/lib/auth';
import { activeSites, type PortalSite, pickSite } from '@/lib/data';
import { fmtDay, fmtShiftTimes, fmtTime, shiftDetail, shiftState } from '@/lib/format';
import { caughtMessage, loadFailed } from '@/lib/server-errors';
import { createClient } from '@/lib/supabase/server';

import { AutoRefresh } from './auto-refresh';

// The client portal is this one page: for one site at a time, who is on duty
// right now, today's shifts, recent incident reports and recent activity logs.
// Tapping a report or a log opens it. It is laid out as a single site report:
// one sheet, with every list hung on the same date/time column.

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
  await requireClient();
  let sites: PortalSite[];
  try {
    sites = await activeSites();
  } catch (e) {
    return <ErrorText>{caughtMessage(e, 'your sites')}</ErrorText>;
  }

  const site = pickSite((await searchParams).site, sites);

  return (
    <>
      <AutoRefresh />
      {sites.length > 1 ? <SitePicker sites={sites} current={site} /> : null}

      {site ? (
        <SiteView site={site} />
      ) : (
        <div className="panel px-5 py-10 sm:px-8">
          <h1 className="text-xl font-semibold">No active sites</h1>
          <p className="text-muted mt-1">You don’t have any active sites with us yet.</p>
        </div>
      )}
    </>
  );
}

/** One tab per site, the chosen one underlined. Plain links: no JavaScript needed. */
function SitePicker({ sites, current }: { sites: PortalSite[]; current: PortalSite | null }) {
  return (
    <nav aria-label="Your sites" className="border-fg/15 overflow-x-auto border-b">
      <ul className="flex gap-6 px-1 sm:gap-8">
        {sites.map((s) => {
          const active = s.id === current?.id;
          return (
            <li key={s.id}>
              <Link
                href={`/?site=${s.id}`}
                aria-current={active ? 'page' : undefined}
                className={`focus-visible:outline-gold block border-b-2 py-3 text-sm whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 ${
                  active
                    ? 'border-fg font-semibold'
                    : 'text-muted hover:text-fg border-transparent font-medium'
                }`}
              >
                {s.name}
              </Link>
            </li>
          );
        })}
      </ul>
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

  const nowIso = now.toISOString();

  return (
    <article className="panel overflow-hidden">
      <header className="bg-navy px-5 pt-6 pb-6 text-white sm:px-8 sm:pt-8 sm:pb-7">
        <h1 className="text-2xl leading-tight font-semibold tracking-tight text-balance sm:text-3xl">
          {site.name}
        </h1>
        {site.address ? <p className="mt-1.5 text-sm text-white/70">{site.address}</p> : null}
        <RightNow current={current} next={next} tz={tz} />
      </header>

      <Section title="Today’s shifts" note={fmtDay(nowIso, tz)}>
        {todays.length === 0 ? (
          <Empty>No shifts today.</Empty>
        ) : (
          <ul className="divide-line divide-y">
            {todays.map((s) => {
              const state = shiftState(s, now);
              const detail = shiftDetail(s, tz, now);
              const day = fmtDay(s.starts_at, tz);
              return (
                <li key={s.id} className={ROW}>
                  <When
                    main={fmtTime(s.starts_at, tz)}
                    sub={`to ${fmtTime(s.ends_at, tz)}`}
                    // A night shift that began yesterday says so.
                    day={day === fmtDay(nowIso, tz) ? undefined : day}
                  />
                  <div className="flex min-w-0 flex-1 flex-col gap-x-6 gap-y-1 sm:flex-row sm:justify-between">
                    <div className="min-w-0">
                      <p className="font-medium">{s.officer_name}</p>
                      {detail ? <p className="text-muted text-sm">{detail}</p> : null}
                    </div>
                    <Status tone={state.tone}>{state.label}</Status>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      <Section
        title="Incident reports"
        note={`Last ${INCIDENT_DAYS} days`}
        about="Each report appears here once DeltaGuard has reviewed it."
      >
        {incidents.error ? (
          <ErrorText>{loadFailed('incident reports', incidents.error)}</ErrorText>
        ) : incidents.data.length === 0 ? (
          <Empty>No incident reports in the last {INCIDENT_DAYS} days.</Empty>
        ) : (
          <ul className="divide-line divide-y">
            {incidents.data.map((i) => (
              <LinkRow
                key={i.id}
                href={`/incidents/${i.id}`}
                when={<When main={fmtDay(i.occurred_at, tz)} sub={fmtTime(i.occurred_at, tz)} />}
              >
                <p className="font-medium">{incidentCategoryLabel(i.category)}</p>
                <p className="mt-0.5 line-clamp-2 text-sm leading-6">{i.summary}</p>
                <p className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1">
                  <Severity severity={i.severity as IncidentSeverity} />
                  {i.photo_count > 0 ? (
                    <span className="text-muted text-sm">{count(i.photo_count, 'photo')}</span>
                  ) : null}
                </p>
              </LinkRow>
            ))}
          </ul>
        )}
      </Section>

      <Section
        title="Activity logs"
        note={`Last ${ACTIVITY_DAYS} days`}
        about="What the officers recorded during each shift."
      >
        {reports.error ? (
          <ErrorText>{loadFailed('activity logs', reports.error)}</ErrorText>
        ) : reports.data.length === 0 ? (
          <Empty>No activity logs in the last {ACTIVITY_DAYS} days.</Empty>
        ) : (
          <ul className="divide-line divide-y">
            {reports.data.map((r) => (
              <LinkRow
                key={r.id}
                href={`/activity/${r.id}`}
                when={<When main={fmtDay(r.shift_starts_at, tz)} />}
              >
                <p className="font-medium">{r.officer_name}</p>
                <p className="text-muted text-sm">
                  {fmtShiftTimes(r.shift_starts_at, r.shift_ends_at, tz)}
                </p>
                <p className="text-muted text-sm">
                  {count(r.entry_count, 'entry', 'entries')}
                  {r.photo_count > 0 ? `, ${count(r.photo_count, 'photo')}` : ''}
                </p>
              </LinkRow>
            ))}
          </ul>
        )}
      </Section>

      <p className="border-line text-muted border-t px-5 py-4 text-sm sm:px-8">
        Updated {fmtTime(nowIso, tz)} {zoneAbbreviation(tz, now)}, local time at the site. This page
        refreshes every minute.
      </p>
    </article>
  );
}

/** Who is at the site at this moment: the first thing a client wants to know. */
function RightNow({ current, next, tz }: { current: Shift[]; next?: Shift; tz: string }) {
  return (
    <div className="mt-6 border-t border-white/15 pt-5">
      <h2 className="text-sm text-white/70">Right now</h2>
      {current.length === 0 ? (
        <>
          <p className="mt-1 text-lg font-medium">No officer is scheduled at this moment.</p>
          {next ? (
            <p className="mt-0.5 text-sm text-white/70">
              Next: {next.officer_name}, {fmtDay(next.starts_at, tz)} at{' '}
              {fmtTime(next.starts_at, tz)}
            </p>
          ) : null}
        </>
      ) : (
        <ul className="mt-2 grid gap-x-8 gap-y-4 sm:grid-cols-2">
          {current.map((s) => {
            const here = s.status === 'in_progress';
            return (
              <li key={s.id} className="flex gap-3">
                <span
                  aria-hidden="true"
                  className={`mt-2.5 size-2 shrink-0 rounded-full ${here ? 'bg-emerald-400' : 'bg-amber-400'}`}
                />
                <div className="min-w-0">
                  <p className="text-lg font-medium">{s.officer_name}</p>
                  <p className={`text-sm ${here ? 'text-white/70' : 'text-amber-200'}`}>
                    {here
                      ? `On duty since ${fmtTime(s.clock_in_at ?? s.starts_at, tz)}, until ${fmtTime(s.ends_at, tz)}`
                      : `Due at ${fmtTime(s.starts_at, tz)}, not clocked in yet`}
                  </p>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function Section({
  title,
  note,
  about,
  children,
}: {
  title: string;
  /** The period covered, opposite the title. */
  note: string;
  about?: string;
  children: ReactNode;
}) {
  return (
    <section className="border-line px-5 pt-7 pb-4 not-first-of-type:border-t sm:px-8">
      <div className="flex items-baseline justify-between gap-4">
        <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
        <p className="text-muted shrink-0 text-sm">{note}</p>
      </div>
      {about ? <p className="text-muted text-sm">{about}</p> : null}
      <div className="mt-2">{children}</div>
    </section>
  );
}

const ROW = 'flex gap-4 py-4 sm:gap-6';

/** The date or time column every list shares. */
function When({ day, main, sub }: { day?: string; main: string; sub?: string }) {
  return (
    <div className="w-22 shrink-0 text-sm leading-6 tabular-nums">
      {day ? <p className="text-muted">{day}</p> : null}
      <p>{main}</p>
      {sub ? <p className="text-muted">{sub}</p> : null}
    </div>
  );
}

function LinkRow({ href, when, children }: { href: string; when: ReactNode; children: ReactNode }) {
  return (
    <li>
      <Link
        href={href}
        className={`${ROW} group hover:bg-surface-2 focus-visible:outline-gold -mx-5 px-5 transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 sm:-mx-8 sm:px-8`}
      >
        {when}
        <div className="min-w-0 flex-1">{children}</div>
        <ChevronRightIcon className="text-muted group-hover:text-fg mt-1 size-4 shrink-0" />
      </Link>
    </li>
  );
}

const DOT: Record<BadgeTone, string> = {
  neutral: 'bg-slate-400',
  good: 'bg-emerald-600 dark:bg-emerald-400',
  warn: 'bg-amber-500',
  bad: 'bg-red-600 dark:bg-red-400',
};

/** A status in plain words; the dot only repeats what the words say. */
function Status({ tone, children }: { tone: BadgeTone; children: ReactNode }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-2 self-start text-sm leading-6">
      <span aria-hidden="true" className={`size-2 rounded-full ${DOT[tone]}`} />
      {children}
    </span>
  );
}

const SEVERITY_TONE: Record<IncidentSeverity, BadgeTone> = {
  low: 'neutral',
  medium: 'warn',
  high: 'bad',
  critical: 'bad',
};

function Severity({ severity }: { severity: IncidentSeverity }) {
  return (
    <Status tone={SEVERITY_TONE[severity] ?? 'neutral'}>
      {INCIDENT_SEVERITY_LABELS[severity] ?? severity} severity
    </Status>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="text-muted py-3">{children}</p>;
}

function count(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}
