import { LEGAL_DOCUMENTS, type LegalDocument } from '@deltaguard/shared';
import Link from 'next/link';

import { Markdown } from './markdown';

// The privacy policy and terms (packages/shared/src/legal.ts): public pages,
// readable without signing in. The app stores link to /privacy.

export function LegalLinks({ className = '' }: { className?: string }) {
  return (
    <p className={`text-xs text-muted ${className}`}>
      <Link href="/privacy" className="underline underline-offset-4">
        Privacy policy
      </Link>
      {' · '}
      <Link href="/terms" className="underline underline-offset-4">
        Terms of use
      </Link>
    </p>
  );
}

export function LegalPage({ document }: { document: LegalDocument }) {
  const { title, body } = LEGAL_DOCUMENTS[document];
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-5 p-4 sm:p-8">
      <article className="flex flex-col gap-5 panel p-6 sm:p-8">
        <h1 className="text-2xl font-bold">{title}</h1>
        <Markdown source={body} />
      </article>
      <LegalLinks className="text-center" />
    </main>
  );
}
