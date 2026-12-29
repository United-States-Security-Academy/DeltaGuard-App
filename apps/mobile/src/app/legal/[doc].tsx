import { LEGAL_DOCUMENTS } from '@deltaguard/shared';
import { router, useLocalSearchParams } from 'expo-router';
import { ScrollView, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Markdown } from '@/components/markdown';
import { BackButton, Title } from '@/components/ui';
import { fx } from '@/lib/theme';

/** The privacy policy or the terms: readable signed in or out. */
export default function LegalScreen() {
  const { doc } = useLocalSearchParams<{ doc?: string }>();
  const { title, body } = LEGAL_DOCUMENTS[doc === 'terms' ? 'terms' : 'privacy'];
  return (
    <SafeAreaView className="flex-1" style={fx.screen}>
      <View className="flex-row px-6 pt-2">
        <BackButton onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))} />
      </View>
      <ScrollView contentContainerClassName="gap-5 px-6 pb-12 pt-4">
        <Title>{title}</Title>
        <Markdown source={body} />
      </ScrollView>
    </SafeAreaView>
  );
}
