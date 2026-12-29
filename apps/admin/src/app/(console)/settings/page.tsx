import { Suspense } from 'react';

import { Card, ErrorText } from '@/components/ui';
import { requireAdmin } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';

import { type CountryOption, SettingsForm } from './settings-form';
import { ZONES_BY_COUNTRY } from './zones-by-country';
import { loadFailed } from '@/lib/server-errors';

export default function SettingsPage() {
  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-bold">Settings</h1>
      <Suspense fallback={<p className="text-slate-500">Loading settings…</p>}>
        <SettingsContent />
      </Suspense>
    </div>
  );
}

/** "America/Indiana/Indianapolis" + note -> "Indianapolis · Eastern - IN (most areas)". */
function zoneLabel(zone: string, note?: string): string {
  const city = zone.split('/').pop()!.replaceAll('_', ' ');
  return note ? `${city} · ${note}` : city;
}

/**
 * Countries with their zones for the picker: United States first (Deltacon is
 * in Texas), then A-Z by English name. A saved zone that isn't any country's
 * (e.g. UTC) is kept selectable under "Other".
 */
function countryOptions(current: string): CountryOption[] {
  const names = new Intl.DisplayNames(['en'], { type: 'region' });
  const list: CountryOption[] = Object.entries(ZONES_BY_COUNTRY).map(([code, zones]) => ({
    code,
    name: names.of(code) ?? code,
    zones: zones.map(([zone, note]) => ({ value: zone, label: zoneLabel(zone, note) })),
  }));
  list.sort((a, b) =>
    a.code === 'US' ? -1 : b.code === 'US' ? 1 : a.name.localeCompare(b.name, 'en'),
  );
  if (!list.some((c) => c.zones.some((z) => z.value === current))) {
    list.push({ code: 'OTHER', name: 'Other', zones: [{ value: current, label: current }] });
  }
  return list;
}

async function SettingsContent() {
  await requireAdmin();
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('settings')
    .select(
      'time_zone, late_grace_minutes, early_clock_in_minutes, low_accuracy_threshold_m, integrity_enforcement, location_enabled, ai_enabled, retention_enabled, retention_months',
    )
    .maybeSingle();

  if (error) return <ErrorText>{loadFailed('settings', error)}</ErrorText>;
  if (!data) return <ErrorText>The settings row is missing.</ErrorText>;

  return (
    <Card>
      <SettingsForm settings={data} countries={countryOptions(data.time_zone)} />
    </Card>
  );
}
