import { EmptyState } from '@/components/EmptyState';
import { Screen } from '@/components/Screen';

export default function NotificationsScreen() {
  return (
    <Screen title="Notifications">
      <EmptyState
        icon="notifications"
        title="You're all caught up"
        description="Mentions, replies and announcements will appear here."
      />
    </Screen>
  );
}
