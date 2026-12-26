import { COMPANY_NAME, formatTimeRange, type UserRole, toZoned } from '@deltaguard/shared';
import Ionicons from '@expo/vector-icons/Ionicons';
import { type Href, router } from 'expo-router';
import type { ComponentProps } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import Animated, { FadeInDown } from 'react-native-reanimated';

import { ClockQueueStatus, useNow } from '@/components/clock-panel';
import { HandoverCard } from '@/components/handover';
import { dayLabel, ShiftCard } from '@/components/shift-card';
import { Body, Eyebrow, SectionTitle, Title } from '@/components/ui';
import { clockActionFor, currentShift, useClock } from '@/lib/clock';
import { useFormSync } from '@/lib/form-sync';
import { buildLists, useMyForms } from '@/lib/forms';
import { lessonState, useMyTraining } from '@/lib/training';
import { useTrainingSync } from '@/lib/training-sync';
import { useUnreadCount } from '@/lib/notifications';
import { useSession } from '@/lib/session';
import {
  acceptedEvent,
  type CompanySettings,
  type MyShift,
  shiftZone,
  useCompanySettings,
  useMyShifts,
  zoneSuffix,
} from '@/lib/shifts';
import { canSeeTab } from '@/lib/tabs';
import { brand, fx } from '@/lib/theme';

type IconName = ComponentProps<typeof Ionicons>['name'];

export default function HomeScreen() {
  const { state } = useSession();
  if (state.status !== 'ready') return null;
  const { profile } = state;
  const firstName = profile.fullName?.trim().split(/\s+/)[0];

  return (
    <ScrollView
      className="flex-1"
      style={fx.screen}
      contentContainerClassName="gap-5 px-5 pb-36 pt-4"
    >
      <View className="gap-1.5">
        <Eyebrow>{COMPANY_NAME}</Eyebrow>
        <Title>
          <Greeting />
          {firstName ? `, ${firstName}` : ''}
        </Title>
      </View>

      {canSeeTab('shifts', profile.role) ? <ShiftNow userId={profile.id} /> : null}

      {canSeeTab('reports', profile.role) ? <ReportAction /> : null}

      <SectionTitle>Your tools</SectionTitle>
      <ToolGrid userId={profile.id} role={profile.role} />
    </ScrollView>
  );
}

/** "Good morning" / "Good afternoon" / "Good evening" in the company time zone. */
function Greeting() {
  const { timeZone } = useCompanySettings();
  const now = useNow(60_000);
  const hour = Number(toZoned(new Date(now), timeZone).time.slice(0, 2));
  return <>{hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'}</>;
}

/** Status strip, then the shift to clock in to / out of now, or the next one. */
function ShiftNow({ userId }: { userId: string }) {
  const shifts = useMyShifts(userId);
  const settings = useCompanySettings();
  const { pending } = useClock();
  const now = useNow();
  const list = shifts.data ?? [];
  const current = currentShift(list, settings, pending, now);
  const next = current
    ? null
    : (list.find((s) => Date.parse(s.startsAt) > now && s.status !== 'cancelled') ?? null);
  const onDuty =
    current !== null &&
    (clockActionFor(current, settings, pending, now) === 'clock_out' ||
      (acceptedEvent(current, 'clock_in') !== null &&
        acceptedEvent(current, 'clock_out') === null));

  return (
    <View className="gap-4">
      {shifts.isSuccess ? (
        <StatusStrip current={current} next={next} onDuty={onDuty} settings={settings} />
      ) : null}
      {onDuty ? <DutyScreenCard /> : null}
      <ClockQueueStatus shifts={list} settings={settings} />
      {current ? (
        <>
          <HandoverCard shift={current} timeZone={shiftZone(current, settings)} />
          <ShiftCard shift={current} settings={settings} userId={userId} withClock />
        </>
      ) : next ? (
        <>
          <SectionTitle>Next shift</SectionTitle>
          <ShiftCard shift={next} settings={settings} userId={userId} />
        </>
      ) : shifts.isSuccess ? (
        <Body>You have no upcoming shifts.</Body>
      ) : null}
    </View>
  );
}

/** "STATUS · ON DUTY at Site" (or ready / off duty), like a device status bar. */
function StatusStrip({
  current,
  next,
  onDuty,
  settings,
}: {
  current: MyShift | null;
  next: MyShift | null;
  onDuty: boolean;
  settings: CompanySettings;
}) {
  const shift = current ?? next;
  const [state, detail] = onDuty
    ? ['ON DUTY', current?.site?.name ? `at ${current.site.name}` : '']
    : current
      ? ['READY TO CLOCK IN', current.site?.name ? `at ${current.site.name}` : '']
      : [
          'OFF DUTY',
          next
            ? `Next: ${dayLabel(next.startsAt, shiftZone(next, settings))} ${formatTimeRange(next.startsAt, next.endsAt, shiftZone(next, settings))}${zoneSuffix(next, settings)}`
            : 'No upcoming shifts',
        ];
  const lit = onDuty || current !== null;

  return (
    <Pressable
      disabled={!shift}
      onPress={() => shift && router.push({ pathname: '/shifts/[id]', params: { id: shift.id } })}
      accessibilityRole="button"
      accessibilityLabel={`Status: ${state.toLowerCase()} ${detail}`}
      className="flex-row items-center gap-4 rounded-3xl border border-white/[0.06] py-3 pl-3 pr-5 active:opacity-80"
      style={fx.glass}
    >
      <View
        className="h-10 w-10 items-center justify-center rounded-full"
        style={
          lit
            ? fx.gold
            : {
                backgroundColor: 'rgba(255,255,255,0.06)',
                borderWidth: 1,
                borderColor: 'rgba(255,255,255,0.12)',
              }
        }
      >
        <Ionicons
          name={onDuty ? 'shield-checkmark' : current ? 'time' : 'moon'}
          size={19}
          color={lit ? brand.ink : 'rgba(255,255,255,0.6)'}
        />
      </View>
      <View className="flex-1">
        <Text className="text-[10px] font-bold uppercase tracking-[2px] text-white/50">Status</Text>
        <Text className="text-base font-extrabold text-white" numberOfLines={1}>
          <Text className={lit ? 'text-gold' : 'text-white/80'}>{state}</Text>
          {detail ? (
            <Text className="text-sm font-semibold text-white/70">{`  ${detail}`}</Text>
          ) : null}
        </Text>
      </View>
      {shift ? <Ionicons name="chevron-forward" size={18} color={brand.gold} /> : null}
    </Pressable>
  );
}

/** The main action: a gold card straight to incident reports. */
function ReportAction() {
  return (
    <Animated.View entering={FadeInDown.duration(420).delay(60)}>
      <Pressable
        onPress={() => router.push('/reports')}
        accessibilityRole="button"
        accessibilityLabel="Incident reports: file or check a report"
        className="flex-row items-center gap-4 overflow-hidden rounded-3xl p-5 active:opacity-90"
        style={fx.gold}
      >
        {/* A soft ring in the corner, for depth. */}
        <View
          pointerEvents="none"
          className="absolute -right-10 -top-12 h-40 w-40 rounded-full"
          style={{ backgroundColor: 'rgba(255,255,255,0.16)' }}
        />
        <View
          className="h-12 w-12 items-center justify-center rounded-2xl"
          style={{ backgroundColor: brand.ink }}
        >
          <Ionicons name="document-text" size={24} color={brand.gold} />
        </View>
        <View className="flex-1">
          <Text className="text-lg font-extrabold text-ink">Incident reports</Text>
          <Text className="text-sm font-medium text-ink/70">
            File a report with photos, even offline
          </Text>
        </View>
        <View
          className="h-9 w-9 items-center justify-center rounded-full"
          style={{ backgroundColor: 'rgba(5,14,29,0.12)' }}
        >
          <Ionicons name="arrow-forward" size={18} color={brand.ink} />
        </View>
      </Pressable>
    </Animated.View>
  );
}

type Tool = {
  key: string;
  label: string;
  /** One short line under the label (a count when something is waiting). */
  detail: string;
  icon: IconName;
  href: Href;
  badge: number;
};

/** Everything that isn't a tab, as a grid of cards with live counts. */
function ToolGrid({ userId, role }: { userId: string; role: UserRole }) {
  const unreadAlerts = useUnreadCount(userId);
  const forms = useMyForms(userId);
  const { items: localForms } = useFormSync();
  const formLists = buildLists(forms.data, localForms);
  const formsToDo = formLists.todo.length + formLists.returned.length;
  const training = useMyTraining(userId);
  const { state: trainingLocal } = useTrainingSync();
  const trainingToDo = (training.data ?? []).filter(
    (l) => !lessonState(l, trainingLocal).done,
  ).length;

  const tools: Tool[] = [
    ...(canSeeTab('sites', role)
      ? [
          {
            key: 'sites',
            label: 'Sites',
            detail: 'Instructions and contacts',
            icon: 'business' as const,
            href: '/sites' as const,
            badge: 0,
          },
        ]
      : []),
    {
      key: 'forms',
      label: 'Forms',
      detail: formsToDo > 0 ? `${formsToDo} to fill in` : 'All done',
      icon: 'clipboard',
      href: '/forms',
      badge: formsToDo,
    },
    {
      key: 'training',
      label: 'Training',
      detail: trainingToDo > 0 ? `${trainingToDo} to complete` : 'Up to date',
      icon: 'school',
      href: '/training',
      badge: trainingToDo,
    },
    {
      key: 'alerts',
      label: 'Alerts',
      detail: unreadAlerts > 0 ? `${unreadAlerts} unread` : 'No new alerts',
      icon: 'notifications',
      href: '/notifications',
      badge: unreadAlerts,
    },
  ];
  const rows: Tool[][] = [];
  for (let i = 0; i < tools.length; i += 2) rows.push(tools.slice(i, i + 2));

  return (
    <View className="gap-4">
      {rows.map((row, r) => (
        <View key={row.map((t) => t.key).join()} className="flex-row gap-4">
          {row.map((tool, c) => (
            <ToolCard key={tool.key} tool={tool} order={r * 2 + c} />
          ))}
          {row.length === 1 ? <View className="flex-1" /> : null}
        </View>
      ))}
    </View>
  );
}

function ToolCard({ tool, order }: { tool: Tool; order: number }) {
  const waiting = tool.badge > 0;
  return (
    <Animated.View style={{ flex: 1 }} entering={FadeInDown.duration(420).delay(120 + order * 70)}>
      <Pressable
        onPress={() => router.push(tool.href)}
        accessibilityRole="button"
        accessibilityLabel={`${tool.label}, ${tool.detail}`}
        className="gap-4 rounded-3xl border border-white/[0.06] p-4 active:opacity-80"
        style={waiting ? fx.glassGlow : fx.glass}
      >
        <View className="flex-row items-start justify-between">
          <View
            className="h-12 w-12 items-center justify-center rounded-2xl"
            style={{ backgroundColor: 'rgba(214,181,98,0.12)' }}
          >
            <Ionicons name={tool.icon} size={23} color={brand.gold} />
          </View>
          {waiting ? (
            <View className="min-w-6 items-center rounded-full bg-gold px-2 py-0.5">
              <Text className="text-[11px] font-extrabold text-ink">
                {tool.badge > 99 ? '99+' : tool.badge}
              </Text>
            </View>
          ) : (
            <Ionicons name="chevron-forward" size={16} color="rgba(255,255,255,0.3)" />
          )}
        </View>
        <View className="gap-0.5">
          <Text className="text-base font-extrabold text-white">{tool.label}</Text>
          <Text
            numberOfLines={1}
            className={waiting ? 'text-xs font-semibold text-gold' : 'text-xs text-white/55'}
          >
            {tool.detail}
          </Text>
        </View>
      </Pressable>
    </Animated.View>
  );
}

/** While on duty: back to the dimmed duty screen. */
function DutyScreenCard() {
  return (
    <Pressable
      onPress={() => router.push('/on-duty')}
      accessibilityRole="button"
      className="flex-row items-center gap-4 rounded-3xl border border-gold/40 p-4 active:opacity-80"
      style={fx.glass}
    >
      <Ionicons name="moon-outline" size={22} color={brand.gold} />
      <View className="flex-1">
        <Text className="text-base font-bold text-white">On-duty screen</Text>
        <Text className="text-xs text-white/60">
          Dimmed to save battery. Welfare checks appear here.
        </Text>
      </View>
      <Ionicons name="chevron-forward" size={18} color={brand.gold} />
    </Pressable>
  );
}
