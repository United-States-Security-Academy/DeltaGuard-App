import { forgotPasswordSchema } from '@deltaguard/shared';
import Ionicons from '@expo/vector-icons/Ionicons';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { FormScrollView } from '@/components/keyboard';
import { BackButton, Body, Button, Input, Notice, Title } from '@/components/ui';
import { requestPasswordReset } from '@/lib/password-reset';
import { brand, fx } from '@/lib/theme';

/** Seconds before "Send again" works: Supabase refuses repeats sooner anyway. */
const RESEND_AFTER = 60;

// "Forgot password?" on the sign-in screen. The email link opens a web page
// first ("open the app"), then set-password in this app, which also needs
// this phone to be the officer's registered phone to get in.
export default function ForgotPasswordScreen() {
  const params = useLocalSearchParams<{ email?: string }>();
  const [email, setEmail] = useState(typeof params.email === 'string' ? params.email : '');
  const [error, setError] = useState<string | undefined>();
  const [formError, setFormError] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [wait, setWait] = useState(0);

  useEffect(() => {
    if (wait <= 0) return;
    const timer = setTimeout(() => setWait((s) => s - 1), 1000);
    return () => clearTimeout(timer);
  }, [wait]);

  async function onSubmit() {
    setFormError(null);
    const parsed = forgotPasswordSchema.safeParse({ email });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Enter a valid email');
      return;
    }
    setError(undefined);
    setBusy(true);
    const result = await requestPasswordReset(parsed.data.email);
    setBusy(false);
    if (!result.ok) {
      setFormError(result.message);
      return;
    }
    setSent(result.message);
    setWait(RESEND_AFTER);
  }

  function goBack() {
    if (router.canGoBack()) router.back();
    else router.replace('/sign-in');
  }

  return (
    <SafeAreaView className="flex-1" style={fx.screen}>
      <FormScrollView contentContainerClassName="flex-grow gap-6 px-6 pb-8 pt-2">
        <View className="flex-row items-center">
          <BackButton onPress={goBack} />
        </View>

        <View className="items-center gap-4 pt-2">
          <View className="h-20 w-20 items-center justify-center rounded-full border border-gold/30 bg-navy">
            <Ionicons
              name={sent ? 'mail-open-outline' : 'key-outline'}
              size={34}
              color={brand.gold}
            />
          </View>
          <Title>{sent ? 'Check your email' : 'Forgot your password?'}</Title>
          <Text className="px-2 text-center text-base leading-6 text-white/65">
            {sent
              ? sent
              : 'Enter the email you sign in with. We’ll send you a link to choose a new password.'}
          </Text>
        </View>

        {sent ? (
          <View className="gap-4">
            <View className="gap-3 rounded-[28px] border border-white/10 bg-navy p-5">
              <Step n={1} text="Open the email on this phone." />
              <Step n={2} text="Tap “Choose a new password”." />
              <Step
                n={3}
                text="Choose “Officers: open the DeltaGuard app”, then set your password."
              />
            </View>
            <Body>
              The link works once and expires soon. You can only sign in on your registered phone.
            </Body>
            <Button title="Back to sign in" onPress={() => router.replace('/sign-in')} />
            <Button
              title={wait > 0 ? `Send again in ${wait} s` : 'Send again'}
              variant="secondary"
              disabled={wait > 0}
              loading={busy}
              onPress={onSubmit}
            />
          </View>
        ) : (
          <View className="gap-4">
            <Input
              label="Email"
              placeholder="Your work email"
              value={email}
              onChangeText={setEmail}
              autoCapitalize="none"
              autoComplete="email"
              keyboardType="email-address"
              textContentType="username"
              returnKeyType="send"
              onSubmitEditing={onSubmit}
              error={error}
            />
            <Button title="Send reset link" onPress={onSubmit} loading={busy} />
          </View>
        )}

        {formError ? <Notice tone="error">{formError}</Notice> : null}
      </FormScrollView>
    </SafeAreaView>
  );
}

function Step({ n, text }: { n: number; text: string }) {
  return (
    <View className="flex-row items-start gap-3">
      <View className="h-7 w-7 items-center justify-center rounded-full bg-gold/15">
        <Text className="text-sm font-bold text-gold">{n}</Text>
      </View>
      <Text className="flex-1 text-base leading-6 text-white/80">{text}</Text>
    </View>
  );
}
