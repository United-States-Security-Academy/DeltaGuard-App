// Who gets into the client portal. Only an active client login, still linked
// to a client, signed in less than 12 hours ago. Everyone else is refused
// BEFORE any data access: the fake Supabase records every RPC, table and
// storage call, and that list must stay empty.
import type * as SupabaseJs from '@supabase/supabase-js';
import type * as NextServer from 'next/server';
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { fakeServerClient, outcome, signInAs, state } from './harness';

vi.mock('next/headers', () => ({
  cookies: async () => ({ getAll: () => [], set: () => undefined }),
  headers: async () => new Headers(),
}));
vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof NextServer>()),
  connection: async () => undefined,
}));
vi.mock('@supabase/ssr', () => ({ createServerClient: () => fakeServerClient() }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => fakeServerClient() }));
// "Forgot password?" uses its own cookie-less client: record what it is asked.
const resetRequests: { email: string; client: unknown }[] = [];
const resetAnswer: { value: { error: unknown } | Error } = { value: { error: null } };
vi.mock('@supabase/supabase-js', async (importOriginal) => ({
  ...(await importOriginal<typeof SupabaseJs>()),
  createClient: (_url: string, key: string, options: unknown) => ({
    auth: {
      resetPasswordForEmail: async (email: string) => {
        resetRequests.push({ email, client: { key, options } });
        if (resetAnswer.value instanceof Error) throw resetAnswer.value;
        return { data: {}, ...resetAnswer.value };
      },
    },
  }),
}));

const { checkClient, requireClient } = await import('@/lib/auth');
const { activeSites } = await import('@/lib/data');
const { signIn } = await import('@/app/login/actions');
const { setPassword } = await import('@/app/auth/set-password/actions');
const { signOut } = await import('@/app/actions');
const { requestReset } = await import('@/app/forgot-password/actions');
const { RESET_REQUESTED_MESSAGE } = await import('@deltaguard/shared');
const { AuthApiError, AuthRetryableFetchError } = await import('@supabase/supabase-js');
const { proxy } = await import('@/proxy');

beforeEach(() => signInAs('nobody'));

const refused: [string, () => void, string][] = [
  [
    'a token without a sign-in time',
    () => {
      signInAs('client');
      state.claims!.amr = undefined;
    },
    '/login?error=expired',
  ],
  ['signed out', () => signInAs('nobody'), '/login?error=not_allowed'],
  ['an officer', () => signInAs('officer'), '/login?error=not_allowed'],
  ['a supervisor (even with MFA)', () => signInAs('supervisor'), '/login?error=not_allowed'],
  ['an admin (even with MFA)', () => signInAs('admin'), '/login?error=not_allowed'],
  [
    'a client login suspended since the token was issued',
    () => signInAs('client', { liveStatus: 'suspended' }),
    '/login?error=not_allowed',
  ],
  [
    'a client login no longer linked to a client',
    () => signInAs('client', { unlinked: true }),
    '/login?error=not_allowed',
  ],
  [
    'a client session older than 12 hours',
    () => signInAs('client', { signedInHoursAgo: 13 }),
    '/login?error=expired',
  ],
];

describe('the access check', () => {
  it.each(refused)('%s is refused before any data access', async (_who, setup, target) => {
    setup();
    expect((await checkClient()).ok).toBe(false);
    const r = await outcome(() => requireClient());
    expect(r.redirect).toBe(target);
    expect(state.calls).toEqual([]);
  });

  it.each(refused)('%s gets no sites', async (_who, setup) => {
    setup();
    const r = await outcome(() => activeSites());
    expect(r.redirect).toMatch(/^\/login\?error=/);
    expect(state.calls).toEqual([]);
  });

  it('an active client login gets in, as its own client', async () => {
    signInAs('client');
    const check = await checkClient();
    expect(check).toMatchObject({ ok: true, session: { clientName: 'Test Client' } });
  });

  it('an active client login reaches the database (sites)', async () => {
    signInAs('client');
    await outcome(() => activeSites());
    expect(state.calls).toEqual(['rpc:portal_sites']);
  });
});

const form = (fields: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
};
const credentials = { email: 'someone@test.local', password: 'a-long-password-1' };
const newPassword = { password: 'a-long-password-1', confirm: 'a-long-password-1' };

describe('signing in', () => {
  it.each(['officer', 'supervisor', 'admin'] as const)(
    'a(n) %s is refused and keeps no session',
    async (who) => {
      signInAs(who);
      state.passwordOk = true;
      const r = await outcome(() => signIn(null, form(credentials)));
      expect(r.redirect).toBeNull();
      expect(r.result).toMatchObject({ ok: false });
      expect(state.signOuts).toBe(1);
      expect(state.calls).toEqual([]);
    },
  );

  it('a suspended client login is refused and keeps no session', async () => {
    signInAs('client');
    state.claims!.employment_status = 'suspended';
    state.passwordOk = true;
    const r = await outcome(() => signIn(null, form(credentials)));
    expect(r.result).toMatchObject({ ok: false });
    expect(state.signOuts).toBe(1);
  });

  it('an active client login goes to its sites', async () => {
    signInAs('client');
    state.passwordOk = true;
    const r = await outcome(() => signIn(null, form(credentials)));
    expect(r.redirect).toBe('/');
  });

  it('a wrong password says only that', async () => {
    signInAs('client');
    const r = await outcome(() => signIn(null, form(credentials)));
    expect(r.result).toEqual({ ok: false, message: 'Incorrect email or password.' });
  });
});

describe('choosing a password from an invite', () => {
  it('needs a signed-in invitee', async () => {
    signInAs('nobody');
    const r = await outcome(() => setPassword(null, form(newPassword)));
    expect(r.redirect).toBe('/login?error=link_invalid');
    expect(state.calls).toEqual([]);
  });

  it.each(['officer', 'admin'] as const)('a(n) %s is signed out afterwards', async (who) => {
    signInAs(who);
    state.passwordOk = true;
    const r = await outcome(() => setPassword(null, form(newPassword)));
    expect(r.redirect).toBeNull();
    expect(state.signOuts).toBe(1);
  });

  it('a client goes to its sites', async () => {
    signInAs('client');
    state.passwordOk = true;
    const r = await outcome(() => setPassword(null, form(newPassword)));
    expect(r.redirect).toBe('/');
  });

  it("a new password ends the login's other sessions, not this one", async () => {
    signInAs('client');
    state.passwordOk = true;
    await outcome(() => setPassword(null, form(newPassword)));
    expect(state.otherSignOuts).toBe(1);
    expect(state.signOuts).toBe(0);
  });
});

describe('forgot password', () => {
  const ask = (email: string) => {
    const fd = new FormData();
    fd.set('email', email);
    return requestReset(null, fd);
  };
  beforeEach(() => {
    resetRequests.length = 0;
    resetAnswer.value = { error: null };
  });

  it('asks Supabase Auth for the email with the anon key, no session, plain flow', async () => {
    const r = await ask('  Client@Example.COM ');
    expect(r).toEqual({ ok: true, message: RESET_REQUESTED_MESSAGE });
    expect(resetRequests).toEqual([
      {
        email: 'client@example.com',
        client: {
          key: 'test-anon-key',
          options: {
            auth: { persistSession: false, autoRefreshToken: false, flowType: 'implicit' },
          },
        },
      },
    ]);
    expect(state.calls).toEqual([]);
  });

  it('refuses a malformed email without asking', async () => {
    const r = await ask('not-an-email');
    expect(r?.ok).toBe(false);
    expect(r?.fieldErrors?.email).toBeTruthy();
    expect(resetRequests).toEqual([]);
  });

  it.each([
    ['too many requests', new AuthApiError('Too many requests', 429, 'over_email_send_rate_limit')],
    [
      'any other server answer',
      new AuthApiError('Error sending recovery email', 500, 'unexpected_failure'),
    ],
  ])('%s looks the same as success (no account guessing)', async (_label, error) => {
    resetAnswer.value = { error };
    expect(await ask('client@example.com')).toEqual({ ok: true, message: RESET_REQUESTED_MESSAGE });
  });

  it('says so when the server could not be reached', async () => {
    resetAnswer.value = { error: new AuthRetryableFetchError('fetch failed', 0) };
    expect((await ask('client@example.com'))?.ok).toBe(false);
    resetAnswer.value = new Error('network down');
    expect((await ask('client@example.com'))?.ok).toBe(false);
  });
});

it('signing out ends the session', async () => {
  signInAs('client');
  const r = await outcome(() => signOut());
  expect(r.redirect).toBe('/login');
  expect(state.signOuts).toBe(1);
});

// ---------------------------------------------------------------------------
// The proxy (redirects only; the checks above are what protect the data)
// ---------------------------------------------------------------------------

const visit = (path: string) => proxy(new NextRequest(`http://localhost${path}`));
const location = (res: Response) => {
  const loc = res.headers.get('location');
  return loc ? new URL(loc).pathname + new URL(loc).search : null;
};

describe('proxy', () => {
  it('signed out: pages go to sign-in', async () => {
    expect(location(await visit('/'))).toBe('/welcome');
    expect(location(await visit('/incidents/x'))).toBe('/login');
  });

  it.each([
    '/welcome',
    '/login',
    '/forgot-password',
    '/auth/accept',
    '/auth/confirm',
    '/privacy',
    '/terms',
  ])('signed out: %s is open', async (path) => {
    const res = await visit(path);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
  });

  it.each(['officer', 'supervisor', 'admin'] as const)(
    'a signed-in %s is signed out',
    async (who) => {
      signInAs(who);
      expect(location(await visit('/'))).toBe('/login?error=not_allowed');
      expect(state.signOuts).toBe(1);
    },
  );

  it('a suspended client login is signed out', async () => {
    signInAs('client');
    state.claims!.employment_status = 'suspended';
    expect(location(await visit('/'))).toBe('/login?error=not_allowed');
    expect(state.signOuts).toBe(1);
  });

  it('a client sees the portal, and the sign-in page sends it there', async () => {
    signInAs('client');
    expect((await visit('/')).status).toBe(200);
    expect(location(await visit('/login'))).toBe('/');
    expect(location(await visit('/welcome'))).toBe('/');
    expect(state.signOuts).toBe(0);
  });

  it('a page that found the session expired gets it signed out', async () => {
    signInAs('client');
    const res = await visit('/login?error=expired');
    expect(res.status).toBe(200);
    expect(state.signOuts).toBe(1);
  });
});
