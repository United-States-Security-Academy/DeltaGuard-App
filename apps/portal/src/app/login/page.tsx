import { Suspense } from 'react';

import { LoginForm } from './login-form';

const NOTICES: Record<string, string> = {
  not_allowed: 'You were signed out: this account does not have access to the client portal.',
  link_invalid:
    'That link is invalid, expired or already used. Use “Forgot your password?” for a new one, or ask Deltacon Security to resend your invite.',
  expired: 'For your security you were signed out after 12 hours. Sign in again.',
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
