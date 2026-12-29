import { LEGAL_VERSION } from '@deltaguard/shared';
import { useCallback, useEffect, useState } from 'react';
import { AppState } from 'react-native';

import { secureStorage } from './secure-storage';
import { supabase } from './supabase';

// Consent to the privacy notice (packages/shared/src/legal.ts). Saved on the
// server with who, when and which version (record_consent). Agreeing also works
// offline: it is kept on the phone and sent when the app is next opened online.

type Stored = { version: string; agreedAt: string; sent: boolean };
export type ConsentState = 'checking' | 'needed' | 'agreed';

export const consentKey = (userId: string) => `deltaguard.consent.${userId}`;
const CHECK_TIMEOUT_MS = 6_000;

async function read(userId: string): Promise<Stored | null> {
  try {
    const raw = await secureStorage.getItem(consentKey(userId));
    const v = raw ? (JSON.parse(raw) as Stored) : null;
    return v?.version === LEGAL_VERSION ? v : null;
  } catch {
    return null;
  }
}

const write = (userId: string, value: Stored) =>
  secureStorage.setItem(consentKey(userId), JSON.stringify(value)).catch(() => undefined);

async function send(userId: string, value: Stored): Promise<void> {
  const { error } = await supabase.rpc('record_consent', {
    p_version: value.version,
    p_agreed_at: value.agreedAt,
  });
  if (!error) await write(userId, { ...value, sent: true });
}

/** Agreed earlier, e.g. on another phone or before signing out. */
async function onServer(userId: string): Promise<Stored | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS);
  try {
    const { data } = await supabase
      .from('user_consents')
      .select('version, agreed_at')
      .eq('user_id', userId)
      .eq('version', LEGAL_VERSION)
      .abortSignal(controller.signal)
      .maybeSingle();
    return data ? { version: data.version, agreedAt: data.agreed_at, sent: true } : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function useConsent(userId: string): { state: ConsentState; agree: () => void } {
  const [state, setState] = useState<ConsentState>('checking');

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      let consent = await read(userId);
      if (!consent) {
        consent = await onServer(userId);
        if (consent) await write(userId, consent);
      }
      if (!cancelled) setState(consent ? 'agreed' : 'needed');
    })();
    return () => {
      cancelled = true;
    };
  }, [userId]);

  // Anything agreed offline is sent now, and whenever the app comes back.
  useEffect(() => {
    if (state !== 'agreed') return;
    const flush = async () => {
      const consent = await read(userId);
      if (consent && !consent.sent) await send(userId, consent).catch(() => undefined);
    };
    void flush();
    const app = AppState.addEventListener('change', (s) => {
      if (s === 'active') void flush();
    });
    return () => app.remove();
  }, [state, userId]);

  const agree = useCallback(() => {
    void write(userId, {
      version: LEGAL_VERSION,
      agreedAt: new Date().toISOString(),
      sent: false,
    }).then(() => setState('agreed'));
  }, [userId]);

  return { state, agree };
}
