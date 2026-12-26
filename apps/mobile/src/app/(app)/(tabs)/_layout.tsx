import type { UserRole } from '@deltaguard/shared';
import { Tabs, usePathname } from 'expo-router';

import { headerOptions, topLevelHeader } from '@/components/header';
import { FloatingTabBar, TAB_ITEMS } from '@/components/tab-bar';
import { useUnreadMessageTotal } from '@/lib/messaging';
import { useSession } from '@/lib/session';
import { canSeeTab, isChatThread } from '@/lib/tabs';
import { fx } from '@/lib/theme';

// Only real tabs live here: Home, Shifts, Messages, Profile. Everything else
// (Sites, Reports, Forms, Training, Alerts) opens from Home as a stack screen
// in (app)/_layout: since SDK 58, Expo Router sends a focused tab that is
// hidden (href: null) straight back to the first tab.
export default function TabsLayout() {
  const { state } = useSession();
  if (state.status !== 'ready') return null;
  return <SignedInTabs userId={state.profile.id} role={state.profile.role} />;
}

function SignedInTabs({ userId, role }: { userId: string; role: UserRole }) {
  const unreadMessages = useUnreadMessageTotal(userId);
  // In an open chat the tab bar is hidden: the screen then reaches the bottom
  // of the window and the composer sits directly on the keyboard.
  const inChat = isChatThread(usePathname());

  return (
    <Tabs
      tabBar={(props) => (inChat ? null : <FloatingTabBar {...props} role={role} />)}
      screenOptions={{
        ...headerOptions,
        ...topLevelHeader,
        headerShown: true,
        sceneStyle: fx.backdrop,
      }}
    >
      {TAB_ITEMS.map((tab) => (
        <Tabs.Screen
          key={tab.name}
          name={tab.name}
          options={{
            title: tab.title,
            // Shifts and Messages have their own stacks with their own headers.
            ...(tab.name === 'shifts' || tab.name === 'messages' ? { headerShown: false } : {}),
            ...(tab.name === 'messages' && unreadMessages > 0
              ? { tabBarBadge: unreadMessages > 99 ? '99+' : unreadMessages }
              : {}),
            // href: null hides the tab for roles that don't use it (and the
            // router sends them back to Home if they reach it by URL).
            ...(canSeeTab(tab.name, role) ? {} : { href: null }),
          }}
        />
      ))}
    </Tabs>
  );
}
