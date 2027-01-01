import { EmptyState } from '@/components/EmptyState';
import { Screen } from '@/components/Screen';

export default function NotificationsScreen() {
  return (
    <Screen title="Notifications">
      <EmptyState
        icon="notifications"
        title="Notifications are on their way"
        description="Mentions, replies and announcements will appear here."
      />
    </Screen>
  );
}
