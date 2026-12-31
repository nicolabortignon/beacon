import { EmptyState } from '@/components/EmptyState';
import { Screen } from '@/components/Screen';

export default function GroupsScreen() {
  return (
    <Screen title="Groups">
      <EmptyState icon="groups" title="No groups yet" description="Groups you join will appear here." />
    </Screen>
  );
}
