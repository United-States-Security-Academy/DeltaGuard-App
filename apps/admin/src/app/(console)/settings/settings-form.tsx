'use client';

import { useActionState, useEffect, useState } from 'react';

import { LegalLinks } from '@/components/legal';
import { Button, Field, FormMessage, Select } from '@/components/ui';

import { updateSettings } from './actions';

type Settings = {
  time_zone: string;
  late_grace_minutes: number;
  early_clock_in_minutes: number;
  low_accuracy_threshold_m: number;
  integrity_enforcement: string;
  location_enabled: boolean;
  ai_enabled: boolean;
  retention_enabled: boolean;
  retention_months: number;
};

export type CountryOption = {
  code: string;
  name: string;
  zones: { value: string; label: string }[];
};

function countryOf(countries: CountryOption[], zone: string): string {
  return countries.find((c) => c.zones.some((z) => z.value === zone))?.code ?? countries[0]!.code;
}

function formatNow(timeZone: string, now: Date): string {
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone,
      weekday: 'short',
      hour: 'numeric',
      minute: '2-digit',
      timeZoneName: 'short',
    }).format(now);
  } catch {
    return '';
  }
}

export function SettingsForm({
  settings,
  countries,
}: {
  settings: Settings;
  countries: CountryOption[];
}) {
  const [state, action, pending] = useActionState(updateSettings, null);
  const [zone, setZone] = useState(settings.time_zone);
  const [country, setCountry] = useState(() => countryOf(countries, settings.time_zone));
  const countryZones = countries.find((c) => c.code === country)?.zones ?? [];
  // Rendered after mount only, so server and browser HTML match.
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    const tick = () => setNow(new Date());
    const first = setTimeout(tick, 0);
    const id = setInterval(tick, 30_000);
    return () => {
      clearTimeout(first);
      clearInterval(id);
    };
  }, []);

  const errors = state?.fieldErrors;
  const zoneChanged = zone !== settings.time_zone;

  return (
    <form action={action} className="flex flex-col gap-6">
      <section className="flex flex-col gap-2">
        <h2 className="font-semibold">Time zone</h2>
        <p className="text-sm text-muted">
          Used for shift times typed in the console, where each day and week starts, late and missed
          checks, and which day a timesheet entry belongs to.
        </p>
        <div className="grid max-w-2xl gap-4 sm:grid-cols-2">
          <Select
            label="Country"
            value={country}
            onChange={(e) => {
              const next = e.target.value;
              setCountry(next);
              // Pick the country's first (main) zone; the admin can refine below.
              const first = countries.find((c) => c.code === next)?.zones[0];
              if (first) setZone(first.value);
            }}
          >
            {countries.map((c) => (
              <option key={c.code} value={c.code}>
                {c.name}
              </option>
            ))}
          </Select>
          <Select
            label="City / time zone"
            name="time_zone"
            value={zone}
            onChange={(e) => setZone(e.target.value)}
          >
            {countryZones.map((z) => (
              <option key={z.value} value={z.value}>
                {z.label}
              </option>
            ))}
          </Select>
        </div>
        <div className="max-w-2xl">
          <p className="text-xs text-muted">
            {zone}
            {country === 'US' ? ' · Texas (most of it) is Chicago, Central time.' : ''}
          </p>
          {errors?.time_zone ? (
            <p className="mt-1 text-sm text-red-600 dark:text-red-400">{errors.time_zone}</p>
          ) : null}
          {now ? <p className="mt-1.5 text-sm text-muted">Now: {formatNow(zone, now)}</p> : null}
        </div>
        {zoneChanged ? (
          <p className="max-w-2xl rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
            Existing shifts keep their exact moment in time, so they will show at different clock
            times in the new zone (a 07:00 shift in the old zone may show as the night before).
            Check upcoming shifts on the schedule after saving. Timesheet entries already recorded
            keep their work date.
          </p>
        ) : null}
      </section>

      <section className="flex flex-col gap-4">
        <h2 className="font-semibold">Clock-in rules</h2>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field
            label="Late after (minutes)"
            name="late_grace_minutes"
            type="number"
            min={0}
            max={240}
            required
            defaultValue={settings.late_grace_minutes}
            error={errors?.late_grace_minutes}
          />
          <Field
            label="Clock-in opens before start (minutes)"
            name="early_clock_in_minutes"
            type="number"
            min={0}
            max={720}
            required
            defaultValue={settings.early_clock_in_minutes}
            error={errors?.early_clock_in_minutes}
          />
          <Field
            label="Flag GPS accuracy worse than (metres)"
            name="low_accuracy_threshold_m"
            type="number"
            min={5}
            max={5000}
            required
            defaultValue={settings.low_accuracy_threshold_m}
            error={errors?.low_accuracy_threshold_m}
          />
        </div>
        <p className="text-sm text-muted">
          A clock-in later than the start time plus the grace period is flagged late. With no
          clock-in by then, the shift is marked missed a few minutes later.
        </p>
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="font-semibold">Phone security</h2>
        <p className="max-w-2xl text-sm text-muted">
          Phones are checked with Apple App Attest / Google Play Integrity, and report rooting,
          emulators and fake-location apps. Supervisors are always told. Choose what happens to
          clock-ins, quiz submissions and form signing from a phone that fails.
        </p>
        <div className="max-w-md">
          <Select
            label="Phones that fail the check"
            name="integrity_enforcement"
            defaultValue={settings.integrity_enforcement}
          >
            <option value="monitor">Flag their actions (recommended to start)</option>
            <option value="block">Refuse clock-in, quizzes and form signing</option>
          </Select>
        </div>
        <p className="max-w-2xl text-sm text-muted">
          A phone whose check couldn&apos;t run (no connection, service not set up) is only ever
          flagged, never refused.
        </p>
      </section>

      <section className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <h2 className="font-semibold">Privacy</h2>
          <p className="max-w-2xl text-sm text-muted">
            Everything here is off until you turn it on. Changes are recorded in the audit log.
          </p>
        </div>
        <Switch
          name="location_enabled"
          label="Location"
          defaultChecked={settings.location_enabled}
          text="On: officers can clock in only at the site, and an SOS carries their position, on or off duty. Off: no location is saved, clock-ins aren’t checked against the site, and an SOS goes out without a position."
        />
        <Switch
          name="ai_enabled"
          label="AI photo suggestions"
          defaultChecked={settings.ai_enabled}
          text="On: incident photos of people who agreed to the privacy notice are sent to an AI service (Anthropic) for a suggested description. Off: no photo is sent."
        />
        <Switch
          name="retention_enabled"
          label="Delete old location data"
          defaultChecked={settings.retention_enabled}
          text="On: positions older than the months below are deleted every night and can’t be recovered. Reports, photos, timesheets and SOS records are kept. Off: nothing is deleted."
        />
        <div className="max-w-xs">
          <Field
            label="Keep location data for (months)"
            name="retention_months"
            type="number"
            min={1}
            max={120}
            required
            defaultValue={settings.retention_months}
            error={errors?.retention_months}
          />
        </div>
        <LegalLinks />
      </section>

      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={pending}>
          {pending ? 'Saving…' : 'Save settings'}
        </Button>
        <FormMessage state={state} />
      </div>
    </form>
  );
}

function Switch({
  name,
  label,
  text,
  defaultChecked,
}: {
  name: string;
  label: string;
  text: string;
  defaultChecked: boolean;
}) {
  return (
    <label className="flex max-w-2xl items-start gap-3 text-sm">
      <input
        // Remounted when the saved value changes, so it always shows what is stored.
        key={String(defaultChecked)}
        type="checkbox"
        name={name}
        defaultChecked={defaultChecked}
        className="mt-1 size-4 shrink-0 accent-gold"
      />
      <span className="flex flex-col gap-0.5">
        <span className="font-medium">{label}</span>
        <span className="text-muted">{text}</span>
      </span>
    </label>
  );
}
