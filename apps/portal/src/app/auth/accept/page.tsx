import { authLinkParamsSchema } from '@deltaguard/shared';
import { Suspense } from 'react';

import { AuthCard } from '@/components/ui';

// The invite and password-reset emails link here instead of straight to /auth/confirm: email
// security scanners "click" links, and showing a page first (verifying only
// on the person's click) stops a scanner from using up the one-time token.

export default function AcceptInvitePage({ searchParams }: PageProps<'/auth/accept'>) {
  return (
    <Suspense>
      <AcceptInvite searchParams={searchParams} />
    </Suspense>
  );
}

async function AcceptInvite({ searchParams }: Pick<PageProps<'/auth/accept'>, 'searchParams'>) {
  const parsed = authLinkParamsSchema.safeParse(await searchParams);
  if (!parsed.success) {
    return (
      <AuthCard title="Invalid link">
        <p className="text-sm">
          This link is incomplete. Open the invite email again, or ask Deltacon Security to send a
          new one.
        </p>
      </AuthCard>
    );
  }

  const query = new URLSearchParams(parsed.data).toString();
  const reset = parsed.data.type === 'recovery';
  return (
    <AuthCard title={reset ? 'Reset your password' : 'Welcome'}>
      <div className="flex flex-col gap-4 text-sm">
        <p>
          {reset
            ? 'Continue to choose a new password for your client portal login.'
            : 'Deltacon Security has given you access to the DeltaGuard client portal. Continue to choose your password.'}
        </p>
        <a
          href={`/auth/confirm?${query}`}
          className="bg-ink dark:bg-gold dark:text-ink rounded-full px-4 py-2.5 text-center font-medium text-white"
        >
          Continue
        </a>
      </div>
    </AuthCard>
  );
}
