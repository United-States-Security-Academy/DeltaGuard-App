'use client';

import Link from 'next/link';
import { useActionState } from 'react';

import { LegalLinks } from '@/components/legal';
import { PasswordField } from '@/components/password-field';
import { AuthCard, Button, Field, FormMessage } from '@/components/ui';

import { signIn } from './actions';

export function LoginForm({ notice }: { notice?: string }) {
  const [state, action, pending] = useActionState(
    signIn,
    notice ? { ok: false, message: notice } : null,
  );

  return (
    <AuthCard title="Sign in">
      <form action={action} className="flex flex-col gap-4">
        <Field
          label="Email"
          name="email"
          type="email"
          autoComplete="username"
          required
          error={state?.fieldErrors?.email}
        />
        <PasswordField
          label="Password"
          name="password"
          autoComplete="current-password"
          required
          error={state?.fieldErrors?.password}
        />
        <FormMessage state={state?.fieldErrors ? null : state} />
        <Button type="submit" disabled={pending}>
          {pending ? 'Signing in…' : 'Sign in'}
        </Button>
        <Link
          href="/forgot-password"
          className="text-center text-sm font-medium underline underline-offset-4"
        >
          Forgot your password?
        </Link>
      </form>
      <p className="text-muted mt-5 text-center text-xs">Need access? Contact Deltacon Security.</p>
      <LegalLinks className="mt-3 text-center" />
    </AuthCard>
  );
}
