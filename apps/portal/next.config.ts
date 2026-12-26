import type { NextConfig } from 'next';

import { staticSecurityHeaders } from './src/lib/security-headers';

// The Deltacon client portal: a small, read-only site for clients. Its own
// deployment and address, separate from the admin console (apps/admin).

const nextConfig: NextConfig = {
  // No Partial Prerendering: the CSP uses a per-request nonce (src/proxy.ts).
  cacheComponents: false,
  poweredByHeader: false,
  productionBrowserSourceMaps: false,
  async headers() {
    // Static files and anything the proxy doesn't run on; the proxy adds the CSP.
    return [
      {
        source: '/:path*',
        headers: staticSecurityHeaders().map(([key, value]) => ({ key, value })),
      },
    ];
  },
  // @deltaguard/shared ships TypeScript source, so Next needs to compile it.
  transpilePackages: ['@deltaguard/shared'],
  turbopack: {
    rules: {
      '*.css': {
        loaders: ['@tailwindcss/turbopack'],
        as: '*.css',
      },
    },
  },
};

export default nextConfig;
