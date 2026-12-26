// Security headers for every portal response (plain module: used by the proxy
// for pages and by next.config.ts for everything else).

function origin(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/**
 * The Content-Security-Policy for a page. Scripts: only this site's, with this
 * request's nonce ('strict-dynamic' lets those load their chunks); no
 * 'unsafe-inline', no 'unsafe-eval' outside `next dev`. The browser talks only
 * to this site: every Supabase call happens on the server. Images: this site
 * and our Supabase project (signed photo links). No plugins, no framing.
 */
export function contentSecurityPolicy(nonce: string, env: NodeJS.ProcessEnv = process.env): string {
  const dev = env.NODE_ENV === 'development';
  const supabase = origin(env.NEXT_PUBLIC_SUPABASE_URL);
  const list = (...items: (string | null | false)[]) => items.filter(Boolean).join(' ');

  const directives: Record<string, string> = {
    'default-src': "'self'",
    'script-src': list("'self'", `'nonce-${nonce}'`, "'strict-dynamic'", dev && "'unsafe-eval'"),
    // Style attributes from React; styles can't run code.
    'style-src': "'self' 'unsafe-inline'",
    'img-src': list("'self'", 'data:', supabase),
    'font-src': "'self'",
    'connect-src': "'self'",
    'worker-src': "'none'",
    'frame-src': "'none'",
    'media-src': "'none'",
    'manifest-src': "'self'",
    'object-src': "'none'",
    'base-uri': "'self'",
    'form-action': "'self'",
    'frame-ancestors': "'none'",
  };
  const policy = Object.entries(directives).map(([key, value]) => `${key} ${value}`);
  if (!dev) policy.push('upgrade-insecure-requests');
  return policy.join('; ');
}

/** Headers for every response (pages, route handlers, static files). */
export function staticSecurityHeaders(env: NodeJS.ProcessEnv = process.env): [string, string][] {
  const headers: [string, string][] = [
    ['X-Frame-Options', 'DENY'],
    ['X-Content-Type-Options', 'nosniff'],
    // Photo links are signed URLs: never send them on as a referrer.
    ['Referrer-Policy', 'no-referrer'],
    [
      'Permissions-Policy',
      'camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), bluetooth=(), ' +
        'magnetometer=(), gyroscope=(), accelerometer=(), browsing-topics=()',
    ],
    ['Cross-Origin-Opener-Policy', 'same-origin'],
    ['X-DNS-Prefetch-Control', 'off'],
    // Search engines must not list the portal.
    ['X-Robots-Tag', 'noindex, nofollow'],
  ];
  if (env.NODE_ENV === 'production') {
    headers.push(['Strict-Transport-Security', 'max-age=63072000; includeSubDomains']);
  }
  return headers;
}

/** A fresh, unguessable nonce for one response. */
export function createNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
}
