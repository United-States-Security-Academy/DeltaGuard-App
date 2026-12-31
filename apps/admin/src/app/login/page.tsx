import { Suspense } from 'react';

import { LoginForm } from './login-form';

const NOTICES: Record<string, string> = {
  not_allowed:
    'You were signed out: this account does not have access here. Officers use the DeltaGuard mobile app.',
  link_invalid:
    'That link is invalid, expired or already used. Use “Forgot your password?” for a new one, or ask an admin to resend your invite.',
  expired: 'Your session ended after 12 hours. Sign in again.',
  use_portal: 'You were signed out: client accounts sign in to the DeltaGuard client portal.',
};

export default function LoginPage({ searchParams }: PageProps<'/login'>) {
  return (
    <Suspense>
      <LoginWithNotice searchParams={searchParams} />
    </Suspense>
  );
}

async function LoginWithNotice({ searchParams }: Pick<PageProps<'/login'>, 'searchParams'>) {
  const { error } = await searchParams;
  const notice = typeof error === 'string' ? NOTICES[error] : undefined;
  return <LoginForm notice={notice} />;
}
