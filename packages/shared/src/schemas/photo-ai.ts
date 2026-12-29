import { z } from 'zod';

// AI-assisted photo analysis (phase 21).
//
// The phone sends a photo to the Edge Function `analyze-photo`, which asks a
// vision model what is visible and returns a SUGGESTION. The officer accepts,
// edits or dismisses each field; only what they confirmed is sent with the
// report (submit_incident's p_photo_details) and stored on incident_photos.
//
// This file is also imported by the Edge Function (Deno): it must import
// nothing but zod.

export const PHOTO_AI_LABEL = 'AI-generated. May be wrong. A person must review it.';

/** What the endpoint accepts. The phone always sends its 1600 px JPEG. */
export const PHOTO_AI_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export type PhotoAiMimeType = (typeof PHOTO_AI_MIME_TYPES)[number];
export const PHOTO_AI_MAX_BYTES = 5 * 1024 * 1024;

/** Analyses per officer per hour (enforced in the database). */
export const PHOTO_AI_PER_HOUR = 30;

/** Same limits as the incident_photos columns and submit_incident(). */
export const PHOTO_DETAIL_LIMITS = {
  caption: 300,
  damage: 500,
  plates: 20,
  plateLength: 20,
  texts: 30,
  textLength: 200,
  people: 500,
} as const;

export const PHOTO_AI_FIELDS = [
  'caption',
  'plate_numbers',
  'visible_text',
  'damage',
  'people_count',
] as const;
export type PhotoAiField = (typeof PHOTO_AI_FIELDS)[number];

export const PHOTO_AI_FIELD_LABELS: Record<PhotoAiField, string> = {
  caption: 'Caption',
  plate_numbers: 'Plate numbers',
  visible_text: 'Visible text',
  damage: 'Damage',
  people_count: 'People',
};

export const PHOTO_AI_CONFIDENCES = ['high', 'medium', 'low'] as const;
export type PhotoAiConfidence = (typeof PHOTO_AI_CONFIDENCES)[number];

// ---------------------------------------------------------------------------
// Request to analyze-photo
// ---------------------------------------------------------------------------

/** Base64 of at most PHOTO_AI_MAX_BYTES bytes (4 chars per 3 bytes). */
const MAX_BASE64_CHARS = Math.ceil(PHOTO_AI_MAX_BYTES / 3) * 4;

export const analyzePhotoRequestSchema = z.object({
  media_type: z.enum(PHOTO_AI_MIME_TYPES, 'Only JPEG, PNG or WebP photos can be analysed'),
  image: z
    .string()
    .min(1, 'No photo')
    .max(MAX_BASE64_CHARS, 'The photo is larger than 5 MB')
    .regex(/^[A-Za-z0-9+/]+={0,2}$/, 'The photo could not be read'),
});
export type AnalyzePhotoRequest = z.infer<typeof analyzePhotoRequestSchema>;

// ---------------------------------------------------------------------------
// The model's answer
// ---------------------------------------------------------------------------

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();
/**
 * At most `max` UTF-16 code units (the length the DB and the limits count).
 * Never ends on half of a surrogate pair: an emoji at the boundary is dropped
 * whole, so the result is always valid Unicode.
 */
const cut = (s: string, max: number) => {
  if (s.length <= max) return s;
  let end = max;
  const last = s.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1; // high surrogate cut from its low half
  return s.slice(0, end).trimEnd();
};

function textList(maxItems: number, maxLength: number, normalize: (s: string) => string) {
  return z.array(z.string()).transform((items) => {
    const out: string[] = [];
    for (const raw of items) {
      const value = cut(normalize(raw), maxLength);
      if (value && !out.includes(value)) out.push(value);
      if (out.length === maxItems) break;
    }
    return out;
  });
}

/**
 * Plates: upper case; letters, digits, spaces and hyphens only. Anything else
 * gives '' (dropped): removing characters could turn an unclear reading into a
 * plate that isn't in the photo.
 */
export function normalizePlate(raw: string): string {
  const plate = oneLine(raw.toUpperCase());
  return /^[A-Z0-9 -]*$/.test(plate) ? plate : '';
}

/**
 * Validates and cleans what the model returned. Wrong types or a missing field
 * fail (the endpoint answers with an error); text that is merely too long is
 * shortened, and empty or repeated entries are dropped.
 */
export const photoAiSuggestionSchema = z.strictObject({
  caption: z
    .string()
    .transform((s) => cut(oneLine(s), PHOTO_DETAIL_LIMITS.caption))
    .pipe(z.string().min(1)),
  plate_numbers: textList(
    PHOTO_DETAIL_LIMITS.plates,
    PHOTO_DETAIL_LIMITS.plateLength,
    normalizePlate,
  ),
  visible_text: textList(PHOTO_DETAIL_LIMITS.texts, PHOTO_DETAIL_LIMITS.textLength, oneLine),
  damage: z
    .string()
    .nullable()
    .transform((s) => {
      const v = s === null ? '' : cut(oneLine(s), PHOTO_DETAIL_LIMITS.damage);
      return v === '' || /^(none|no damage|n\/a)\.?$/i.test(v) ? null : v;
    }),
  people_count: z.number().int().min(0).max(PHOTO_DETAIL_LIMITS.people),
  confidence: z.enum(PHOTO_AI_CONFIDENCES),
});
export type PhotoAiSuggestion = z.output<typeof photoAiSuggestionSchema>;

/** JSON Schema given to the model (structured output). Kept in step with the Zod schema above. */
export const PHOTO_AI_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['caption', 'plate_numbers', 'visible_text', 'damage', 'people_count', 'confidence'],
  properties: {
    caption: { type: 'string', description: 'One short factual sentence.' },
    plate_numbers: { type: 'array', items: { type: 'string' } },
    visible_text: { type: 'array', items: { type: 'string' } },
    damage: { anyOf: [{ type: 'string' }, { type: 'null' }] },
    people_count: { type: 'integer' },
    confidence: { type: 'string', enum: [...PHOTO_AI_CONFIDENCES] },
  },
} as const;

/** What analyze-photo answers. */
export type AnalyzePhotoResponse =
  | { ok: true; suggestion: PhotoAiSuggestion }
  | { ok: false; error: string; code: PhotoAiErrorCode };

export const PHOTO_AI_ERROR_CODES = [
  'unauthorized',
  'bad_request',
  'unsupported_type',
  'too_large',
  'rate_limited',
  'not_configured',
  /** Switched off by an admin, or the officer hasn't agreed to the privacy notice (DG040). */
  'turned_off',
  'ai_failed',
  'bad_ai_response',
] as const;
export type PhotoAiErrorCode = (typeof PHOTO_AI_ERROR_CODES)[number];

// ---------------------------------------------------------------------------
// What the officer confirmed (sent with the report)
// ---------------------------------------------------------------------------

/** One entry of submit_incident's p_photo_details. Only for photos the AI looked at. */
export const photoDetailsSchema = z.strictObject({
  path: z.string().min(1).max(300),
  caption: z.string().trim().min(1).max(PHOTO_DETAIL_LIMITS.caption).nullable(),
  plate_numbers: z
    .array(z.string().trim().min(1).max(PHOTO_DETAIL_LIMITS.plateLength))
    .max(PHOTO_DETAIL_LIMITS.plates),
  visible_text: z
    .array(z.string().trim().min(1).max(PHOTO_DETAIL_LIMITS.textLength))
    .max(PHOTO_DETAIL_LIMITS.texts),
  damage: z.string().trim().min(1).max(PHOTO_DETAIL_LIMITS.damage).nullable(),
  people_count: z.number().int().min(0).max(PHOTO_DETAIL_LIMITS.people).nullable(),
  ai_assisted: z.literal(true),
  ai_edited: z.boolean(),
});
export type PhotoDetails = z.infer<typeof photoDetailsSchema>;
