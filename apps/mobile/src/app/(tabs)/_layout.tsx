import { useTheme } from '@beacon/ui-native';
import { Tabs } from 'expo-router';
import { Icon, type IconName } from '@/components/Icon';

const TABS: { name: string; title: string; icon: IconName }[] = [
  { name: 'index', title: 'Home', icon: 'home' },
  { name: 'groups', title: 'Groups', icon: 'groups' },
  { name: 'chat', title: 'Chat', icon: 'chat' },
  { name: 'notifications', title: 'Notifications', icon: 'notifications' },
  { name: 'me', title: 'Me', icon: 'me' },
];

export default function TabsLayout() {
  const theme = useTheme();
  const { colors } = theme;
  // Labels under 14px are Geist Mono; labels next to icons use Medium (500).
  const { fontFamily, fontWeight, fontSize } = theme.textStyle('metaStrong');
  return (
    <Tabs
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
      {TABS.map(({ name, title, icon }) => (
        <Tabs.Screen
          key={name}
          name={name}
          options={{
            title,
            tabBarIcon: ({ color, focused }) => <Icon name={icon} color={color} filled={focused} />,
          }}
        />
      ))}
    </Tabs>
  );
}
