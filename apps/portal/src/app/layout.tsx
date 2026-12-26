import { APP_NAME, COMPANY_NAME } from '@deltaguard/shared';
import type { Metadata } from 'next';
import { Geist } from 'next/font/google';
import { connection } from 'next/server';

import './globals.css';

const geistSans = Geist({ variable: '--font-geist-sans', subsets: ['latin'] });

export const metadata: Metadata = {
  title: `${COMPANY_NAME} Client Portal`,
  description: `What is happening at your sites, from ${COMPANY_NAME} (${APP_NAME})`,
  robots: { index: false, follow: false },
};

export default async function RootLayout({ children }: LayoutProps<'/'>) {
  // Every page is rendered per request, so Next.js can put this request's CSP
  // nonce (src/proxy.ts) on its scripts. A prerendered page would have none.
  await connection();
  return (
    <html lang="en" className={`${geistSans.variable} h-full antialiased`}>
      <body className="flex min-h-full flex-col">{children}</body>
    </html>
  );
}
