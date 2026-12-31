import { EmptyState } from '@/components/EmptyState';
import { Screen } from '@/components/Screen';

export default function HomeScreen() {
  return (
    <Screen title="Home">
      <EmptyState
        icon="home"
        title="Your feed is on its way"
        description="Posts and announcements from your groups will appear here."
      />
    </Screen>
  );
}
