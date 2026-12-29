import {
  type AnalyzePhotoResponse,
  PHOTO_AI_FIELDS,
  PHOTO_AI_MAX_BYTES,
  type PhotoAiErrorCode,
  type PhotoAiField,
  type PhotoAiSuggestion,
  type PhotoDetails,
  photoDetailsSchema,
} from '@deltaguard/shared';
import { FunctionsHttpError } from '@supabase/supabase-js';
import * as Network from 'expo-network';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';

import type {
  LocalIncident,
  LocalPhoto,
  LocalPhotoAi,
  PhotoAiDecision,
  PhotoAiValues,
} from './incident-store';
import { isOfflineState, looksOffline } from './network';
import { storedSwitches } from './privacy-switches';
import { supabase } from './supabase';
import { readEncryptedBytes, toBase64 } from './vault';

// AI-assisted photo analysis (phase 21).
//
// Every new incident photo starts with `ai.status = 'pending'` (incident-photos.ts).
// The runner below (mounted by IncidentSyncProvider) sends pending photos of
// editable reports, one at a time, to OUR Edge Function `analyze-photo`, which
// calls the vision model; the AI key never reaches the phone. The photo sent is
// the copy already kept with the draft: re-encoded JPEG, at most 1600 px, no
// EXIF (incident-photos.ts), decrypted in memory only.
//
// Offline, nothing is sent: the photo stays pending and is analysed when the
// phone is back online (network listener), the app is opened, or every 30 s.
// Failures that may pass (no answer, timeouts, rate limit, server errors) are
// retried with a growing delay, 4 times at most; then the photo is marked
// `failed` and the officer can try again by hand. The photo, its upload and
// the report never wait for or depend on the analysis.
//
// The suggestion is only a suggestion: the officer accepts, edits or dismisses
// each field (components/ai-suggestions.tsx). Only accepted or edited fields
// are sent with the report (`confirmedDetails`).

const CHECK_EVERY_MS = 30_000;
const MAX_AUTO_ATTEMPTS = 4;

export function newPhotoAi(): LocalPhotoAi {
  return {
    status: 'pending',
    attempts: 0,
    nextAttemptAt: null,
    error: null,
    suggestion: null,
    decisions: {},
    values: emptyValues(),
  };
}

function emptyValues(): PhotoAiValues {
  return { caption: null, plate_numbers: [], visible_text: [], damage: null, people_count: null };
}

function backoffMs(attempts: number): number {
  return Math.min(30_000 * 2 ** Math.max(0, attempts - 1), 10 * 60_000);
}

export function valuesFromSuggestion(s: PhotoAiSuggestion): PhotoAiValues {
  return {
    caption: s.caption,
    plate_numbers: [...s.plate_numbers],
    visible_text: [...s.visible_text],
    damage: s.damage,
    people_count: s.people_count,
  };
}

// ---------------------------------------------------------------------------
// One request
// ---------------------------------------------------------------------------

type AnalyzeResult =
  { ok: true; suggestion: PhotoAiSuggestion } | { ok: false; transient: boolean; message: string };

const MESSAGES: Partial<Record<PhotoAiErrorCode, string>> = {
  rate_limited: 'Today’s limit for photo analysis is used up. You can still send the report.',
  turned_off: 'AI photo suggestions are turned off.',
  not_configured: 'Photo analysis isn’t available yet.',
  bad_ai_response: 'The AI couldn’t describe this photo.',
  too_large: 'This photo is too large to analyse.',
  unsupported_type: 'This photo can’t be analysed.',
};

async function analyze(userId: string, photo: LocalPhoto): Promise<AnalyzeResult> {
  let image: string;
  try {
    const bytes = await readEncryptedBytes(photo.localUri, userId);
    if (bytes.length > PHOTO_AI_MAX_BYTES) {
      return { ok: false, transient: false, message: MESSAGES.too_large! };
    }
    image = toBase64(bytes);
  } catch {
    return { ok: false, transient: false, message: 'This photo is missing from the phone.' };
  }

  try {
    const { data, error } = await supabase.functions.invoke<AnalyzePhotoResponse>('analyze-photo', {
      body: { media_type: 'image/jpeg', image },
    });
    if (!error && data?.ok) return { ok: true, suggestion: data.suggestion };
    if (!error) return { ok: false, transient: false, message: MESSAGES.bad_ai_response! };
    if (!(error instanceof FunctionsHttpError)) {
      return { ok: false, transient: true, message: 'Couldn’t reach the server.' };
    }
    const response = error.context as Response;
    const body = (await response.json().catch(() => null)) as AnalyzePhotoResponse | null;
    const code = body && !body.ok ? body.code : undefined;
    const status = response.status;
    const transient = status === 401 || status === 408 || status === 429 || status >= 500;
    // A bad answer from the model won't get better by itself: the officer can retry.
    const retryable = transient && code !== 'bad_ai_response' && code !== 'not_configured';
    return {
      ok: false,
      transient: retryable,
      message: (code && MESSAGES[code]) ?? 'Photo analysis failed.',
    };
  } catch {
    return { ok: false, transient: true, message: 'Couldn’t reach the server.' };
  }
}

// ---------------------------------------------------------------------------
// What is sent with the report
// ---------------------------------------------------------------------------

/**
 * The details to save with a photo: only fields the officer accepted or edited.
 * Null when they confirmed nothing (the photo is then not AI-assisted).
 */
export function confirmedDetails(photo: LocalPhoto, path: string): PhotoDetails | null {
  const ai = photo.ai;
  if (!ai || ai.status !== 'done') return null;
  const kept = (field: PhotoAiField) => {
    const d = ai.decisions[field];
    return d === 'accepted' || d === 'edited';
  };
  if (!PHOTO_AI_FIELDS.some(kept)) return null;
  const parsed = photoDetailsSchema.safeParse({
    path,
    caption: kept('caption') ? ai.values.caption : null,
    plate_numbers: kept('plate_numbers') ? ai.values.plate_numbers : [],
    visible_text: kept('visible_text') ? ai.values.visible_text : [],
    damage: kept('damage') ? ai.values.damage : null,
    people_count: kept('people_count') ? ai.values.people_count : null,
    ai_assisted: true,
    // From the values, not the decision labels: an edit survives Dismiss -> Undo -> Accept.
    ai_edited: PHOTO_AI_FIELDS.some((f) => kept(f) && fieldEdited(ai, f)),
  });
  // Invalid local data never blocks the report: it is sent without the details.
  return parsed.success ? parsed.data : null;
}

/**
 * Whether the officer's value for a field differs from what the AI suggested.
 * The value is the source of truth for edit provenance; the decision label
 * only says whether the field is kept.
 */
export function fieldEdited(ai: LocalPhotoAi, field: PhotoAiField): boolean {
  // No suggestion to compare with (shouldn't happen once done): trust the label.
  if (!ai.suggestion) return ai.decisions[field] === 'edited';
  const original = valuesFromSuggestion(ai.suggestion)[field];
  return JSON.stringify(ai.values[field]) !== JSON.stringify(original);
}

/** Keeping a field = 'edited' if its value differs from the suggestion, else 'accepted'. */
function keptDecision(ai: LocalPhotoAi, field: PhotoAiField): PhotoAiDecision {
  return fieldEdited(ai, field) ? 'edited' : 'accepted';
}

/** Accept every field the officer hasn't decided on yet. */
export function acceptAll(ai: LocalPhotoAi): LocalPhotoAi {
  const decisions = { ...ai.decisions };
  for (const f of PHOTO_AI_FIELDS) if (!decisions[f]) decisions[f] = keptDecision(ai, f);
  return { ...ai, decisions };
}

/**
 * Record the officer's choice for a field (null = undecided again). 'accepted'
 * and 'edited' both mean "keep it": which of the two is stored follows the
 * value, so Dismiss -> Undo -> Accept on an edited field still says Edited.
 */
export function decide(
  ai: LocalPhotoAi,
  field: PhotoAiField,
  decision: PhotoAiDecision | null,
  values?: Partial<PhotoAiValues>,
): LocalPhotoAi {
  const next: LocalPhotoAi = { ...ai, values: { ...ai.values, ...values } };
  const decisions = { ...ai.decisions };
  if (decision === 'dismissed') decisions[field] = 'dismissed';
  else if (decision) decisions[field] = keptDecision(next, field);
  else delete decisions[field];
  return { ...next, decisions };
}

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------

type Save = (
  id: string,
  fn: (current: LocalIncident | null) => LocalIncident | null,
) => Promise<LocalIncident[]>;

function editable(item: LocalIncident): boolean {
  return item.state === 'draft' || item.state === 'failed';
}

function patchPhoto(
  save: Save,
  incidentId: string,
  photoId: string,
  fn: (ai: LocalPhotoAi) => LocalPhotoAi,
) {
  return save(incidentId, (current) =>
    current
      ? {
          ...current,
          photos: current.photos.map((p) =>
            p.id === photoId && p.ai ? { ...p, ai: fn(p.ai) } : p,
          ),
        }
      : null,
  );
}

/**
 * Analyses pending photos of editable reports in the background. Returns the
 * photo being analysed now and a way to retry one by hand.
 */
export function usePhotoAnalysisRunner(userId: string, items: LocalIncident[], save: Save) {
  const [analyzingId, setAnalyzingId] = useState<string | null>(null);
  const running = useRef(false);
  const again = useRef(false);
  const itemsRef = useRef(items);
  useEffect(() => {
    itemsRef.current = items;
  }, [items]);

  const run = useCallback(
    async function run(force: boolean): Promise<void> {
      if (running.current) {
        again.current = true;
        return;
      }
      running.current = true;
      try {
        // Switched off by the company: no photo leaves the phone for the AI.
        if (!(await storedSwitches()).ai) return;
        if (await looksOffline()) return;
        const due = itemsRef.current
          .filter(editable)
          .flatMap((item) =>
            item.photos
              .filter(
                (p) =>
                  p.ai?.status === 'pending' && (force || (p.ai.nextAttemptAt ?? 0) <= Date.now()),
              )
              .map((p) => ({ incidentId: item.id, photo: p })),
          );
        for (const { incidentId, photo } of due) {
          // Removed, or the report was submitted meanwhile: skip.
          const item = itemsRef.current.find((i) => i.id === incidentId);
          if (!item || !editable(item) || !item.photos.some((p) => p.id === photo.id)) continue;

          setAnalyzingId(photo.id);
          const result = await analyze(userId, photo);
          await patchPhoto(save, incidentId, photo.id, (ai) => {
            if (result.ok) {
              return {
                ...ai,
                status: 'done',
                error: null,
                nextAttemptAt: null,
                suggestion: result.suggestion,
                decisions: {},
                values: valuesFromSuggestion(result.suggestion),
              };
            }
            const attempts = ai.attempts + 1;
            const giveUp = !result.transient || attempts >= MAX_AUTO_ATTEMPTS;
            return {
              ...ai,
              status: giveUp ? 'failed' : 'pending',
              attempts,
              error: result.message,
              nextAttemptAt: giveUp ? null : Date.now() + backoffMs(attempts),
            };
          });
          // No connection: the rest would fail the same way.
          if (!result.ok && result.transient) break;
        }
      } finally {
        setAnalyzingId(null);
        running.current = false;
      }
      if (again.current) {
        again.current = false;
        await run(false);
      }
    },
    [userId, save],
  );

  // A key that changes when a photo becomes pending (new photo, retry).
  const pendingKey = items
    .filter(editable)
    .flatMap((i) => i.photos.filter((p) => p.ai?.status === 'pending').map((p) => p.id))
    .join(',');

  useEffect(() => {
    if (!pendingKey) return;
    void run(false);
    const network = Network.addNetworkStateListener((state) => {
      if (!isOfflineState(state)) void run(true);
    });
    const app = AppState.addEventListener('change', (state) => {
      if (state === 'active') void run(true);
    });
    const timer = setInterval(() => void run(false), CHECK_EVERY_MS);
    return () => {
      network.remove();
      app.remove();
      clearInterval(timer);
    };
  }, [pendingKey, run]);

  /** Officer asked to try again (after a failure). */
  const retry = useCallback(
    async (incidentId: string, photoId: string) => {
      await patchPhoto(save, incidentId, photoId, (ai) => ({
        ...ai,
        status: 'pending',
        attempts: 0,
        error: null,
        nextAttemptAt: null,
      }));
    },
    [save],
  );

  return { analyzingId, retry };
}
