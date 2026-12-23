import type { ComponentProps } from 'react';
import { cssInterop } from 'nativewind';
import {
  KeyboardAvoidingView as KCAvoidingView,
  KeyboardAwareScrollView,
  useReanimatedKeyboardAnimation,
} from 'react-native-keyboard-controller';
import Reanimated, { useAnimatedStyle } from 'react-native-reanimated';

// Keyboard handling for every screen with text fields.
//
// Android apps are edge-to-edge: the window no longer resizes for the
// keyboard, so React Native's KeyboardAvoidingView without a `behavior` leaves
// fields under it. react-native-keyboard-controller (KeyboardProvider in the
// root layout) follows the keyboard on both platforms, including inside
// <Modal> (it watches modal windows on Android).
//
//  - FormScrollView: forms. Scrolls the focused field (and its caret) into
//    view above the keyboard.
//  - KeyboardAvoidingView: fixed layouts such as a sheet; `automaticOffset`
//    accounts for headers and modals.
//  - KeyboardSpacer: the chat composer. Grows by exactly the keyboard's height,
//    so it needs no measuring, but only works at the very bottom of the window.

// Let NativeWind classes work on the library's components.
cssInterop(KeyboardAwareScrollView, {
  className: 'style',
  contentContainerClassName: 'contentContainerStyle',
});
cssInterop(KCAvoidingView, { className: 'style' });

/** Gap kept between the keyboard and the focused field. */
const FIELD_GAP = 32;

export function FormScrollView(props: ComponentProps<typeof KeyboardAwareScrollView>) {
  return (
    <KeyboardAwareScrollView
      bottomOffset={FIELD_GAP}
      keyboardShouldPersistTaps="handled"
      {...props}
    />
  );
}

export function KeyboardAvoidingView(props: ComponentProps<typeof KCAvoidingView>) {
  return <KCAvoidingView behavior="padding" automaticOffset {...props} />;
}

/**
 * A space as tall as the keyboard, following it as it opens and closes. Put it
 * last in a screen that reaches the bottom of the window (an open chat, where
 * the tab bar is hidden): what is above it then sits right on the keyboard.
 * KeyboardAvoidingView works out the same thing from where the view is in the
 * window, and on Android edge-to-edge phones that came out too small and left
 * the chat composer under the keyboard.
 */
export function KeyboardSpacer() {
  const { height } = useReanimatedKeyboardAnimation();
  // `height` is the keyboard's offset: 0 when closed, minus its height when open.
  const style = useAnimatedStyle(() => ({ height: Math.max(0, -height.get()) }));
  return <Reanimated.View style={style} />;
}
