import { secureStorage } from './secure-storage';
import { supabase } from './supabase';

// The company's location and AI switches (Settings in the console, phase 26),
// both off by default. The last known values are kept on the phone so they
// hold offline too. The server enforces both as well: with location off it
// stores no position, with AI off it analyses no photo.

export type PrivacySwitches = { location: boolean; ai: boolean };

const KEY = 'deltaguard.privacy_switches';
const OFF: PrivacySwitches = { location: false, ai: false };
const FRESH_TIMEOUT_MS = 4_000;

export async function saveSwitches(value: PrivacySwitches): Promise<void> {
  const json = JSON.stringify(value);
  if ((await secureStorage.getItem(KEY).catch(() => null)) === json) return;
  await secureStorage.setItem(KEY, json).catch(() => undefined);
}

/** The last known switches, at once (SOS never waits for the network). */
export async function storedSwitches(): Promise<PrivacySwitches> {
  try {
    const raw = await secureStorage.getItem(KEY);
    const v = raw ? (JSON.parse(raw) as Partial<PrivacySwitches>) : OFF;
    return { location: v.location === true, ai: v.ai === true };
  } catch {
    return OFF;
  }
}

/** The switches from the server, or the last known ones when it doesn't answer quickly. */
export async function currentSwitches(): Promise<PrivacySwitches> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FRESH_TIMEOUT_MS);
  try {
    const { data } = await supabase
      .from('settings')
      .select('location_enabled, ai_enabled')
      .abortSignal(controller.signal)
      .maybeSingle();
    if (!data) return await storedSwitches();
    const value = { location: data.location_enabled, ai: data.ai_enabled };
    await saveSwitches(value);
    return value;
  } catch {
    return await storedSwitches();
  } finally {
    clearTimeout(timer);
  }
}
