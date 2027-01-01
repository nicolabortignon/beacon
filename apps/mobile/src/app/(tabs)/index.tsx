import { ActionButton, Button, useTheme } from '@beacon/ui-native';
import { useRouter } from 'expo-router';
import { useCallback } from 'react';
import { View } from 'react-native';
import { FeedList } from '@/components/FeedList';
import { Icon } from '@/components/Icon';
import { Screen } from '@/components/Screen';
import type { FeedScope } from '@/lib/events';
import { getFeed, markFeedSeen } from '@/lib/groupsApi';
import { useApi } from '@/lib/session';
import { useFeed } from '@/lib/useFeed';

const HOME: FeedScope = { kind: 'home' };

/** The home feed: posts from the person's groups, newest first, with a compose button. */
export default function HomeScreen() {
  const router = useRouter();
  const api = useApi();
  const { colors, spacing } = useTheme();
  const load = useCallback((cursor: string | null, signal: AbortSignal) => getFeed(api, { cursor }, signal), [api]);
  // Best effort: if it fails, the marker moves the next time a newer post is shown.
  const markSeen = useCallback((postId: string) => void markFeedSeen(api, postId), [api]);
  const feed = useFeed({ scope: HOME, load, markSeen });

  return (
    <Screen
      title="Home"
      headerAction={
        <View style={{ flexDirection: 'row', gap: spacing[50] }}>
          <ActionButton label="Search" accessibilityHint="Searches people, groups, posts and comments" onPress={() => router.push('/search')}>
            <Icon name="search" color={colors.neutralContent} />
          </ActionButton>
          <ActionButton label="People" accessibilityHint="Opens your organisation’s directory" onPress={() => router.push('/people')}>
            <Icon name="people" color={colors.neutralContent} />
          </ActionButton>
          <ActionButton label="Write a post" accessibilityHint="Opens the composer" onPress={() => router.push('/compose')}>
            <Icon name="compose" color={colors.neutralContent} />
          </ActionButton>
        </View>
      }
    >
      <FeedList
        feed={feed}
        showGroup
        loadingLabel="Loading your feed"
        empty={{
          icon: 'home',
          title: 'Nothing in your feed yet',
          description: 'Posts from your groups appear here. Join a few groups to get started.',
          action: (
            <Button variant="secondary" onPress={() => router.navigate('/groups')}>
              Find groups
            </Button>
          ),
        }}
      />
    </Screen>
  );
}
