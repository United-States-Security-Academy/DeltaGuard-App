import { createServerClient } from '@supabase/ssr';
import { type NextRequest, NextResponse } from 'next/server';

import { contentSecurityPolicy, createNonce, staticSecurityHeaders } from './lib/security-headers';
import { hardenCookieOptions } from './lib/supabase/cookies';
import { supabaseEnv } from './lib/supabase/env';

// Runs before every page and route handler: refreshes the Supabase session
// cookie, sets the security headers (a fresh CSP nonce per response) and
// redirects based on the JWT. Redirects ONLY: pages, actions and routes check
// access themselves through src/lib/auth.ts.

/** Reachable without signing in. */
const PUBLIC_PATHS = [
  '/welcome',
  '/login',
  '/forgot-password',
  '/auth/accept',
  '/auth/confirm',
  '/privacy',
  '/terms',
];
/** Reachable by anyone signed in (choosing a password from an invite, legal pages). */
const ANY_USER_PATHS = [
  '/auth/accept',
  '/auth/confirm',
  '/auth/set-password',
  '/privacy',
  '/terms',
];
/** /login?error=... values that mean "sign this session out first". */
const SIGN_OUT_ERRORS = new Set(['not_allowed', 'expired']);

const matches = (pathname: string, paths: string[]) =>
  paths.some((p) => pathname === p || pathname.startsWith(`${p}/`));

export async function proxy(request: NextRequest) {
  const nonce = createNonce();
  const csp = contentSecurityPolicy(nonce);

  // Next.js reads the nonce from the request's CSP header and puts it on its own scripts.
  const next = () => {
    const headers = new Headers(request.headers);
    headers.set('x-nonce', nonce);
    headers.set('Content-Security-Policy', csp);
    return NextResponse.next({ request: { headers } });
  };
  const secure = <T extends NextResponse>(res: T): T => {
    res.headers.set('Content-Security-Policy', csp);
    for (const [key, value] of staticSecurityHeaders()) res.headers.set(key, value);
    return res;
  };

  let response = next();

  const supabase = createServerClient(supabaseEnv.url, supabaseEnv.anonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet, headers) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        response = next();
        cookiesToSet.forEach(({ name, value, options }) =>
          response.cookies.set(name, value, hardenCookieOptions(options)),
        );
        Object.entries(headers ?? {}).forEach(([key, value]) => response.headers.set(key, value));
      },
    },
  });

  // Verifies the JWT and refreshes it if needed. No code between createServerClient and this.
  const { data } = await supabase.auth.getClaims();
  const claims = data?.claims;
  const { pathname } = request.nextUrl;

  const redirectTo = (path: string, search = '') => {
    const url = request.nextUrl.clone();
    url.pathname = path;
    url.search = search;
    const redirect = NextResponse.redirect(url);
    response.cookies.getAll().forEach((cookie) => redirect.cookies.set(cookie));
    return secure(redirect);
  };

  if (!claims) {
    if (matches(pathname, PUBLIC_PATHS)) return secure(response);
    // The front door for a visitor; sign-in for a deep link (e.g. an old report link).
    return redirectTo(pathname === '/' ? '/welcome' : '/login');
  }

  // A page found the session no longer allowed (suspended, unlinked, or past
  // 12 hours). Pages can't write cookies, so the sign-out happens here.
  if (
    pathname === '/login' &&
    SIGN_OUT_ERRORS.has(request.nextUrl.searchParams.get('error') ?? '')
  ) {
    await supabase.auth.signOut({ scope: 'local' });
    return secure(response);
  }

  if (matches(pathname, ANY_USER_PATHS)) return secure(response);

  // Only active client logins stay signed in here. Staff and officers have
  // nothing on this site: they are signed out.
  if (claims.user_role !== 'client' || claims.employment_status !== 'active') {
    await supabase.auth.signOut({ scope: 'local' });
    return redirectTo('/login', '?error=not_allowed');
  }

  if (pathname === '/login' || pathname === '/forgot-password' || pathname === '/welcome') {
    return redirectTo('/');
  }
  return secure(response);
}

export const config = {
  matcher: [
    // Everything except static assets and image optimisation (next.config.ts
    // sets the non-CSP security headers on those).
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)',
  ],
};
