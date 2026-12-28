import 'server-only';

import { redirect } from 'next/navigation';
import { connection } from 'next/server';
import { cache } from 'react';

import { createClient } from './supabase/server';

// The one place the portal decides who you are, once per request. Client
// logins (role `client`) sign in with a password only. They can't read any
// table: everything comes from the portal_* database functions, which return
// only their own client's sites. Every page, action and route calls
// requireClient() / getClientSession() itself; src/proxy.ts only redirects.

export type ClientSession = {
  userId: string;
  email: string | null;
  clientId: string;
  clientName: string;
  fullName: string | null;
  /** Deltacon's company time zone (sites may have their own). */
  companyTimeZone: string;
};

/** A session ends this long after the password sign-in, however active. */
export const SESSION_MAX_HOURS = 12;

type Amr = { method?: unknown; timestamp?: unknown }[];

/** Unix seconds of the first sign-in factor in the JWT's amr claim. */
export function signedInAt(amr: unknown): number | null {
  if (!Array.isArray(amr)) return null;
  const times = (amr as Amr)
    .map((a) => (typeof a.timestamp === 'number' ? a.timestamp : null))
    .filter((t): t is number => t !== null);
  return times.length ? Math.min(...times) : null;
}

export type ClientCheck =
  | { ok: true; session: ClientSession }
  | { ok: false; reason: 'signed_out' | 'not_allowed' | 'expired' };

/** An active client login, linked to a client, signed in < SESSION_MAX_HOURS ago. */
export const checkClient = cache(async (): Promise<ClientCheck> => {
  // Always per request: getClaims() checks expiry against the current time.
  await connection();
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getClaims();
  const claims = data?.claims;
  if (error || !claims) return { ok: false, reason: 'signed_out' };

  if (claims.user_role !== 'client' || claims.employment_status !== 'active') {
    return { ok: false, reason: 'not_allowed' };
  }

  // A token that doesn't say when the person signed in is refused.
  const at = signedInAt(claims.amr);
  if (at === null || Date.now() / 1000 - at > SESSION_MAX_HOURS * 3600) {
    return { ok: false, reason: 'expired' };
  }

  // Live check: the database answers only for an active login that is still
  // linked to a client (a suspended login gets nothing, even with a fresh token).
  const { data: me, error: meError } = await supabase.rpc('portal_me').maybeSingle();
  if (meError || !me) return { ok: false, reason: 'not_allowed' };

  return {
    ok: true,
    session: {
      userId: claims.sub,
      email: me.email,
      clientId: me.client_id,
      clientName: me.client_name,
      fullName: me.full_name,
      companyTimeZone: me.company_time_zone,
    },
  };
});

/** The client session, or null. */
export async function getClientSession(): Promise<ClientSession | null> {
  const check = await checkClient();
  return check.ok ? check.session : null;
}

/** An active client login, or redirect to sign-in. */
export async function requireClient(): Promise<ClientSession> {
  const check = await checkClient();
  // /login?error=... makes the proxy clear the session cookies first.
  if (!check.ok) redirect(`/login?error=${check.reason === 'expired' ? 'expired' : 'not_allowed'}`);
  return check.session;
}
