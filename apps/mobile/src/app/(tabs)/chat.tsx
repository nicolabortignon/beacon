import { EmptyState } from '@/components/EmptyState';
import { Screen } from '@/components/Screen';

export default function ChatScreen() {
  return (
    <Screen title="Chat">
      <EmptyState
        icon="chat"
        title="Chat is on its way"
        description="Your conversations with colleagues and groups will appear here."
      />
    </Screen>
  );
}
