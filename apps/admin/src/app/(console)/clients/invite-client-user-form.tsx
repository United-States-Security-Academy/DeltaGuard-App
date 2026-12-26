'use client';

import { useActionState, useEffect, useRef } from 'react';

import { Button, Field, FormMessage } from '@/components/ui';

import { inviteClientUser } from './actions';

export function InviteClientUserForm({ clientId }: { clientId: string }) {
  const [state, action, pending] = useActionState(inviteClientUser, null);
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (state?.ok) formRef.current?.reset();
  }, [state]);

  return (
    <div className="flex flex-col gap-3">
      <form ref={formRef} action={action} className="grid gap-4 sm:grid-cols-3 sm:items-end">
        <input type="hidden" name="client_id" value={clientId} />
        <Field label="Full name" name="full_name" required error={state?.fieldErrors?.full_name} />
        <Field label="Email" name="email" type="email" required error={state?.fieldErrors?.email} />
        <Button type="submit" disabled={pending}>
          {pending ? 'Sending…' : 'Invite to the portal'}
        </Button>
      </form>
      <FormMessage state={state?.fieldErrors ? null : state} />
    </div>
  );
}
