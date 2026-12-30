import { ActionButton, useTheme } from '@beacon/ui-native';
import { useRouter } from 'expo-router';
import { EmptyState } from '@/components/EmptyState';
import { Icon } from '@/components/Icon';
import { Screen } from '@/components/Screen';

export default function HomeScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  return (
    <Screen
      title="Home"
      headerAction={
        <ActionButton label="People" accessibilityHint="Opens your organisation's directory" onPress={() => router.push('/people')}>
          <Icon name="people" color={colors.neutralContent} />
        </ActionButton>
      }
    >
      <EmptyState
        icon="home"
        title="Your feed is on its way"
        description="Posts and announcements from your groups will appear here."
      />
    </Screen>
  );
}
