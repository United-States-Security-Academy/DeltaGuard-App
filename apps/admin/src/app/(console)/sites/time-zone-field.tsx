'use client';

import tzLookup from '@photostructure/tz-lookup';
import { zoneAbbreviation, zoneLongName } from '@deltaguard/shared';
import { useMemo } from 'react';

import { Select } from '@/components/ui';

import { ZONES_BY_COUNTRY } from '../settings/zones-by-country';

/**
 * The time zone a map pin is in, worked out in the browser (no network call),
 * or null without a pin / for a point the lookup can't place.
 */
export function zoneAt(latitude: number | null, longitude: number | null): string | null {
  if (latitude === null || longitude === null) return null;
  try {
    return tzLookup(latitude, longitude);
  } catch {
    return null;
  }
}

type ZoneOption = { zone: string; label: string };

/** US zones first (with zone.tab's area notes), then every other country's. */
function zoneOptions(): { us: ZoneOption[]; other: ZoneOption[] } {
  let names: Intl.DisplayNames | null = null;
  try {
    names = new Intl.DisplayNames(['en'], { type: 'region' });
  } catch {
    names = null;
  }
  const city = (zone: string) => zone.split('/').at(-1)!.replaceAll('_', ' ');
  const us = (ZONES_BY_COUNTRY.US ?? []).map(([zone, note]) => ({
    zone,
    label: `${note ?? city(zone)} · ${zoneLongName(zone)} (${zone})`,
  }));
  const other = Object.entries(ZONES_BY_COUNTRY)
    .filter(([code]) => code !== 'US')
    .flatMap(([code, zones]) =>
      zones.map(([zone]) => ({ zone, label: `${names?.of(code) ?? code}: ${city(zone)}` })),
    )
    .sort((a, b) => a.label.localeCompare(b.label));
  return { us, other };
}

/**
 * A site's own time zone (phase 23a). Admins pick it; it is filled in from the
 * map pin when a new site is placed, and an existing site gets a one-click
 * suggestion when its pin is in another zone. Supervisors only see it.
 * Blank = the company zone.
 */
export function TimeZoneField({
  value,
  onChange,
  initial,
  companyZone,
  detected,
  editable,
  existing,
  error,
}: {
  value: string;
  onChange: (zone: string) => void;
  /** The saved value ('' = company zone), to warn when it changes. */
  initial: string;
  companyZone: string;
  /** The zone of the current map pin, if any. */
  detected: string | null;
  editable: boolean;
  /** Editing a saved site (its shifts may already be scheduled). */
  existing: boolean;
  error?: string;
}) {
  const { us, other } = useMemo(() => zoneOptions(), []);
  const effective = value || companyZone;
  const known =
    value === '' || us.some((o) => o.zone === value) || other.some((o) => o.zone === value);

  if (!editable) {
    return (
      <p className="text-sm">
        <span className="font-medium">Time zone:</span> {zoneLongName(effective)} ({effective}
        {value ? '' : ', the company zone'}). Only admins can change it.
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <Select
        label="Time zone"
        name="time_zone"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={error ? true : undefined}
      >
        <option value="">
          Company zone · {zoneLongName(companyZone)} ({companyZone})
        </option>
        {known ? null : <option value={value}>{value}</option>}
        <optgroup label="United States">
          {us.map((o) => (
            <option key={o.zone} value={o.zone}>
              {o.label}
            </option>
          ))}
        </optgroup>
        <optgroup label="Other countries">
          {other.map((o) => (
            <option key={o.zone} value={o.zone}>
              {o.label}
            </option>
          ))}
        </optgroup>
      </Select>
      {error ? <p className="text-sm text-red-600 dark:text-red-400">{error}</p> : null}
      <p className="text-sm text-slate-500">
        Shift times at this site are entered and shown in its local time (
        {zoneAbbreviation(effective)}
        ). Late and missed checks, reminders, welfare night hours and timesheet dates use it too.
      </p>
      {detected && detected !== effective ? (
        <p className="flex flex-wrap items-center gap-2 text-sm text-amber-700 dark:text-amber-300">
          The map pin is in {zoneLongName(detected)} ({detected}).
          <button type="button" className="underline" onClick={() => onChange(detected)}>
            Use it
          </button>
        </p>
      ) : null}
      {existing && value !== initial ? (
        <p role="alert" className="text-sm text-amber-700 dark:text-amber-300">
          Shifts already scheduled here keep their exact start and end moments, so their local times
          will look different after this change. Check this site&rsquo;s upcoming shifts.
        </p>
      ) : null}
    </div>
  );
}
