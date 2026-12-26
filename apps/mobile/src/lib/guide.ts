import { useSyncExternalStore } from 'react';

// The app guide (components/app-guide.tsx): a short slide tour shown right
// after each password sign-in (not on biometric unlock), and from Profile at
// any time. Kept in memory only: signing in sets it, closing or skipping
// clears it.

let open = false;
const listeners = new Set<() => void>();

function set(next: boolean) {
  if (open === next) return;
  open = next;
  listeners.forEach((l) => l());
}

/** Show the guide (after a password sign-in, or "App guide" in Profile). */
export const openGuide = () => set(true);
/** Hide it (Skip, Get started, sign-out). */
export const closeGuide = () => set(false);

export function useGuideOpen(): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => open,
  );
}
