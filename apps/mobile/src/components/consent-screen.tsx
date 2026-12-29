import { CONSENT_POINTS, EMERGENCY_NOTICE } from '@deltaguard/shared';
import Ionicons from '@expo/vector-icons/Ionicons';
import type { ComponentProps } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { LegalLinks } from '@/components/legal-links';
import { Body, Button, Card, Notice, Title } from '@/components/ui';
import { brand, fx } from '@/lib/theme';

const ICONS: Record<
  (typeof CONSENT_POINTS)[number]['key'],
  ComponentProps<typeof Ionicons>['name']
> = {
  privacy: 'shield-checkmark-outline',
  location: 'location-outline',
  photos: 'camera-outline',
  ai: 'sparkles-outline',
};

/**
 * Shown before the app opens, until the person agrees to the current version
 * (lib/consent.ts). Nothing is collected before that: the signed-in app isn't
 * running yet.
 */
export function ConsentScreen({
  onAgree,
  onSignOut,
}: {
  onAgree: () => void;
  onSignOut: () => void;
}) {
  return (
    <SafeAreaView className="flex-1" style={fx.screen}>
      <ScrollView contentContainerClassName="gap-4 px-6 pb-8 pt-6">
        <Title>Your privacy</Title>
        <Body>Please read how DeltaGuard uses your information before you continue.</Body>
        {CONSENT_POINTS.map((p) => (
          <Card key={p.key}>
            <View className="flex-row items-center gap-3">
              <Ionicons name={ICONS[p.key]} size={22} color={brand.gold} />
              <Text className="text-base font-bold text-white">{p.title}</Text>
            </View>
            <Text className="text-sm leading-5 text-white/80">{p.text}</Text>
          </Card>
        ))}
        <Notice tone="error">{`${EMERGENCY_NOTICE} In an emergency, call 911 yourself.`}</Notice>
        <LegalLinks />
        <Text className="text-center text-xs leading-4 text-white/60">
          By tapping “I agree” you accept the privacy policy and the terms of use, including the use
          of location, photos and AI described above.
        </Text>
        <Button title="I agree" onPress={onAgree} />
        <Button title="Sign out" variant="secondary" onPress={onSignOut} />
      </ScrollView>
    </SafeAreaView>
  );
}
