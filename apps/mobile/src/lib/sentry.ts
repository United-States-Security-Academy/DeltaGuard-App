import type { UserRole } from '@deltaguard/shared';
import * as Sentry from '@sentry/react-native';
import * as Updates from 'expo-updates';

// Crash and error reports (Sentry). DeltaGuard holds officers' locations,
// incident reports, messages and personal details, so reports carry none of
// it: no screenshots, view trees, session replay, request bodies or console
// text; the user is their id and role only; addresses lose their query
// strings; tap breadcrumbs keep component names but not on-screen text or
// accessibility labels (some contain names and form values).
//
// The DSN comes from the EAS environment variable EXPO_PUBLIC_SENTRY_DSN (safe
// in the app: it can only send reports). Source maps are uploaded during EAS
// builds with SENTRY_AUTH_TOKEN (an EAS secret, never in the app).
// Development builds send nothing unless EXPO_PUBLIC_SENTRY_IN_DEV=1.

const dsn = process.env.EXPO_PUBLIC_SENTRY_DSN;
const enabled = Boolean(dsn) && (!__DEV__ || process.env.EXPO_PUBLIC_SENTRY_IN_DEV === '1');

export const sentryEnabled = enabled;

/** Call once, as early as possible (root layout module scope). */
export function initSentry(): void {
  if (!enabled) return;
  Sentry.init({
    dsn,
    // EAS Update channel: development / preview / production.
    environment: Updates.channel || (__DEV__ ? 'development' : 'production'),
    sendDefaultPii: false,
    attachScreenshot: false,
    attachViewHierarchy: false,
    reportAccessibilityIdentifier: false,
    enableCaptureFailedRequests: false,
    enableLogs: false,
    // Errors and crashes only for now (performance tracing uses up the quota).
    tracesSampleRate: 0,
    maxBreadcrumbs: 50,
    beforeBreadcrumb: scrubBreadcrumb,
    beforeSend: (event) => {
      // Only the id survives, even if something set more.
      if (event.user) event.user = event.user.id ? { id: event.user.id } : undefined;
      return event;
    },
  });
  if (Updates.updateId) Sentry.setTag('update_id', Updates.updateId);
}

/** Who is signed in, as an id and role only (never name, email or phone). */
export function setSentryUser(user: { id: string; role: UserRole } | null): void {
  if (!enabled) return;
  Sentry.setUser(user ? { id: user.id } : null);
  Sentry.setTag('role', user?.role ?? null);
}

/** Sends a test error so you can see reports arrive (Profile: hold "This phone"). */
export function sendSentryTestError(): boolean {
  if (!enabled) return false;
  Sentry.captureException(new Error('DeltaGuard Sentry test error'));
  return true;
}

/** Root component wrapper: catches render errors; tap breadcrumbs without on-screen text. */
export function wrapWithSentry<P extends Record<string, unknown>>(
  Root: React.ComponentType<P>,
): React.ComponentType<P> {
  if (!enabled) return Root;
  return Sentry.wrap(Root, { touchEventBoundaryProps: { extractTextFromChildren: false } });
}

function stripQuery(url: unknown): unknown {
  if (typeof url !== 'string') return url;
  const cut = url.search(/[?#]/);
  return cut === -1 ? url : url.slice(0, cut);
}

function scrubBreadcrumb(crumb: Sentry.Breadcrumb): Sentry.Breadcrumb | null {
  switch (crumb.category) {
    // console.* text can be anything (production builds strip most of it anyway).
    case 'console':
      return null;
    case 'fetch':
    case 'xhr':
      if (crumb.data) crumb.data = { ...crumb.data, url: stripQuery(crumb.data.url) };
      return crumb;
    case 'touch': {
      // The label is an accessibility label or text: drop it, keep component names.
      const path: unknown = crumb.data?.path;
      crumb.message = undefined;
      crumb.data = Array.isArray(path)
        ? {
            path: path.map((p: { name?: string; element?: string; file?: string }) => ({
              name: p.name,
              element: p.element,
              file: p.file,
            })),
          }
        : undefined;
      return crumb;
    }
    case 'navigation':
      if (crumb.data) {
        crumb.data = { from: stripQuery(crumb.data.from), to: stripQuery(crumb.data.to) };
      }
      return crumb;
    default:
      return crumb;
  }
}
