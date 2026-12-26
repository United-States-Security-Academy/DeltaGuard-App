// Security properties of the client portal that are checked by reading its
// own source and headers.
import { describe, expect, it } from 'vitest';

import { contentSecurityPolicy, staticSecurityHeaders } from '@/lib/security-headers';
import { hardenCookieOptions } from '@/lib/supabase/cookies';

const sources = import.meta.glob(['../**/*.{ts,tsx}', '!../__tests__/**'], {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;
const files = Object.entries(sources).map(([path, text]) => [path.replace('../', ''), text]);

describe('Content-Security-Policy (production)', () => {
  const csp = contentSecurityPolicy('abc', {
    NODE_ENV: 'production',
    NEXT_PUBLIC_SUPABASE_URL: 'https://x.supabase.co',
  } as NodeJS.ProcessEnv);
  const directive = (name: string) =>
    csp
      .split('; ')
      .find((d) => d.startsWith(`${name} `))
      ?.slice(name.length + 1);

  it('runs only our own scripts, with the nonce', () => {
    expect(directive('script-src')).toBe("'self' 'nonce-abc' 'strict-dynamic'");
  });

  it('lets the browser talk to this site only (Supabase is called from the server)', () => {
    expect(directive('connect-src')).toBe("'self'");
  });

  it('shows photos only from this site and our Supabase project', () => {
    expect(directive('img-src')).toBe("'self' data: https://x.supabase.co");
  });

  it('can’t be framed and loads no plugins', () => {
    expect(directive('frame-ancestors')).toBe("'none'");
    expect(directive('object-src')).toBe("'none'");
  });
});

describe('other headers', () => {
  const headers = new Map(staticSecurityHeaders({ NODE_ENV: 'production' } as NodeJS.ProcessEnv));

  it.each([
    ['X-Frame-Options', 'DENY'],
    ['X-Content-Type-Options', 'nosniff'],
    ['Referrer-Policy', 'no-referrer'],
    ['X-Robots-Tag', 'noindex, nofollow'],
  ])('%s: %s', (name, value) => {
    expect(headers.get(name)).toBe(value);
  });

  it('forces HTTPS in production', () => {
    expect(headers.get('Strict-Transport-Security')).toContain('max-age=');
  });
});

describe('session cookies', () => {
  it('are httpOnly, Secure, SameSite=Lax and last 12 hours at most', () => {
    const prev = process.env.NODE_ENV;
    (process.env as Record<string, string>).NODE_ENV = 'production';
    try {
      expect(hardenCookieOptions({ maxAge: 400 * 24 * 3600 })).toMatchObject({
        httpOnly: true,
        secure: true,
        sameSite: 'lax',
        maxAge: 12 * 3600,
      });
    } finally {
      (process.env as Record<string, string>).NODE_ENV = prev ?? 'test';
    }
  });
});

describe('the source', () => {
  it('finds the source files', () => {
    expect(files.length).toBeGreaterThan(15);
  });

  it.each(files)('%s holds no service role key and no admin code', (_path, text) => {
    expect(text).not.toMatch(/SERVICE_ROLE|service_role|sb_secret_|auth\.admin|createAdminClient/);
    expect(text).not.toMatch(/from ['"][^'"]*apps\/admin|@deltaguard\/admin/);
  });

  it.each(files.filter(([, text]) => /^'use client'/.test(text)))(
    '%s (browser code) never talks to Supabase',
    (_path, text) => {
      expect(text).not.toMatch(/supabase/i);
    },
  );

  /** Sign-in and invite code: each checks the person its own way (tested in access.test.ts). */
  const AUTH_FILES = [
    'lib/auth.ts',
    'lib/supabase/server.ts',
    'proxy.ts',
    'app/actions.ts',
    'app/login/actions.ts',
    'app/auth/set-password/actions.ts',
    'app/auth/confirm/route.ts',
    // "Forgot password?": no session, sends an email only (tested in access.test.ts).
    'lib/password-reset.ts',
  ];
  it.each(
    files.filter(
      ([path, text]) =>
        !AUTH_FILES.includes(path) && /createClient\(|\.rpc\(|activeSites\(/.test(text),
    ),
  )('%s checks the client login itself before loading data', (_path, text) => {
    expect(text).toMatch(/requireClient\(|getClientSession\(/);
  });
});
