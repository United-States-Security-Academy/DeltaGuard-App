import type { UserRole } from '@deltaguard/shared';
import Ionicons from '@expo/vector-icons/Ionicons';
import type { Tabs } from 'expo-router';
import { type ComponentProps, useState } from 'react';
import { type LayoutChangeEvent, Pressable, Text, View } from 'react-native';
import Animated, { cubicBezier } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { canSeeTab, type TabName } from '@/lib/tabs';
import { brand, fx, TAB_BAR_PILL_HEIGHT } from '@/lib/theme';

// The floating tab bar: a navy pill resting above the bottom edge. The active
// tab sits in an ink pill sunk into the bar, which glides to the tab you tap
// (a Reanimated CSS transition with a slight overshoot); the tab's icon rises
// and swells a little and turns gold.

type IconName = ComponentProps<typeof Ionicons>['name'];
type TabBarProps = Parameters<NonNullable<ComponentProps<typeof Tabs>['tabBar']>>[0];

/** The tabs in the bar, in order. Everything else lives on Home. */
export const TAB_ITEMS: { name: TabName; title: string; icon: IconName; active: IconName }[] = [
  { name: 'index', title: 'Home', icon: 'home-outline', active: 'home' },
  { name: 'shifts', title: 'Shifts', icon: 'calendar-outline', active: 'calendar' },
  { name: 'messages', title: 'Messages', icon: 'chatbubbles-outline', active: 'chatbubbles' },
  { name: 'profile', title: 'Profile', icon: 'person-circle-outline', active: 'person-circle' },
];

/** Inner padding of the pill around the tabs (the active pill's inset). */
const INSET = 6;
/**
 * The glide: quick, with a small overshoot so it feels like it settles into place.
 * Must be built with cubicBezier(): Reanimated only accepts its predefined names
 * ('ease', 'linear'...) as strings and throws on anything else, which crashed the
 * app on open (a plain 'cubic-bezier(...)' string passes the type check).
 */
const GLIDE = cubicBezier(0.34, 1.4, 0.64, 1);
const INACTIVE = 'rgba(255,255,255,0.86)';

export function FloatingTabBar({
  state,
  descriptors,
  emitter,
  navigateToTab,
  role,
}: TabBarProps & { role: UserRole }) {
  const insets = useSafeAreaInsets();
  const [width, setWidth] = useState(0);

  const items = TAB_ITEMS.filter((t) => canSeeTab(t.name, role))
    .map((item) => ({ item, route: state.routes.find((r) => r.name === item.name) }))
    .filter((x): x is { item: (typeof TAB_ITEMS)[number]; route: NonNullable<typeof x.route> } =>
      Boolean(x.route),
    );
  const focusedName = state.routes[state.index]?.name;
  const activeIndex = Math.max(
    0,
    items.findIndex((x) => x.item.name === focusedName),
  );
  const itemWidth = width > 0 ? (width - INSET * 2) / items.length : 0;

  const onLayout = (e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width);

  return (
    <View
      // The page colour behind the pill, so it appears to float above the screen.
      style={{
        backgroundColor: brand.ink,
        paddingHorizontal: 16,
        paddingTop: 6,
        paddingBottom: Math.max(insets.bottom, 10) + 4,
      }}
    >
      <View
        onLayout={onLayout}
        accessibilityRole="tablist"
        className="flex-row rounded-full"
        style={[fx.tabBar, { height: TAB_BAR_PILL_HEIGHT, padding: INSET }]}
      >
        {itemWidth > 0 ? (
          <Animated.View
            pointerEvents="none"
            style={[
              fx.tabBarActive,
              {
                position: 'absolute',
                top: INSET,
                bottom: INSET,
                left: INSET,
                width: itemWidth,
                borderRadius: 999,
                transform: [{ translateX: activeIndex * itemWidth }],
                transitionProperty: 'transform',
                transitionDuration: 420,
                transitionTimingFunction: GLIDE,
              },
            ]}
          />
        ) : null}

        {items.map(({ item, route }, i) => {
          const focused = i === activeIndex;
          const { options } = descriptors[route.key]!;
          const badge = options.tabBarBadge;
          const onPress = () => {
            const event = emitter.emit({
              type: 'tabPress',
              target: route.key,
              canPreventDefault: true,
            });
            if (!focused && !event.defaultPrevented) navigateToTab(route.key);
          };
          const onLongPress = () => emitter.emit({ type: 'tabLongPress', target: route.key });

          return (
            <Pressable
              key={route.key}
              onPress={onPress}
              onLongPress={onLongPress}
              accessibilityRole="tab"
              accessibilityState={{ selected: focused }}
              accessibilityLabel={badge ? `${item.title}, ${String(badge)} unread` : item.title}
              className="flex-1 items-center justify-center active:opacity-70"
            >
              <Animated.View
                style={{
                  alignItems: 'center',
                  gap: 3,
                  transform: [{ translateY: focused ? -1 : 0 }, { scale: focused ? 1.06 : 1 }],
                  transitionProperty: 'transform',
                  transitionDuration: 320,
                  transitionTimingFunction: GLIDE,
                }}
              >
                <View>
                  <Ionicons
                    name={focused ? item.active : item.icon}
                    size={23}
                    color={focused ? brand.gold : INACTIVE}
                  />
                  {badge !== undefined ? (
                    <View
                      className="absolute -right-3 -top-1.5 min-w-[18px] items-center rounded-full px-1"
                      style={{
                        backgroundColor: brand.gold,
                        borderWidth: 2,
                        borderColor: brand.navy,
                      }}
                    >
                      <Text className="text-[10px] font-extrabold text-ink">{String(badge)}</Text>
                    </View>
                  ) : null}
                </View>
                <Text
                  numberOfLines={1}
                  className="text-[11px] font-bold"
                  style={{ color: focused ? brand.gold : INACTIVE }}
                >
                  {item.title}
                </Text>
              </Animated.View>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}
