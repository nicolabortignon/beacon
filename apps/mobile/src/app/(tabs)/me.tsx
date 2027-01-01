import { Button, InlineAlert, ListGroup, ListItem, ProgressCircle, Text, useTheme } from '@beacon/ui-native';
import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Alert, View } from 'react-native';
import { Icon } from '@/components/Icon';
import { ProfileFacts, ProfileHeader } from '@/components/Profile';
import { ScrollScreen } from '@/components/Screen';
import { mayListAnnouncements } from '@/lib/announcements';
import { displayHost } from '@/lib/serverAddress';
import { useSession } from '@/lib/session';
import { useAnnouncementsSnapshot } from '@/lib/usePendingAnnouncements';

export default function MeScreen() {
  const { user, check, server, signOut, refresh } = useSession();
  const { spacing, colors } = useTheme();
  const router = useRouter();
  // Owners and admins (the server lets them publish) reach every announcement and its report here:
  // the app has no admin area. Home keeps the store up to date.
  const listsAnnouncements = mayListAnnouncements(useAnnouncementsSnapshot());
  // The spinner only follows a pull: checks that start on their own (launch, foreground) stay quiet.
  const [pulled, setPulled] = useState(false);
  const busy = check === 'due' || check === 'checking';
  useEffect(() => {
    if (!busy) setPulled(false);
  }, [busy]);

  const confirmSignOut = () =>
    Alert.alert(
      'Sign out of Beacon?',
      "You'll need your email and password to sign in again.",
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Sign out', style: 'destructive', onPress: signOut },
      ],
      // Back closes it on Android, as Cancel does.
      { cancelable: true },
    );

  return (
    <ScrollScreen
      title="Me"
      refreshing={pulled && busy}
      onRefresh={() => {
        setPulled(true);
        refresh();
      }}
    >
      {user !== null ? <ProfileHeader user={user} /> : null}
      <ListGroup>
        <ListItem
          title="Saved"
          leading={<Icon name="bookmark" color={colors.neutralContent} />}
          chevron
          onPress={() => router.push('/saved')}
          accessibilityHint="Opens the posts you've saved. Only you can see them"
        />
        <ListItem
          title="Edit profile"
          leading={<Icon name="edit" color={colors.neutralContent} />}
          chevron
          onPress={() => router.push('/settings/profile')}
          accessibilityHint="Opens your profile for editing"
        />
        <ListItem
          title="People"
          leading={<Icon name="people" color={colors.neutralContent} />}
          chevron
          onPress={() => router.push('/people')}
          accessibilityHint="Opens your organisation's directory"
        />
        {listsAnnouncements ? (
          <ListItem
            title="Announcements"
            leading={<Icon name="pin" color={colors.neutralContent} />}
            chevron
            onPress={() => router.push('/announcements')}
            accessibilityHint="Lists every announcement, live and ended, each with its report"
          />
        ) : null}
        <ListItem
          title="Signed-in devices"
          leading={<Icon name="devices" color={colors.neutralContent} />}
          chevron
          onPress={() => router.push('/settings/security')}
          accessibilityHint="Shows where you're signed in, and lets you sign out of other devices"
        />
        <ListItem
          title="Options"
          leading={<Icon name="options" color={colors.neutralContent} />}
          chevron
          onPress={() => router.push('/settings/options')}
          accessibilityHint="Opens your options, such as the theme"
        />
      </ListGroup>
      {user !== null ? (
        <ProfileFacts user={user} />
      ) : check === 'unreachable' ? (
        <InlineAlert
          variant="notice"
          title="Can't reach the server"
          action={
            <Button variant="secondary" onPress={refresh}>
              Try again
            </Button>
          }
        >
          Your profile will appear once Beacon can reach your organisation's server.
        </InlineAlert>
      ) : (
        <View style={{ alignItems: 'center', paddingVertical: spacing[600] }}>
          <ProgressCircle label="Loading your profile" />
        </View>
      )}
      <View style={{ gap: spacing[300] }}>
        <Button variant="secondary" fillStyle="outline" onPress={confirmSignOut}>
          Sign out
        </Button>
        {server !== null ? (
          <Text variant="meta" style={{ textAlign: 'center' }}>
            {server.version !== undefined ? `Beacon ${server.version} · ${displayHost(server.url)}` : displayHost(server.url)}
          </Text>
        ) : null}
      </View>
    </ScrollScreen>
  );
}
