import { toZoned, zoneAbbreviation } from '@deltaguard/shared';

import type { BadgeTone } from '@/components/ui';

// Plain helpers (no 'use client': server pages import them). Times are shown in each SITE's time zone, in US style (Deltacon is
// in Texas): "8:05 AM", "Tue, Apr 1".

const LOCALE = 'en-US';

/** "8:05 AM" in `timeZone`. */
export function fmtTime(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat(LOCALE, { timeZone, hour: 'numeric', minute: '2-digit' }).format(
    new Date(iso),
  );
}

/** "Tue, Apr 1" in `timeZone`. */
export function fmtDay(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat(LOCALE, {
    timeZone,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  }).format(new Date(iso));
}

/** "Apr 1, 2025, 8:05 AM CDT". */
export function fmtDateTime(iso: string, timeZone: string): string {
  const date = new Intl.DateTimeFormat(LOCALE, {
    timeZone,
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date(iso));
  return `${date}, ${fmtTime(iso, timeZone)} ${zoneAbbreviation(timeZone, iso)}`;
}

/** "8:00 AM – 4:00 PM" (adds the end day when the shift ends on another day). */
export function fmtShiftTimes(startsAt: string, endsAt: string, timeZone: string): string {
  const sameDay = toZoned(startsAt, timeZone).date === toZoned(endsAt, timeZone).date;
  const end = sameDay
    ? fmtTime(endsAt, timeZone)
    : `${fmtDay(endsAt, timeZone)} ${fmtTime(endsAt, timeZone)}`;
  return `${fmtTime(startsAt, timeZone)} – ${end}`;
}

/** Minutes between two instants, rounded, never negative. */
export function minutesBetween(fromIso: string, toIso: string): number {
  return Math.max(0, Math.round((Date.parse(toIso) - Date.parse(fromIso)) / 60_000));
}

export type PortalShift = {
  starts_at: string;
  ends_at: string;
  status: string;
  clock_in_at: string | null;
  clock_out_at: string | null;
  arrived_late: boolean;
};

/** A plain-language status for a shift, right now. */
export function shiftState(s: PortalShift, now: Date): { label: string; tone: BadgeTone } {
  const started = Date.parse(s.starts_at) <= now.getTime();
  switch (s.status) {
    case 'missed':
      return { label: 'Missed', tone: 'bad' };
    case 'completed':
      return s.arrived_late
        ? { label: 'Completed · arrived late', tone: 'warn' }
        : { label: 'Completed', tone: 'good' };
    case 'in_progress':
      return s.arrived_late
        ? { label: 'On duty · arrived late', tone: 'warn' }
        : { label: 'On duty', tone: 'good' };
    default:
      return started
        ? { label: 'Not clocked in yet', tone: 'warn' }
        : { label: 'Scheduled', tone: 'neutral' };
  }
}

/** "John Smith arrived 12 min late" style detail for a shift, or null. */
export function shiftDetail(s: PortalShift, timeZone: string, now: Date): string | null {
  const parts: string[] = [];
  if (s.clock_in_at) {
    const late = s.arrived_late ? ` (${minutesBetween(s.starts_at, s.clock_in_at)} min late)` : '';
    parts.push(`Clocked in ${fmtTime(s.clock_in_at, timeZone)}${late}`);
  }
  if (s.clock_out_at) parts.push(`out ${fmtTime(s.clock_out_at, timeZone)}`);
  if (!s.clock_in_at && s.status !== 'missed' && Date.parse(s.starts_at) <= now.getTime()) {
    parts.push(`Started ${minutesBetween(s.starts_at, now.toISOString())} min ago`);
  }
  return parts.length ? parts.join(', ') : null;
}
