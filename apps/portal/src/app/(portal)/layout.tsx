import { COMPANY_NAME } from '@deltaguard/shared';
import Image from 'next/image';
import Link from 'next/link';
import { Suspense } from 'react';

import { SignOutIcon } from '@/components/icons';
import { LegalLinks } from '@/components/legal';
import { requireClient } from '@/lib/auth';

import { signOut } from '../actions';

export default function PortalLayout({ children }: LayoutProps<'/'>) {
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-5 p-3 sm:p-6">
      <header className="panel flex items-center gap-3 px-4 py-3 sm:px-5">
        <Link href="/" aria-label="Your sites">
          <Image src="/logo.png" alt="" width={32} height={40} className="h-10 w-auto" priority />
        </Link>
        <div className="min-w-0 flex-1 leading-tight">
          <p className="text-muted text-xs font-semibold tracking-wider uppercase">
            {COMPANY_NAME}
          </p>
          <Suspense fallback={<p className="h-6" />}>
            <ClientName />
          </Suspense>
        </div>
        <form action={signOut}>
          <button
            type="submit"
            className="bg-surface-2 text-muted hover:text-fg flex items-center gap-2 rounded-full px-3 py-2 text-sm"
          >
            <SignOutIcon className="size-4" />
            <span className="hidden sm:inline">Sign out</span>
          </button>
        </form>
      </header>
      <main className="flex flex-1 flex-col gap-5">{children}</main>
      <footer className="text-muted pb-2 text-center text-xs">
        {COMPANY_NAME}. Questions about your service? Contact your Deltacon account manager.
        <LegalLinks className="mt-2" />
      </footer>
    </div>
  );
}

async function ClientName() {
  const me = await requireClient();
  return (
    <p className="truncate text-lg font-semibold" title={me.clientName}>
      {me.clientName}
    </p>
  );
}
