'use client';

import Link from 'next/link';
import { useActionState } from 'react';

import { AuthCard, Button, Field, FormMessage } from '@/components/ui';

import { requestReset } from './actions';

export default function ForgotPasswordPage() {
  const [state, action, pending] = useActionState(requestReset, null);

  if (state?.ok) {
    return (
      <AuthCard title="Check your email">
        <div className="flex flex-col gap-4 text-sm">
          <FormMessage state={state} />
          <p className="text-muted">
            The link works once and expires soon. You’ll still need your authenticator code to get
            in. Didn’t get it? Wait a minute, then ask again.
          </p>
          <Link href="/login" className="text-center font-medium underline underline-offset-4">
            Back to sign in
          </Link>
        </div>
      </AuthCard>
    );
  }

  return (
    <AuthCard title="Forgot your password?">
      <form action={action} className="flex flex-col gap-4">
        <p className="text-sm text-muted">
          Enter the email you sign in with. We’ll send you a link to choose a new password.
        </p>
        <Field
          label="Email"
          name="email"
          type="email"
          autoComplete="username"
          required
          error={state?.fieldErrors?.email}
        />
        <FormMessage state={state?.fieldErrors ? null : state} />
        <Button type="submit" disabled={pending}>
          {pending ? 'Sending…' : 'Send reset link'}
        </Button>
      </form>
      <p className="mt-5 text-center text-xs">
        <Link href="/login" className="text-muted underline underline-offset-4">
          Back to sign in
        </Link>
      </p>
    </AuthCard>
  );
}
