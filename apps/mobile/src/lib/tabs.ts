import type { UserRole } from '@deltaguard/shared';

export type TabName = 'index' | 'shifts' | 'sites' | 'reports' | 'messages' | 'profile';

/**
 * Which parts of the app each role sees. The tab bar shows Home, Shifts,
 * Messages and Profile (components/tab-bar.tsx); Sites and Reports open from
 * Home. Admins run scheduling and reporting from the web console, so on the
 * phone they only get Home, Messages and Profile. This only hides buttons:
 * what data each role can read is enforced by RLS.
 */
export const TAB_ACCESS: Record<TabName, readonly UserRole[]> = {
  index: ['officer', 'supervisor', 'admin'],
  shifts: ['officer', 'supervisor'],
  sites: ['officer', 'supervisor'],
  reports: ['officer', 'supervisor'],
  messages: ['officer', 'supervisor', 'admin'],
  profile: ['officer', 'supervisor', 'admin'],
};

export const canSeeTab = (tab: TabName, role: UserRole) => TAB_ACCESS[tab].includes(role);

/**
 * An open conversation: /messages/<id> (not the list or "new message").
 * The tab bar and the SOS button are hidden there so the composer sits
 * straight on the keyboard.
 */
export function isChatThread(pathname: string): boolean {
  const match = /^\/messages\/([^/]+)$/.exec(pathname);
  return match !== null && match[1] !== 'new';
}
