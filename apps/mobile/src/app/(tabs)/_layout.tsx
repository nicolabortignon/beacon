import { tabBarBadgeOptions, useTheme, useToastBottomInset } from '@beacon/ui-native';
import { Tabs, useIsFocused } from 'expo-router';
import { useBottomTabBarHeight } from 'expo-router/js-tabs';
import type { ReactNode } from 'react';
import { Platform } from 'react-native';
import { Icon, type IconName } from '@/components/Icon';
import { useChatSession } from '@/lib/chat/useConversations';
import { useApi } from '@/lib/session';
import { useUnreadCounts, useUnreadCountsUpdates } from '@/lib/useUnreadCounts';

const TABS: { name: string; title: string; icon: IconName }[] = [
  { name: 'index', title: 'Home', icon: 'home' },
  { name: 'groups', title: 'Groups', icon: 'groups' },
  { name: 'chat', title: 'Chat', icon: 'chat' },
  { name: 'notifications', title: 'Notifications', icon: 'notifications' },
  { name: 'me', title: 'Me', icon: 'me' },
];

export default function TabsLayout() {
  const theme = useTheme();
  const api = useApi();
  // The tabs are there while signed in, so the unread counts are kept up to date here.
  useUnreadCountsUpdates(api);
  // Chat is kept up to date from here too, whether the Chat tab has been opened or not.
  useChatSession(api);
  const counts = useUnreadCounts();
  // The Chat tab counts conversations with unread messages.
  const unread: Readonly<Record<string, number>> = { notifications: counts?.notifications ?? 0, chat: counts?.chat ?? 0 };
  const { colors } = theme;
  // Labels under 14px are Geist Mono; labels next to icons use Medium (500).
  const { fontFamily, fontWeight, fontSize } = theme.textStyle('metaStrong');
  return (
    <Tabs
      screenLayout={({ children }) => <TabScreen>{children}</TabScreen>}
      screenOptions={{
        headerShown: false,
        // Selection is neutral (grey), never accent blue; the filled icon marks it too.
        tabBarActiveTintColor: colors.titleText,
        tabBarInactiveTintColor: colors.neutralSubduedContent,
        tabBarStyle: { backgroundColor: colors.backgroundLayer1, borderTopColor: colors.gray[200] },
        tabBarLabelStyle: { fontFamily, fontWeight, fontSize },
        sceneStyle: { backgroundColor: colors.backgroundBase },
      }}
    >
      {TABS.map(({ name, title, icon }, index) => (
        <Tabs.Screen
          key={name}
          name={name}
          options={{
            title,
            tabBarIcon: ({ color, focused }) => <Icon name={icon} color={color} filled={focused} />,
            // The count as a badge ("99+" above 99), and in the tab's label: "Notifications, 3 unread".
            ...tabBarBadgeOptions(theme, title, unread[name] ?? 0, { index, of: TABS.length, os: Platform.OS }),
          }}
        />
      ))}
    </Tabs>
  );
}

/** A tab's screen: while it's the one on show, toasts sit above the tab bar. */
function TabScreen({ children }: { children: ReactNode }) {
  const tabBarHeight = useBottomTabBarHeight();
  // False under a screen pushed over the tabs, which has no tab bar.
  const focused = useIsFocused();
  useToastBottomInset(focused ? tabBarHeight : null);
  return children;
}
