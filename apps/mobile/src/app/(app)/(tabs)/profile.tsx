import { describeExpiry, expiryStatus, formatDate, todayIso } from '@deltaguard/shared';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  Text,
  View,
  Alert,
} from 'react-native';

import { usePreventScreenCapture } from 'expo-screen-capture';

import {
  Body,
  Button,
  Card,
  ErrorState,
  InfoRow,
  Notice,
  SectionTitle,
  Title,
} from '@/components/ui';
import { getOrCreateDeviceId } from '@/lib/device';
import { openGuide } from '@/lib/guide';
import { openLicenceScan, useMyDetails, useMyQualifications } from '@/lib/queries';
import { sendSentryTestError } from '@/lib/sentry';
import { useSession } from '@/lib/session';
import { countUnsent } from '@/lib/wipe';
import { brand, fx } from '@/lib/theme';

/**
 * Signing out deletes everything kept on the phone, including anything not
 * yet sent: say so first when there is something.
 */
function confirmTestError() {
  Alert.alert('Send a test error report?', 'Used to check that crash reports arrive.', [
    { text: 'Cancel', style: 'cancel' },
    {
      text: 'Send',
      onPress: () =>
        Alert.alert(
          sendSentryTestError() ? 'Test report sent' : 'Crash reports are off in this build',
        ),
    },
  ]);
}

async function confirmSignOut(userId: string, signOut: () => void) {
  const unsent = await countUnsent(userId).catch(() => 0);
  Alert.alert(
    'Sign out?',
    unsent > 0
      ? `${unsent} item${unsent === 1 ? ' has' : 's have'} not been sent yet (no connection). Signing out deletes ${unsent === 1 ? 'it' : 'them'} from this phone. Sign out only if you are sure.`
      : 'Your drafts and downloaded files are removed from this phone.',
    [
      { text: 'Cancel', style: 'cancel' },
      {
        text: unsent > 0 ? 'Delete and sign out' : 'Sign out',
        style: 'destructive',
        onPress: signOut,
      },
    ],
  );
}

export default function ProfileScreen() {
  // Personal data, photos or answers on screen: no screenshots or recording.
  usePreventScreenCapture('profile');
  const { state, signOut } = useSession();
  if (state.status !== 'ready') return null;
  return (
    <Profile
      userId={state.profile.id}
      fullName={state.profile.fullName}
      role={state.profile.role}
      email={state.email}
      onSignOut={() => void confirmSignOut(state.profile.id, () => void signOut())}
    />
  );
}

function Profile({
  userId,
  fullName,
  role,
  email,
  onSignOut,
}: {
  userId: string;
  fullName: string | null;
  role: string;
  email: string | undefined;
  onSignOut: () => void;
}) {
  const details = useMyDetails(userId);
  const qualifications = useMyQualifications(userId);
  const [deviceId, setDeviceId] = useState<string | null>(null);

  useEffect(() => {
    void getOrCreateDeviceId().then(setDeviceId);
  }, []);

  const refreshing = details.isRefetching || qualifications.isRefetching;

  return (
    <ScrollView
      className="flex-1"
      style={fx.screen}
      contentContainerClassName="gap-4 p-5 pb-10"
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={() => {
            void details.refetch();
            void qualifications.refetch();
          }}
          tintColor={brand.gold}
          colors={[brand.gold]}
        />
      }
    >
      <View className="gap-1">
        <Title>{fullName ?? 'Your profile'}</Title>
        <Text className="text-sm capitalize text-gold">{role}</Text>
        {email ? <Text className="text-sm text-white/60">{email}</Text> : null}
      </View>

      <SectionTitle>My details</SectionTitle>
      {details.isPending ? (
        <ActivityIndicator color={brand.gold} />
      ) : details.isError ? (
        <ErrorState
          message="Couldn't load your details."
          onRetry={() => void details.refetch()}
          error={details.error}
        />
      ) : (
        <Card>
          <InfoRow label="Employee number" value={details.data.employeeNumber ?? '—'} />
          <InfoRow label="Phone" value={details.data.phone ?? '—'} />
          <InfoRow label="Date hired" value={formatDate(details.data.dateHired)} />
          <InfoRow label="Home address" value={details.data.address ?? '—'} />
          <InfoRow
            label="Emergency contact"
            value={
              details.data.emergencyContact
                ? `${details.data.emergencyContact.name}${
                    details.data.emergencyContact.relationship
                      ? ` (${details.data.emergencyContact.relationship})`
                      : ''
                  }\n${details.data.emergencyContact.phone}`
                : '—'
            }
          />
          <Text className="text-xs text-white/40">
            Something wrong? Ask an administrator to update it.
          </Text>
        </Card>
      )}

      <SectionTitle>Licences and qualifications</SectionTitle>
      {qualifications.isPending ? (
        <ActivityIndicator color={brand.gold} />
      ) : qualifications.isError ? (
        <ErrorState
          message="Couldn't load your qualifications."
          onRetry={() => void qualifications.refetch()}
          error={qualifications.error}
        />
      ) : qualifications.data.length === 0 ? (
        <Body>No licences or certificates recorded yet.</Body>
      ) : (
        <Qualifications items={qualifications.data} />
      )}

      <SectionTitle>This phone</SectionTitle>
      {/* Holding it for 3 s sends a test crash report (to check Sentry works). */}
      <Pressable delayLongPress={3000} onLongPress={confirmTestError}>
        <Card>
          {/* Shown so an admin can confirm which phone is registered. */}
          <InfoRow label="Device ID" value={deviceId ? `${deviceId.slice(0, 8)}…` : '…'} />
        </Card>
      </Pressable>

      <SectionTitle>Help</SectionTitle>
      <Pressable
        onPress={openGuide}
        accessibilityRole="button"
        className="flex-row items-center gap-4 rounded-3xl border border-white/[0.06] p-4 active:opacity-80"
        style={fx.glass}
      >
        <View
          className="h-11 w-11 items-center justify-center rounded-2xl"
          style={{ backgroundColor: 'rgba(214,181,98,0.12)' }}
        >
          <Ionicons name="compass-outline" size={22} color={brand.gold} />
        </View>
        <View className="flex-1">
          <Text className="text-base font-bold text-white">App guide</Text>
          <Text className="text-xs text-white/60">A quick tour of what the app does</Text>
        </View>
        <Ionicons name="chevron-forward" size={18} color={brand.gold} />
      </Pressable>

      <Button title="Sign out" variant="secondary" onPress={onSignOut} />
    </ScrollView>
  );
}

type Qualification = {
  id: string;
  type: string;
  license_number: string | null;
  issued_on: string | null;
  expires_on: string | null;
  document_path: string | null;
};

function Qualifications({ items }: { items: Qualification[] }) {
  const today = todayIso();
  const [scanError, setScanError] = useState<string | null>(null);
  const [opening, setOpening] = useState<string | null>(null);

  const needsAttention = items.filter((q) => {
    const kind = expiryStatus(q.expires_on, today).kind;
    return kind === 'expired' || kind === 'expiring';
  }).length;

  return (
    <View className="gap-3">
      {needsAttention > 0 ? (
        <Notice tone="info">
          {needsAttention === 1
            ? '1 licence needs renewing soon. Tell your supervisor once it is renewed.'
            : `${needsAttention} licences need renewing soon. Tell your supervisor once they are renewed.`}
        </Notice>
      ) : null}

      {items.map((q) => {
        const status = expiryStatus(q.expires_on, today);
        const expired = status.kind === 'expired';
        const expiring = status.kind === 'expiring';
        return (
          <Card key={q.id} tone={expired ? 'danger' : expiring ? 'warn' : 'default'}>
            <View className="flex-row items-start justify-between gap-3">
              <Text className="flex-1 text-base font-bold text-white">{q.type}</Text>
              {expired || expiring ? (
                <View
                  className={`flex-row items-center gap-1 rounded-full px-2.5 py-1 ${
                    expired ? 'bg-red-500/20' : 'bg-gold'
                  }`}
                >
                  <Ionicons
                    name={expired ? 'close-circle' : 'warning'}
                    size={12}
                    color={expired ? '#fca5a5' : brand.ink}
                  />
                  <Text className={`text-xs font-bold ${expired ? 'text-red-200' : 'text-ink'}`}>
                    {expired ? 'Expired' : 'Expiring soon'}
                  </Text>
                </View>
              ) : null}
            </View>

            {q.license_number ? <InfoRow label="Licence number" value={q.license_number} /> : null}
            <View className="flex-row gap-6">
              <InfoRow label="Issued" value={formatDate(q.issued_on)} />
              <InfoRow label="Expires" value={formatDate(q.expires_on)} />
            </View>
            <Text
              className={`text-sm font-semibold ${
                expired ? 'text-red-300' : expiring ? 'text-gold' : 'text-white/60'
              }`}
            >
              {describeExpiry(status)}
            </Text>

            {q.document_path ? (
              <Pressable
                accessibilityRole="button"
                disabled={opening !== null}
                onPress={async () => {
                  setScanError(null);
                  setOpening(q.id);
                  const error = await openLicenceScan(q.document_path!);
                  setOpening(null);
                  if (error) setScanError(error);
                }}
                className="flex-row items-center gap-2 self-start py-1 active:opacity-70"
              >
                <Ionicons name="document-attach-outline" size={16} color={brand.gold} />
                <Text className="text-sm font-semibold text-gold">
                  {opening === q.id ? 'Opening…' : 'View scan'}
                </Text>
              </Pressable>
            ) : null}
          </Card>
        );
      })}

      {scanError ? <Notice tone="error">{scanError}</Notice> : null}
    </View>
  );
}
