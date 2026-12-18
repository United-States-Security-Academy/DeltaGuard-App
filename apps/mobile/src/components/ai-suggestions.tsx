import {
  normalizePlate,
  PHOTO_AI_FIELD_LABELS,
  PHOTO_AI_FIELDS,
  PHOTO_AI_LABEL,
  PHOTO_DETAIL_LIMITS,
  type PhotoAiField,
} from '@deltaguard/shared';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useState } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';

import { Badge, Card, Input } from '@/components/ui';
import type { LocalPhoto, LocalPhotoAi, PhotoAiValues } from '@/lib/incident-store';
import { acceptAll, decide } from '@/lib/photo-analysis';
import { brand } from '@/lib/theme';

// "AI suggestions" card under an incident photo (phase 21): Accept / Edit /
// Dismiss per field and Accept all. Only accepted or edited fields are saved
// with the report (lib/photo-analysis.ts confirmedDetails).

type Props = {
  photo: LocalPhoto;
  /** The runner is analysing this photo right now. */
  analyzing: boolean;
  /** False once the report is submitted (read-only). */
  editable: boolean;
  onChange: (fn: (ai: LocalPhotoAi) => LocalPhotoAi) => void;
  onRetry: () => void;
};

export function AiSuggestions({ photo, analyzing, editable, onChange, onRetry }: Props) {
  const ai = photo.ai;
  if (!ai) return null;

  if (ai.status === 'pending') {
    return (
      <View className="flex-row items-center gap-2 px-1">
        {analyzing ? <ActivityIndicator size="small" color={brand.gold} /> : null}
        <Text className="flex-1 text-sm text-white/65">
          {analyzing
            ? 'Analyzing photo…'
            : ai.error
              ? `${ai.error} It will try again automatically.`
              : 'Photo will be analysed when you are online.'}
        </Text>
      </View>
    );
  }

  if (ai.status === 'failed' || !ai.suggestion) {
    return (
      <View className="flex-row items-center gap-3 px-1">
        <Text className="flex-1 text-sm text-white/60">
          {ai.error ?? 'Photo analysis failed.'} You can still submit the photo.
        </Text>
        {editable ? <SmallButton title="Try again" onPress={onRetry} /> : null}
      </View>
    );
  }

  const undecided = PHOTO_AI_FIELDS.some((f) => !ai.decisions[f]);
  return (
    <Card>
      <View className="flex-row items-center justify-between gap-2">
        <View className="flex-row items-center gap-2">
          <Ionicons name="sparkles-outline" size={18} color={brand.gold} />
          <Text className="text-base font-bold text-white">AI suggestions</Text>
        </View>
        <Badge tone={ai.suggestion.confidence === 'low' ? 'danger' : 'muted'}>
          {ai.suggestion.confidence} confidence
        </Badge>
      </View>
      <Text className="text-xs font-semibold leading-4 text-gold">{PHOTO_AI_LABEL}</Text>

      {PHOTO_AI_FIELDS.map((field) => (
        <FieldRow key={field} field={field} ai={ai} editable={editable} onChange={onChange} />
      ))}

      {editable && undecided ? (
        <Pressable
          onPress={() => onChange(acceptAll)}
          accessibilityRole="button"
          className="min-h-11 items-center justify-center rounded-full bg-gold px-4 active:opacity-80"
        >
          <Text className="text-sm font-bold text-ink">Accept all</Text>
        </Pressable>
      ) : null}
      <Text className="text-xs leading-4 text-white/45">
        Only accepted or edited details are saved with the report.
      </Text>
    </Card>
  );
}

// ---------------------------------------------------------------------------

function display(field: PhotoAiField, values: PhotoAiValues): string {
  switch (field) {
    case 'caption':
      return values.caption ?? 'None';
    case 'damage':
      return values.damage ?? 'None seen';
    case 'people_count':
      return values.people_count === null ? 'None' : String(values.people_count);
    case 'plate_numbers':
    case 'visible_text':
      return values[field].length ? values[field].join('\n') : 'None seen';
  }
}

function toDraft(field: PhotoAiField, values: PhotoAiValues): string {
  switch (field) {
    case 'caption':
      return values.caption ?? '';
    case 'damage':
      return values.damage ?? '';
    case 'people_count':
      return values.people_count === null ? '' : String(values.people_count);
    case 'plate_numbers':
    case 'visible_text':
      return values[field].join('\n');
  }
}

/** The officer's text -> a value, or an error message. */
function fromDraft(
  field: PhotoAiField,
  text: string,
): { ok: true; values: Partial<PhotoAiValues> } | { ok: false; error: string } {
  const lines = (normalize: (s: string) => string, maxItems: number, maxLength: number) => {
    const items = [
      ...new Set(
        text
          .split('\n')
          .map(normalize)
          .filter((s) => s !== ''),
      ),
    ];
    if (items.length > maxItems) return { error: `${maxItems} lines at most.` };
    if (items.some((s) => s.length > maxLength)) {
      return { error: `Each line: ${maxLength} characters at most.` };
    }
    return { items };
  };
  const trimmed = text.replace(/\s+/g, ' ').trim();
  switch (field) {
    case 'caption':
      if (trimmed.length > PHOTO_DETAIL_LIMITS.caption) {
        return { ok: false, error: `${PHOTO_DETAIL_LIMITS.caption} characters at most.` };
      }
      return { ok: true, values: { caption: trimmed || null } };
    case 'damage':
      if (trimmed.length > PHOTO_DETAIL_LIMITS.damage) {
        return { ok: false, error: `${PHOTO_DETAIL_LIMITS.damage} characters at most.` };
      }
      return { ok: true, values: { damage: trimmed || null } };
    case 'people_count': {
      if (trimmed === '') return { ok: true, values: { people_count: null } };
      const n = Number(trimmed);
      if (!Number.isInteger(n) || n < 0 || n > PHOTO_DETAIL_LIMITS.people) {
        return { ok: false, error: `A whole number from 0 to ${PHOTO_DETAIL_LIMITS.people}.` };
      }
      return { ok: true, values: { people_count: n } };
    }
    case 'plate_numbers': {
      const typed = text.split('\n').filter((s) => s.trim() !== '');
      if (typed.some((s) => normalizePlate(s) === '')) {
        return { ok: false, error: 'Plates: letters, numbers, spaces and hyphens only.' };
      }
      const r = lines(normalizePlate, PHOTO_DETAIL_LIMITS.plates, PHOTO_DETAIL_LIMITS.plateLength);
      return 'error' in r ? { ok: false, error: r.error! } : { ok: true, values: { plate_numbers: r.items } };
    }
    case 'visible_text': {
      const r = lines(
        (s) => s.replace(/\s+/g, ' ').trim(),
        PHOTO_DETAIL_LIMITS.texts,
        PHOTO_DETAIL_LIMITS.textLength,
      );
      return 'error' in r ? { ok: false, error: r.error! } : { ok: true, values: { visible_text: r.items } };
    }
  }
}

function FieldRow({
  field,
  ai,
  editable,
  onChange,
}: {
  field: PhotoAiField;
  ai: LocalPhotoAi;
  editable: boolean;
  onChange: Props['onChange'];
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const decision = ai.decisions[field];
  const label = PHOTO_AI_FIELD_LABELS[field];
  const list = field === 'plate_numbers' || field === 'visible_text';

  function saveEdit() {
    if (draft === null) return;
    const result = fromDraft(field, draft);
    if (!result.ok) return setError(result.error);
    const before = toDraft(field, ai.values);
    const after = toDraft(field, { ...ai.values, ...result.values });
    // Saved unchanged = accepted as suggested.
    const changed = after !== before || decision === 'edited';
    onChange((current) =>
      decide(current, field, changed ? 'edited' : 'accepted', result.values),
    );
    setDraft(null);
    setError(null);
  }

  return (
    <View className="gap-2 border-t border-white/[0.07] pt-3">
      <View className="flex-row items-center justify-between gap-2">
        <Text className="text-[11px] font-semibold uppercase tracking-[2px] text-white/45">
          {label}
        </Text>
        {decision ? (
          <Badge tone={decision === 'dismissed' ? 'muted' : 'gold'}>
            {decision === 'accepted' ? 'Accepted' : decision === 'edited' ? 'Edited' : 'Dismissed'}
          </Badge>
        ) : null}
      </View>

      {draft !== null ? (
        <>
          <Input
            label={`Edit ${label.toLowerCase()}`}
            value={draft}
            onChangeText={(t) => {
              setDraft(t);
              setError(null);
            }}
            multiline={field !== 'people_count'}
            keyboardType={field === 'people_count' ? 'number-pad' : 'default'}
            autoCapitalize={field === 'plate_numbers' ? 'characters' : 'sentences'}
            placeholder={list ? 'One per line' : undefined}
            error={error ?? undefined}
          />
          <View className="flex-row gap-2">
            <SmallButton title="Save" primary onPress={saveEdit} />
            <SmallButton
              title="Cancel"
              onPress={() => {
                setDraft(null);
                setError(null);
              }}
            />
          </View>
        </>
      ) : (
        <>
          <Text
            className={`text-base leading-6 ${decision === 'dismissed' ? 'text-white/35 line-through' : 'text-white/90'}`}
          >
            {display(field, ai.values)}
          </Text>
          {editable ? (
            <View className="flex-row flex-wrap gap-2">
              {decision === 'dismissed' ? (
                <SmallButton title="Undo" onPress={() => onChange((c) => decide(c, field, null))} />
              ) : (
                <>
                  {decision !== 'accepted' && decision !== 'edited' ? (
                    <SmallButton
                      title="Accept"
                      primary
                      onPress={() => onChange((c) => decide(c, field, 'accepted'))}
                    />
                  ) : null}
                  <SmallButton title="Edit" onPress={() => setDraft(toDraft(field, ai.values))} />
                  <SmallButton
                    title="Dismiss"
                    onPress={() => onChange((c) => decide(c, field, 'dismissed'))}
                  />
                </>
              )}
            </View>
          ) : null}
        </>
      )}
    </View>
  );
}

function SmallButton({
  title,
  onPress,
  primary = false,
}: {
  title: string;
  onPress: () => void;
  primary?: boolean;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      hitSlop={4}
      className={`min-h-11 justify-center rounded-full border px-4 active:opacity-70 ${
        primary ? 'border-gold bg-gold' : 'border-white/15 bg-navy'
      }`}
    >
      <Text className={`text-sm font-semibold ${primary ? 'text-ink' : 'text-white'}`}>{title}</Text>
    </Pressable>
  );
}
