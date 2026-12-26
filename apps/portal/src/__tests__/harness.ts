// Test harness: a fake Supabase that records every data access, and the
// signed-in person to pretend to be. Imported by tests AFTER their vi.mock()s.

export type FakeClaims = {
  sub: string;
  email?: string;
  user_role?: string;
  employment_status?: string;
  aal?: string;
  amr?: { method: string; timestamp: number }[];
};

export const state: {
  claims: FakeClaims | null;
  /** The live profile behind portal_me (role, status, still linked to a client). */
  profile: { role: string; employment_status: string; linked: boolean } | null;
  /** Every data access (RPC, table, storage): must stay empty when access is refused. */
  calls: string[];
  /** auth.signOut calls that end THIS session, since the last signInAs(). */
  signOuts: number;
  /** auth.signOut({ scope: 'others' }) calls (other sessions ended). */
  otherSignOuts: number;
  /** When true, signInWithPassword / updateUser succeed. */
  passwordOk: boolean;
} = { claims: null, profile: null, calls: [], signOuts: 0, otherSignOuts: 0, passwordOk: false };

const now = () => Math.floor(Date.now() / 1000);

/** Sets who is "signed in". */
export function signInAs(
  who: 'nobody' | 'client' | 'officer' | 'supervisor' | 'admin',
  opts: { liveStatus?: string; unlinked?: boolean; signedInHoursAgo?: number } = {},
) {
  state.calls = [];
  state.signOuts = 0;
  state.otherSignOuts = 0;
  state.passwordOk = false;
  if (who === 'nobody') {
    state.claims = null;
    state.profile = null;
    return;
  }
  const signedIn = now() - (opts.signedInHoursAgo ?? 1) * 3600;
  const staff = who === 'admin' || who === 'supervisor';
  state.claims = {
    sub: '00000000-0000-4000-8000-000000000001',
    email: `${who}@test.local`,
    user_role: who,
    employment_status: 'active',
    aal: staff ? 'aal2' : 'aal1',
    amr: [
      { method: 'password', timestamp: signedIn },
      ...(staff ? [{ method: 'totp', timestamp: now() - 60 }] : []),
    ],
  };
  state.profile = {
    role: who,
    employment_status: opts.liveStatus ?? 'active',
    linked: who === 'client' && !opts.unlinked,
  };
}

const BLOCKED = { data: null, error: { code: 'TEST', message: 'blocked in test' }, count: 0 };

/** Anything not modelled: calling it is recorded as data access. */
function recorder(label: string): unknown {
  return new Proxy(() => undefined, {
    get(_t, prop) {
      if (prop === 'then') return undefined;
      return recorder(`${label}.${String(prop)}`);
    },
    apply() {
      state.calls.push(label);
      return Promise.resolve(BLOCKED);
    },
  });
}

export function fakeServerClient() {
  return {
    auth: {
      getClaims: async () => ({
        data: state.claims ? { claims: state.claims } : null,
        error: state.claims ? null : { message: 'no session' },
      }),
      signOut: async (opts?: { scope?: string }) => {
        if (opts?.scope === 'others') state.otherSignOuts += 1;
        else state.signOuts += 1;
        return { error: null };
      },
      signInWithPassword: state.passwordOk
        ? async () => ({ data: {}, error: null })
        : recorder('auth.signInWithPassword'),
      updateUser: state.passwordOk
        ? async () => ({ data: {}, error: null })
        : recorder('auth.updateUser'),
      verifyOtp: recorder('auth.verifyOtp'),
      admin: recorder('auth.admin'),
      mfa: recorder('auth.mfa'),
    },
    from: (table: string) => recorder(`from:${table}`),
    rpc: (name: string) => {
      const run = () => {
        // The live access check (like the database): answers only for an
        // active client login still linked to a client; never recorded.
        if (name === 'portal_me') {
          const p = state.profile;
          const ok =
            state.claims?.user_role === 'client' &&
            p?.role === 'client' &&
            p.employment_status === 'active' &&
            p.linked;
          return Promise.resolve({
            data: ok
              ? {
                  client_id: '00000000-0000-4000-8000-0000000000c1',
                  client_name: 'Test Client',
                  full_name: 'Client Person',
                  email: 'client@test.local',
                  company_time_zone: 'America/Chicago',
                }
              : null,
            error: null,
          });
        }
        state.calls.push(`rpc:${name}`);
        return Promise.resolve(BLOCKED);
      };
      return {
        then: (resolve: (v: unknown) => void, reject: (e: unknown) => void) =>
          run().then(resolve, reject),
        maybeSingle: () => run(),
        single: () => run(),
      };
    },
    storage: recorder('storage'),
  };
}

/** The redirect target if `error` is Next's redirect, else null. */
export function redirectTarget(error: unknown): string | null {
  const digest = (error as { digest?: unknown })?.digest;
  if (typeof digest !== 'string' || !digest.startsWith('NEXT_REDIRECT')) return null;
  return digest.split(';')[2] ?? null;
}

/** Runs something and reports how it ended. */
export async function outcome(
  run: () => unknown,
): Promise<{ redirect: string | null; result: unknown; threw: unknown }> {
  try {
    const result = await run();
    return { redirect: null, result, threw: null };
  } catch (error) {
    return { redirect: redirectTarget(error), result: null, threw: error };
  }
}
