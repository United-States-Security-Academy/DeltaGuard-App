import { ActionButton } from '@/components/action-form';
import { EmploymentBadge } from '@/components/status';
import { Card, ErrorText } from '@/components/ui';
import { requireAdmin } from '@/lib/auth';
import { loadFailed } from '@/lib/server-errors';
import { createAdminClient } from '@/lib/supabase/admin';
import { createClient } from '@/lib/supabase/server';

import { setClientUserAccess } from '../actions';
import { InviteClientUserForm } from '../invite-client-user-form';

/**
 * Admins only: the client's portal logins (phase 24b). Each sees this client's
 * sites only: who is on duty, today's shifts, approved incident reports and
 * activity logs. Password sign-in, no authenticator app.
 */
export async function PortalAccess({ clientId }: { clientId: string }) {
  await requireAdmin();
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('client_users')
    .select('user_id, created_at, profiles!client_users_user_id_fkey(full_name, employment_status)')
    .eq('client_id', clientId)
    .order('created_at');
  if (error) {
    return (
      <Card title="Client portal access">
        <ErrorText>{loadFailed('portal logins', error)}</ErrorText>
      </Card>
    );
  }

  // Emails live in Auth (service role: Auth admin API only, after requireAdmin).
  const admin = createAdminClient();
  const emails = new Map(
    await Promise.all(
      data.map(async (u) => {
        const { data: auth } = await admin.auth.admin.getUserById(u.user_id);
        return [u.user_id, auth.user?.email ?? null] as const;
      }),
    ),
  );

  return (
    <Card title="Client portal access">
      <div className="flex flex-col gap-5">
        <p className="text-sm text-muted">
          People from this client can sign in to the client portal, a separate website, to see their
          own sites only: who is on duty, today’s shifts, approved incident reports (last 30 days)
          and activity logs (last 7 days). Their invite email has the link. They never see other
          clients.
        </p>

        {data.length === 0 ? (
          <p className="text-sm text-muted">Nobody from this client has portal access yet.</p>
        ) : (
          <ul className="divide-y divide-line">
            {data.map((u) => {
              const status = u.profiles?.employment_status ?? 'suspended';
              const active = status === 'active';
              return (
                <li key={u.user_id} className="flex flex-wrap items-center gap-3 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">{u.profiles?.full_name ?? 'Unnamed'}</p>
                    <p className="text-sm text-muted">{emails.get(u.user_id) ?? '—'}</p>
                  </div>
                  <EmploymentBadge status={status} />
                  <ActionButton
                    action={setClientUserAccess}
                    fields={{
                      client_id: clientId,
                      user_id: u.user_id,
                      access: active ? 'suspended' : 'active',
                    }}
                    label={active ? 'Suspend access' : 'Restore access'}
                    variant={active ? 'danger' : 'secondary'}
                    confirm={
                      active
                        ? `Suspend portal access for ${u.profiles?.full_name ?? 'this person'}? They are signed out at once.`
                        : undefined
                    }
                  />
                </li>
              );
            })}
          </ul>
        )}

        <InviteClientUserForm clientId={clientId} />
      </div>
    </Card>
  );
}
