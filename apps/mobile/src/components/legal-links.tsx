import { router } from 'expo-router';
import { Pressable, Text, View } from 'react-native';

/** Privacy policy and terms (app/legal/[doc].tsx). Work signed in or out, and offline. */
export function LegalLinks() {
  return (
    <View className="flex-row items-center justify-center gap-3">
      <LegalLink title="Privacy policy" doc="privacy" />
      <Text className="text-sm text-white/40">·</Text>
      <LegalLink title="Terms of use" doc="terms" />
    </View>
  );
}

function LegalLink({ title, doc }: { title: string; doc: 'privacy' | 'terms' }) {
  return (
    <Pressable
      accessibilityRole="link"
      hitSlop={12}
      className="active:opacity-60"
      onPress={() => router.push({ pathname: '/legal/[doc]', params: { doc } })}
    >
      <Text className="text-sm font-semibold text-gold underline">{title}</Text>
    </Pressable>
  );
}
