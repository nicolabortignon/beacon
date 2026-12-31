import { useTheme } from '@beacon/ui-native';
import { Stack, useLocalSearchParams } from 'expo-router';
import { useCallback, useMemo } from 'react';
import { View } from 'react-native';
import { FeedList } from '@/components/FeedList';
import type { FeedScope } from '@/lib/events';
import { listHashtagPosts } from '@/lib/groupsApi';
import { useApi } from '@/lib/session';
import { useFeed } from '@/lib/useFeed';

/** Posts the person can read that use a hashtag, newest first. Opened from a hashtag in a post. */
export default function HashtagScreen() {
  const { tag } = useLocalSearchParams<{ tag: string }>();
  const api = useApi();
  const { colors, spacing } = useTheme();
  const scope = useMemo<FeedScope>(() => ({ kind: 'hashtag', tag }), [tag]);
  const load = useCallback((cursor: string | null, signal: AbortSignal) => listHashtagPosts(api, tag, { cursor }, signal), [api, tag]);
  const feed = useFeed({ scope, load });
  return (
    <View style={{ flex: 1, backgroundColor: colors.backgroundBase, paddingHorizontal: spacing[400] }}>
      <Stack.Screen options={{ title: `#${tag}` }} />
      <FeedList
        feed={feed}
        showGroup
        bottomInset
        loadingLabel="Loading posts"
        empty={{ icon: 'compose', title: `No posts with #${tag}`, description: 'Posts you can read that use this hashtag appear here.' }}
      />
    </View>
  );
}
