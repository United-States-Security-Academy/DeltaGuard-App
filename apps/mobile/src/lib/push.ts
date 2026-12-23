import Constants from 'expo-constants';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import { AndroidImportance, AndroidNotificationVisibility } from 'expo-notifications';
import { AppState, Platform } from 'react-native';

import { MESSAGE_NOTIFICATION_TYPE } from '@deltaguard/shared';

import { getOrCreateDeviceId } from './device';
import { getOpenConversation } from './messaging';
import { brand } from './theme';
import { WELFARE_PROMPT_TYPES } from './welfare-alerts';
import { supabase } from './supabase';

// Expo push notifications.
//
// After sign-in (session.tsx) the phone asks for permission, gets its Expo
// push token and saves it on the user's active row in user_devices; the
// server (send-notification Edge Function) sends to that token. On sign-out
// the token is removed first. When an admin resets the device, the database
// clears the token itself (the phone may not be online to do it).
//
// Push needs a development or store build: Expo Go can't receive them.

// Show alerts that arrive while the app is open, like ones that arrive in the
// background, except a chat message for the conversation already on screen
// (it appears in the chat itself) and welfare prompts (the app shows its own).
Notifications.setNotificationHandler({
  handleNotification: async (notification) => {
    const data = (notification.request.content.data ?? {}) as Record<string, unknown>;
    const onScreen =
      (data.type === MESSAGE_NOTIFICATION_TYPE &&
        typeof data.conversation_id === 'string' &&
        data.conversation_id === getOpenConversation()) ||
      // Welfare prompts: the open app shows its own full-screen prompt and alarm.
      (typeof data.type === 'string' &&
        WELFARE_PROMPT_TYPES.has(data.type) &&
        AppState.currentState === 'active');
    return {
      shouldShowBanner: !onScreen,
      shouldShowList: !onScreen,
      shouldPlaySound: !onScreen,
      shouldSetBadge: true,
    };
  },
});

/** The EAS project id (written to app.json by `eas init`). */
function projectId(): string | null {
  const fromConfig = (Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined)
    ?.eas?.projectId;
  return fromConfig ?? Constants.easConfig?.projectId ?? null;
}

async function ensureAndroidChannel() {
  if (Platform.OS !== 'android') return;
  // Must exist before asking for the token on Android 13+; the server sends
  // with channelId 'default'.
  await Notifications.setNotificationChannelAsync('default', {
    name: 'Alerts',
    importance: AndroidImportance.HIGH,
    vibrationPattern: [0, 250, 250, 250],
    lightColor: brand.gold,
  });
  // SOS alerts: highest importance (heads-up, sound) on their own channel, so
  // they can't be confused with routine alerts. The server sends type 'sos'
  // with channelId 'sos'.
  await Notifications.setNotificationChannelAsync('sos', {
    name: 'SOS alerts',
    importance: AndroidImportance.MAX,
    vibrationPattern: [0, 500, 200, 500, 200, 500],
    lightColor: '#DC2626',
    bypassDnd: true,
    lockscreenVisibility: AndroidNotificationVisibility.PUBLIC,
  });
}

export type PushRegistration =
  | { ok: true; token: string }
  | { ok: false; reason: 'not_device' | 'denied' | 'no_project' | 'error'; message?: string };

/**
 * What was last saved, so the same token isn't written again: "<user>:<token>".
 * Only valid for the device row it was written to: a revoked row and the new
 * one this phone registers later start with no token, so forgetSavedPushToken()
 * runs on every sign-out (forced ones too) and when a new row is registered.
 */
let savedToken: string | null = null;
/** Bumped by forgetSavedPushToken(), so a save already in flight can't refill the cache. */
let savedTokenGeneration = 0;

/** The device row may have changed: the next registration writes the token again. */
export function forgetSavedPushToken(): void {
  savedToken = null;
  savedTokenGeneration += 1;
}

async function saveToken(userId: string, token: string | null): Promise<void> {
  const key = `${userId}:${token ?? ''}`;
  if (key === savedToken) return;
  const generation = savedTokenGeneration;
  const deviceId = await getOrCreateDeviceId();
  // RLS: only the user's own, non-revoked device row.
  const { error } = await supabase
    .from('user_devices')
    .update({ push_token: token })
    .eq('user_id', userId)
    .eq('device_id', deviceId)
    .is('revoked_at', null);
  if (error) {
    savedToken = null;
    throw new Error(error.message);
  }
  if (generation === savedTokenGeneration) savedToken = key;
}

/**
 * Gets this phone's Expo push token and stores it. `ask`: show the permission
 * prompt if needed (right after signing in); otherwise only refresh the token
 * when permission was already given (every app start). Safe to repeat.
 */
export function registerForPush(
  userId: string,
  { ask }: { ask: boolean },
): Promise<PushRegistration> {
  const running = registering;
  // Same user, and the running one does at least as much (asks if this call
  // asks): share it.
  if (running && running.userId === userId && (running.ask || !ask)) return running.promise;

  // Same user but this call must show the permission prompt: run it after the
  // current one. A different user (the previous one signed out while their
  // registration was still pending) never inherits it: start theirs now.
  const after =
    running && running.userId === userId
      ? running.promise.then(() => undefined)
      : Promise.resolve();
  const entry: Registration = {
    userId,
    ask,
    promise: after
      .then(() => register(userId, ask))
      .finally(() => {
        if (registering !== entry) return;
        registering = null;
        registerPendingToken();
      }),
  };
  registering = entry;
  return entry.promise;
}

type Registration = { userId: string; ask: boolean; promise: Promise<PushRegistration> };

/** The newest registration in progress, if any. */
let registering: Registration | null = null;
/** The last native (FCM / APNs) token a registration used. */
let knownDeviceToken: string | null = null;
/** Every distinct token event that arrived during a registration (see watchPushToken). */
let pendingDeviceTokens: { userId: string; tokens: Set<string> } | null = null;
/** The user whose token events are being watched, if any. */
let watchedUserId: string | null = null;

/**
 * Runs when the last registration settles. Events carrying the token that
 * registration used were its own echo: dropped. Any other token means the push
 * service rotated it meanwhile: register again, which fetches the current
 * native token, so the stored one moves to it. All tokens are kept, not just
 * the latest: a late echo of the old token must not hide a rotation. (The new
 * registration's own echo then matches and it ends there.)
 */
function registerPendingToken() {
  const pending = pendingDeviceTokens;
  pendingDeviceTokens = null;
  if (!pending || pending.userId !== watchedUserId) return;
  if ([...pending.tokens].every((token) => token === knownDeviceToken)) return;
  void registerForPush(pending.userId, { ask: false });
}

async function register(userId: string, ask: boolean): Promise<PushRegistration> {
  if (!Device.isDevice) return { ok: false, reason: 'not_device' };
  const id = projectId();
  if (!id) return { ok: false, reason: 'no_project' };
  try {
    await ensureAndroidChannel();
    let { status } = await Notifications.getPermissionsAsync();
    if (status !== 'granted' && ask) {
      ({ status } = await Notifications.requestPermissionsAsync());
    }
    if (status !== 'granted') {
      // Don't keep an old token for a phone that no longer allows alerts.
      await saveToken(userId, null).catch(() => undefined);
      return { ok: false, reason: 'denied' };
    }
    // Asking for the native token also fires the push token listener (see
    // watchPushToken). Get it once here and hand it to getExpoPushTokenAsync,
    // which would otherwise ask (and fire the listener) a second time.
    const devicePushToken = await Notifications.getDevicePushTokenAsync();
    knownDeviceToken = String(devicePushToken.data);
    const { data: token } = await Notifications.getExpoPushTokenAsync({
      projectId: id,
      devicePushToken,
    });
    await saveToken(userId, token);
    return { ok: true, token };
  } catch (e) {
    return { ok: false, reason: 'error', message: (e as Error).message };
  }
}

/** Before signing out: stop pushes to this phone. Best effort, never blocks for long. */
export async function unregisterPush(userId: string): Promise<void> {
  knownDeviceToken = null;
  pendingDeviceTokens = null;
  await Promise.race([
    saveToken(userId, null).catch(() => undefined),
    new Promise((resolve) => setTimeout(resolve, 3000)),
  ]);
  forgetSavedPushToken();
  await Notifications.setBadgeCountAsync(0).catch(() => undefined);
}

/**
 * The push service can rotate the token; keep the stored one current.
 *
 * expo-notifications also fires this listener every time the app itself asks
 * for the token (getDevicePushTokenAsync emits the token it fetched). Reacting
 * to those by registering again asked for the token again, an endless loop:
 * hundreds of user_devices updates in flight, and every other request queued
 * behind them (pages and messages took 20 s+, 2026-12-22). So:
 *   - outside a registration, only a token that differs from the known one
 *     registers again;
 *   - during one, the events are kept and judged when it settles
 *     (registerPendingToken): a real rotation that raced the registration
 *     isn't lost, and the registration's own echo is still dropped.
 */
export function watchPushToken(userId: string): () => void {
  watchedUserId = userId;
  const sub = Notifications.addPushTokenListener(({ data }) => {
    const token = String(data);
    if (registering) {
      if (pendingDeviceTokens?.userId !== userId)
        pendingDeviceTokens = { userId, tokens: new Set() };
      pendingDeviceTokens.tokens.add(token);
      return;
    }
    if (token === knownDeviceToken) return;
    void registerForPush(userId, { ask: false });
  });
  return () => {
    sub.remove();
    if (watchedUserId === userId) watchedUserId = null;
    if (pendingDeviceTokens?.userId === userId) pendingDeviceTokens = null;
  };
}
