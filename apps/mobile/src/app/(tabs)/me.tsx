import { Button, Text } from '@beacon/ui-native';
import { EmptyState } from '@/components/EmptyState';
import { Screen } from '@/components/Screen';
import { displayHost, useSession } from '@/lib/session';

export default function MeScreen() {
  const { server, signOut } = useSession();
  return (
    <Screen title="Me">
      <EmptyState
        icon="me"
        title="Your profile is on its way"
        description="Your details and settings will appear here."
      >
        {server !== null ? (
          <Text variant="meta" style={{ textAlign: 'center' }}>
            {server.version !== undefined ? `Beacon ${server.version} · ${displayHost(server.url)}` : displayHost(server.url)}
          </Text>
        ) : null}
        <Button variant="secondary" fillStyle="outline" onPress={signOut} style={{ marginTop: 16, alignSelf: 'center' }}>
          Sign out
        </Button>
      </EmptyState>
    </Screen>
  );
}
