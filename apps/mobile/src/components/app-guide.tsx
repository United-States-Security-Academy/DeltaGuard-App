import type { UserRole } from '@deltaguard/shared';
import Ionicons from '@expo/vector-icons/Ionicons';
import { type ComponentProps, useEffect, useRef, useState } from 'react';
import {
  BackHandler,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Pressable,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import Animated, {
  Extrapolation,
  FadeIn,
  FadeOut,
  interpolate,
  interpolateColor,
  type SharedValue,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useSharedValue,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { closeGuide, useGuideOpen } from '@/lib/guide';
import { canSeeTab } from '@/lib/tabs';
import { brand, fx } from '@/lib/theme';

// The app guide: a swipeable tour of the app, one feature per slide, shown
// after each password sign-in (lib/guide.ts) and from Profile. "Skip" closes it
// at any time; "Next" moves on; the last slide's button is "Get started".
// Animations: each slide's picture and text glide in with the swipe (parallax
// on the scroll position), the picture breathes and its small icons float
// (Reanimated CSS animations), and the page dots stretch for the current page.

type IconName = ComponentProps<typeof Ionicons>['name'];

/** Accent colours for the pictures: gold, plus the red / green the app uses for SOS and status. */
const ACCENT = {
  gold: brand.gold,
  sky: '#7CB7FF',
  red: '#F0524F',
  green: '#3DD68C',
} as const;

type Slide = {
  key: string;
  icon: IconName;
  /** Small icons floating around the main one. */
  chips: [IconName, IconName, IconName];
  accent: string;
  eyebrow: string;
  title: string;
  body: string;
  /** Only for people who have this part of the app. */
  needs?: 'shifts' | 'reports';
};

function slidesFor(role: UserRole, firstName: string | undefined): Slide[] {
  const all: Slide[] = [
    {
      key: 'welcome',
      icon: 'shield-checkmark',
      chips: ['calendar', 'chatbubbles', 'document-text'],
      accent: ACCENT.gold,
      eyebrow: 'Welcome',
      title: firstName ? `Welcome to DeltaGuard, ${firstName}` : 'Welcome to DeltaGuard',
      body: 'Your shifts, reports and team in one secure app. Here’s a quick tour of what it does.',
    },
    {
      key: 'shifts',
      icon: 'calendar',
      chips: ['checkmark-circle', 'time', 'notifications'],
      accent: ACCENT.gold,
      eyebrow: 'Shifts',
      title: 'Know where you’re needed',
      body: 'See your upcoming shifts in the Shifts tab and tap Acknowledge so your supervisor knows you’ve seen them.',
      needs: 'shifts',
    },
    {
      key: 'clock',
      icon: 'location',
      chips: ['finger-print', 'navigate', 'checkmark-circle'],
      accent: ACCENT.green,
      eyebrow: 'Clock in and out',
      title: 'Clock in when you arrive',
      body: 'Clock in from Home once you’re on site. Your location is checked only at clock-in and clock-out, never in the background.',
      needs: 'shifts',
    },
    {
      key: 'post-orders',
      icon: 'reader',
      chips: ['checkmark-done', 'swap-horizontal', 'create'],
      accent: ACCENT.gold,
      eyebrow: 'Post orders and handover',
      title: 'Read the site’s orders',
      body: 'Read and acknowledge the post orders before your first clock-in. At clock-out, leave a handover note for the next officer.',
      needs: 'shifts',
    },
    {
      key: 'reports',
      icon: 'document-text',
      chips: ['camera', 'cloud-upload', 'list'],
      accent: ACCENT.gold,
      eyebrow: 'Reports',
      title: 'Report what happens',
      body: 'Log your shift’s activity and file incident reports with photos from Home. No signal? They’re sent as soon as you’re back online.',
      needs: 'reports',
    },
    {
      key: 'messages',
      icon: 'chatbubbles',
      chips: ['people', 'image', 'checkmark-done'],
      accent: ACCENT.sky,
      eyebrow: 'Messages',
      title: 'Stay in touch',
      body: 'Message your supervisor and your site team from the Messages tab, with photos when you need them.',
    },
    {
      key: 'sos',
      icon: 'warning',
      chips: ['hand-left', 'location', 'call'],
      accent: ACCENT.red,
      eyebrow: 'SOS',
      title: 'Help in an emergency',
      body: 'Hold the red SOS button for 2 seconds. You have 5 seconds to cancel, then supervisors are alerted with your location.',
    },
    {
      key: 'welfare',
      icon: 'heart',
      chips: ['happy', 'notifications', 'shield-checkmark'],
      accent: ACCENT.green,
      eyebrow: 'Welfare checks',
      title: 'We check you’re OK',
      body: 'While you’re on duty the app asks now and then if you’re OK. Answer it: if you don’t, your supervisor is alerted.',
      needs: 'shifts',
    },
    {
      key: 'tools',
      icon: 'apps',
      chips: ['clipboard', 'school', 'location'],
      accent: ACCENT.gold,
      eyebrow: 'Home',
      title: 'Everything else is on Home',
      body: 'Sites, forms to fill in, training and your alerts are on the Home screen, with a badge when something needs you.',
    },
    {
      key: 'done',
      icon: 'rocket',
      chips: ['star', 'checkmark-circle', 'shield-checkmark'],
      accent: ACCENT.gold,
      eyebrow: 'All set',
      title: 'You’re ready',
      body: 'You can open this guide again any time from your Profile.',
    },
  ];
  return all.filter((s) => !s.needs || canSeeTab(s.needs, role));
}

/** Renders the guide while it is open (lib/guide.ts). */
export function AppGuide({ role, fullName }: { role: UserRole; fullName: string | null }) {
  const open = useGuideOpen();
  if (!open) return null;
  return <Guide role={role} firstName={fullName?.trim().split(/\s+/)[0]} />;
}

function Guide({ role, firstName }: { role: UserRole; firstName: string | undefined }) {
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [slides] = useState(() => slidesFor(role, firstName));
  const [page, setPage] = useState(0);
  const scrollRef = useRef<Animated.ScrollView>(null);
  const scrollX = useSharedValue(0);
  const last = page === slides.length - 1;

  const onScroll = useAnimatedScrollHandler({
    onScroll: (e) => {
      scrollX.set(e.contentOffset.x);
    },
  });

  // Android's back button closes the guide, like Skip.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      closeGuide();
      return true;
    });
    return () => sub.remove();
  }, []);

  const goTo = (index: number) => {
    scrollRef.current?.scrollTo({ x: index * width, animated: true });
    setPage(index);
  };
  const onMomentumEnd = (e: NativeSyntheticEvent<NativeScrollEvent>) =>
    setPage(Math.round(e.nativeEvent.contentOffset.x / width));

  return (
    <Animated.View
      entering={FadeIn.duration(260)}
      exiting={FadeOut.duration(220)}
      // Full-screen overlay above the app.
      style={{
        position: 'absolute',
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        backgroundColor: brand.ink,
        paddingTop: insets.top,
        paddingBottom: insets.bottom,
      }}
      accessibilityViewIsModal
    >
      {/* Top bar: step counter and Skip. */}
      <View className="h-14 flex-row items-center justify-between px-5">
        <Text className="text-xs font-bold uppercase tracking-[2px] text-white/50">
          {page + 1} of {slides.length}
        </Text>
        {last ? null : (
          <Pressable
            onPress={closeGuide}
            accessibilityRole="button"
            accessibilityLabel="Skip the guide"
            hitSlop={10}
            className="flex-row items-center gap-1 rounded-full px-4 py-2 active:opacity-70"
            style={{ backgroundColor: 'rgba(255,255,255,0.08)' }}
          >
            <Text className="text-sm font-bold text-white">Skip</Text>
            <Ionicons name="play-skip-forward" size={14} color={brand.white} />
          </Pressable>
        )}
      </View>

      <Animated.ScrollView
        ref={scrollRef}
        horizontal
        pagingEnabled
        bounces={false}
        showsHorizontalScrollIndicator={false}
        onScroll={onScroll}
        scrollEventThrottle={16}
        onMomentumScrollEnd={onMomentumEnd}
        style={{ flex: 1 }}
      >
        {slides.map((slide, i) => (
          <SlideView key={slide.key} slide={slide} index={i} width={width} scrollX={scrollX} />
        ))}
      </Animated.ScrollView>

      {/* Bottom: page dots and the main button. */}
      <View className="gap-6 px-6 pb-4 pt-2">
        <View className="flex-row items-center justify-center gap-2">
          {slides.map((slide, i) => (
            <Dot key={slide.key} index={i} width={width} scrollX={scrollX} />
          ))}
        </View>
        <View className="flex-row items-center gap-3">
          {page > 0 ? (
            <Pressable
              onPress={() => goTo(page - 1)}
              accessibilityRole="button"
              accessibilityLabel="Previous"
              className="h-14 w-14 items-center justify-center rounded-full active:opacity-70"
              style={{ backgroundColor: 'rgba(255,255,255,0.08)' }}
            >
              <Ionicons name="arrow-back" size={22} color={brand.white} />
            </Pressable>
          ) : null}
          <Pressable
            onPress={() => (last ? closeGuide() : goTo(page + 1))}
            accessibilityRole="button"
            className="h-14 flex-1 flex-row items-center justify-center gap-2 rounded-full active:opacity-80"
            style={fx.gold}
          >
            <Text className="text-base font-extrabold text-ink">
              {last ? 'Get started' : 'Next'}
            </Text>
            <Ionicons name={last ? 'checkmark' : 'arrow-forward'} size={20} color={brand.ink} />
          </Pressable>
        </View>
      </View>
    </Animated.View>
  );
}

/** One slide: the picture and text glide with the swipe (parallax) and fade at the edges. */
function SlideView({
  slide,
  index,
  width,
  scrollX,
}: {
  slide: Slide;
  index: number;
  width: number;
  scrollX: SharedValue<number>;
}) {
  const range = [(index - 1) * width, index * width, (index + 1) * width];

  const pictureStyle = useAnimatedStyle(() => {
    const x = scrollX.get();
    return {
      opacity: interpolate(x, range, [0, 1, 0], Extrapolation.CLAMP),
      transform: [
        { translateX: interpolate(x, range, [width * 0.35, 0, -width * 0.35]) },
        { scale: interpolate(x, range, [0.6, 1, 0.6], Extrapolation.CLAMP) },
        { rotate: `${interpolate(x, range, [-12, 0, 12], Extrapolation.CLAMP)}deg` },
      ],
    };
  });
  const titleStyle = useAnimatedStyle(() => {
    const x = scrollX.get();
    return {
      opacity: interpolate(x, range, [0, 1, 0], Extrapolation.CLAMP),
      transform: [{ translateX: interpolate(x, range, [width * 0.5, 0, -width * 0.5]) }],
    };
  });
  const bodyStyle = useAnimatedStyle(() => {
    const x = scrollX.get();
    return {
      opacity: interpolate(x, range, [0, 1, 0], Extrapolation.CLAMP),
      transform: [{ translateX: interpolate(x, range, [width * 0.8, 0, -width * 0.8]) }],
    };
  });

  return (
    <View style={{ width }} className="flex-1 px-8">
      <View className="flex-1 items-center justify-center">
        <Animated.View style={pictureStyle}>
          <Picture slide={slide} />
        </Animated.View>
      </View>
      <View className="gap-3 pb-4" style={{ minHeight: 190 }}>
        <Animated.Text
          style={[
            titleStyle,
            {
              color: slide.accent,
              fontSize: 12,
              fontWeight: '800',
              letterSpacing: 3,
              textTransform: 'uppercase',
            },
          ]}
        >
          {slide.eyebrow}
        </Animated.Text>
        <Animated.Text
          style={[
            titleStyle,
            { color: brand.white, fontSize: 30, lineHeight: 36, fontWeight: '800' },
          ]}
        >
          {slide.title}
        </Animated.Text>
        <Animated.Text
          style={[bodyStyle, { color: 'rgba(255,255,255,0.7)', fontSize: 16, lineHeight: 24 }]}
        >
          {slide.body}
        </Animated.Text>
      </View>
    </View>
  );
}

const RING = 250;

/** Rings of the accent colour around a solid core, with three small icons floating round it. */
function Picture({ slide }: { slide: Slide }) {
  const a = slide.accent;
  const tint = (alpha: number) =>
    `${a}${Math.round(alpha * 255)
      .toString(16)
      .padStart(2, '0')}`;
  return (
    <View style={{ width: RING, height: RING }} className="items-center justify-center">
      {/* Slowly turning dashed outer ring. */}
      <Animated.View
        style={{
          position: 'absolute',
          width: RING,
          height: RING,
          borderRadius: RING / 2,
          borderWidth: 1.5,
          borderStyle: 'dashed',
          borderColor: tint(0.35),
          animationName: {
            from: { transform: [{ rotate: '0deg' }] },
            to: { transform: [{ rotate: '360deg' }] },
          },
          animationDuration: '24s',
          animationIterationCount: 'infinite',
          animationTimingFunction: 'linear',
        }}
      />
      <View
        style={{
          position: 'absolute',
          width: RING * 0.74,
          height: RING * 0.74,
          borderRadius: RING,
          backgroundColor: tint(0.08),
          borderWidth: 1,
          borderColor: tint(0.18),
        }}
      />
      {/* The core breathes. */}
      <Animated.View
        style={{
          width: RING * 0.46,
          height: RING * 0.46,
          borderRadius: RING,
          backgroundColor: a,
          alignItems: 'center',
          justifyContent: 'center',
          boxShadow: `0px 0px 40px ${tint(0.45)}`,
          animationName: {
            from: { transform: [{ scale: 1 }] },
            to: { transform: [{ scale: 1.06 }] },
          },
          animationDuration: '1.8s',
          animationIterationCount: 'infinite',
          animationDirection: 'alternate',
          animationTimingFunction: 'ease-in-out',
        }}
      >
        <Ionicons name={slide.icon} size={52} color={brand.ink} />
      </Animated.View>
      <Chip icon={slide.chips[0]} accent={a} top={18} right={14} duration="2.6s" />
      <Chip icon={slide.chips[1]} accent={a} top={RING / 2 - 22} left={-6} duration="3.2s" />
      <Chip icon={slide.chips[2]} accent={a} bottom={20} right={26} duration="2.2s" />
    </View>
  );
}

function Chip({
  icon,
  accent,
  duration,
  ...position
}: {
  icon: IconName;
  accent: string;
  duration: string;
  top?: number;
  left?: number;
  right?: number;
  bottom?: number;
}) {
  return (
    <Animated.View
      style={{
        position: 'absolute',
        ...position,
        width: 46,
        height: 46,
        borderRadius: 23,
        backgroundColor: brand.navy,
        borderWidth: 1,
        borderColor: 'rgba(255,255,255,0.1)',
        alignItems: 'center',
        justifyContent: 'center',
        boxShadow: '0px 8px 18px rgba(0,0,0,0.45)',
        animationName: {
          from: { transform: [{ translateY: 0 }] },
          to: { transform: [{ translateY: -10 }] },
        },
        animationDuration: duration,
        animationIterationCount: 'infinite',
        animationDirection: 'alternate',
        animationTimingFunction: 'ease-in-out',
      }}
    >
      <Ionicons name={icon} size={20} color={accent} />
    </Animated.View>
  );
}

/** A page dot: stretches and turns gold for the current page. */
function Dot({
  index,
  width,
  scrollX,
}: {
  index: number;
  width: number;
  scrollX: SharedValue<number>;
}) {
  const style = useAnimatedStyle(() => {
    const x = scrollX.get();
    const range = [(index - 1) * width, index * width, (index + 1) * width];
    return {
      width: interpolate(x, range, [8, 28, 8], Extrapolation.CLAMP),
      backgroundColor: interpolateColor(x, range, [
        'rgba(255,255,255,0.22)',
        brand.gold,
        'rgba(255,255,255,0.22)',
      ]),
    };
  });
  return <Animated.View style={[style, { height: 8, borderRadius: 4 }]} />;
}
