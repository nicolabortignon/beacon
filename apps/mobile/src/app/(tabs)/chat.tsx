import { EmptyState } from '@/components/EmptyState';
import { Screen } from '@/components/Screen';

export default function ChatScreen() {
  return (
    <Screen title="Chat">
      <EmptyState
        icon="chat"
        title="No conversations yet"
        description="Messages with your colleagues will appear here."
      />
    </Screen>
  );
}
