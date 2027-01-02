import { normaliseHashtag } from '@beacon/core';
import { useTheme } from '@beacon/ui-native';
import { Stack, useLocalSearchParams } from 'expo-router';
import { useCallback, useMemo } from 'react';
import { View } from 'react-native';
import { EmptyState } from '@/components/EmptyState';
import { FeedList } from '@/components/FeedList';
import type { FeedScope } from '@/lib/events';
import { readsEveryGroup } from '@/lib/groups';
import { listHashtagPosts } from '@/lib/groupsApi';
import { useApi, useSession } from '@/lib/session';
import { useFeed } from '@/lib/useFeed';

/** Posts the person can read that use a hashtag, newest first. Opened from a hashtag in a post. */
export default function HashtagScreen() {
  const params = useLocalSearchParams<{ tag: string }>();
  // Hashtags in posts link with their normalised tag; one from elsewhere (a shared link) may not be.
  const normalised = normaliseHashtag(typeof params.tag === 'string' ? params.tag : '');
  const tag = normalised ?? '';
  const api = useApi();
  const { user: me } = useSession();
  const { colors, spacing } = useTheme();
  const scope = useMemo<FeedScope>(() => ({ kind: 'hashtag', tag }), [tag]);
  const load = useCallback((cursor: string | null, signal: AbortSignal) => listHashtagPosts(api, tag, { cursor }, signal), [api, tag]);
  // Owners and admins still read a group's posts after leaving it, so they stay here (Peacock).
  const feed = useFeed({ scope, load, enabled: normalised !== null, readsEveryGroup: readsEveryGroup(me?.orgRole) });
  const screenOptions = useMemo(() => ({ title: normalised === null ? 'Hashtag' : `#${normalised}` }), [normalised]);
  if (normalised === null) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.backgroundBase, padding: spacing[400] }}>
        <Stack.Screen options={screenOptions} />
        <View style={{ minHeight: 320 }}>
          <EmptyState icon="compose" title="This isn’t a hashtag" description="Hashtags start with a letter and use letters, digits and underscores, up to 50 characters." />
        </View>
      </View>
    );
  }
  return (
    <View style={{ flex: 1, backgroundColor: colors.backgroundBase, paddingHorizontal: spacing[400] }}>
      <Stack.Screen options={screenOptions} />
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
