import { useTheme } from '@beacon/ui-native';
import { useCallback, useMemo } from 'react';
import { View } from 'react-native';
import { FeedList } from '@/components/FeedList';
import type { FeedScope } from '@/lib/events';
import { readsEveryGroup } from '@/lib/groups';
import { listSavedPosts } from '@/lib/postSettings';
import { useApi, useSession } from '@/lib/session';
import { useFeed } from '@/lib/useFeed';

/**
 * The person's saved posts, most recently saved first (Alpheratz), from the Me tab. Only they can
 * see it. Loaded when opened and when pulled: it's in saving order, not post order, so it doesn't
 * look for new posts in the background. A post removed from Saved here stays, with "Save post" in
 * its sheet, until the list is loaded again, so nothing moves under the person's thumb.
 */
export default function SavedScreen() {
  const api = useApi();
  const { user: me } = useSession();
  const { colors, spacing } = useTheme();
  const scope = useMemo<FeedScope>(() => ({ kind: 'saved' }), []);
  const load = useCallback((cursor: string | null, signal: AbortSignal) => listSavedPosts(api, { cursor }, signal), [api]);
  // Owners and admins still read a group's posts after leaving it, so they stay here (Peacock).
  const feed = useFeed({ scope, load, backgroundChecks: false, readsEveryGroup: readsEveryGroup(me?.orgRole) });
  return (
    <View style={{ flex: 1, backgroundColor: colors.backgroundBase, paddingHorizontal: spacing[400] }}>
      <FeedList
        feed={feed}
        showGroup
        bottomInset
        loadingLabel="Loading your saved posts"
        empty={{
          icon: 'bookmark',
          title: 'Nothing saved yet',
          description: 'Save a post from its More menu to find it here later. Only you can see what you’ve saved.',
        }}
      />
    </View>
  );
}
