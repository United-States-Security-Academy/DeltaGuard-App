// Audit log actions (the database's audit_log_action_check) and which of them
// alert every admin (public.audit_log_alert, phase 22c). Plain module: used by
// the server page.

export const AUDIT_ACTION_LABELS = {
  login: 'Signed in',
  mfa_verified: 'Two-factor verified',
  user_invited: 'User invited',
  role_changed: 'Role changed',
  user_suspended: 'User suspended',
  user_terminated: 'User terminated',
  user_reactivated: 'User reactivated',
  device_registered: 'Phone registered',
  device_reset: 'Phone reset',
  device_deleted: 'Phone removed',
  timesheet_corrected: 'Timesheet corrected',
  pay_period_locked: 'Pay period locked',
  form_approved: 'Form approved',
  form_returned: 'Form returned',
  payroll_export: 'Payroll exported',
  bulk_download: 'Bulk download',
  report_export: 'Report exported',
  welfare_paused: 'Welfare checks paused',
  welfare_resumed: 'Welfare checks resumed',
  welfare_setting_changed: 'Welfare setting changed',
  upload_rejected: 'Upload rejected',
  client_access_granted: 'Client portal access given',
  password_reset_requested: 'Password reset requested',
  password_changed: 'Password changed',
  privacy_setting_changed: 'Privacy setting changed',
} as const;

export type AuditAction = keyof typeof AUDIT_ACTION_LABELS;

export const AUDIT_ACTIONS = Object.keys(AUDIT_ACTION_LABELS) as AuditAction[];

/** Keep in step with public.audit_log_alert(). */
export const ALERT_ACTIONS: readonly AuditAction[] = [
  'role_changed',
  'user_reactivated',
  'user_invited',
  'device_reset',
  'device_deleted',
  'payroll_export',
  'bulk_download',
  'report_export',
  'upload_rejected',
  'password_changed',
];

export function auditActionLabel(action: string): string {
  return (AUDIT_ACTION_LABELS as Record<string, string>)[action] ?? action.replaceAll('_', ' ');
}

/** The details object as short "key: value" text (values are shown as text, never HTML). */
export function summarizeDetails(details: unknown): string {
  if (!details || typeof details !== 'object' || Array.isArray(details)) return '';
  const parts = Object.entries(details as Record<string, unknown>)
    .filter(([, v]) => v !== null && v !== undefined && v !== '')
    .map(
      ([k, v]) =>
        `${k.replaceAll('_', ' ')}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`,
    );
  const text = parts.join(' · ');
  return text.length > 200 ? `${text.slice(0, 199)}…` : text;
}
