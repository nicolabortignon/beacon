// A feed of post cards (home, group, hashtag): pull to refresh, the next page near the end, the
// "New since you last looked" divider, and a "New posts" button for posts found in the background,
// so the list never moves under the person's thumb.

import { ProgressCircle, Text, useTheme } from '@beacon/ui-native';
import { useCallback, useEffect, useRef, type ReactElement, type ReactNode } from 'react';
import { AccessibilityInfo, FlatList, Pressable, StyleSheet, View, type ListViewToken } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { EmptyState } from '@/components/EmptyState';
import { ErrorNotice } from '@/components/ErrorNotice';
import type { IconName } from '@/components/Icon';
import { PostCard, usePostMenu } from '@/components/PostCard';
import type { ApiError } from '@/lib/api';
import type { FeedRow } from '@/lib/feed';
import type { Feed } from '@/lib/useFeed';
import { useNow } from '@/lib/useNow';

/** Readable column width on tablets, as in the other screens. */
const MAX_CONTENT_WIDTH = 520;

export interface FeedListProps {
  feed: Feed;
  /** Home and hashtag feeds show each post's group. */
  showGroup: boolean;
  /** Scrolls with the posts: a group's header, for example. */
  header?: ReactElement;
  empty: { readonly icon: IconName; readonly title: string; readonly description: string; readonly action?: ReactNode };
  /** Read out while the first page loads, e.g. "Loading posts". */
  loadingLabel: string;
  /** Replaces the generic error for a first page that failed, e.g. "only members can read posts". */
  renderError?: (error: ApiError) => ReactNode | null;
  /** Space below the last post: tab screens sit above the tab bar, pushed screens above the home indicator. */
  bottomInset?: boolean;
}

const VIEWABILITY = { itemVisiblePercentThreshold: 60 };

export function FeedList({ feed, showGroup, header, empty, loadingLabel, renderError, bottomInset = false }: FeedListProps) {
  const { spacing } = useTheme();
  const insets = useSafeAreaInsets();
  const now = useNow();
  const openMenu = usePostMenu();
  const list = useRef<FlatList<FeedRow>>(null);
  const { state, rows } = feed;

  // FlatList needs the same callback for its whole life; it reads the latest feed through a ref.
  const shown = useRef(feed.postsShown);
  useEffect(() => {
    shown.current = feed.postsShown;
  }, [feed.postsShown]);
  const onViewableItemsChanged = useCallback(({ viewableItems }: { viewableItems: ListViewToken[] }) => {
    // The tokens aren't typed by row; they hold this list's rows.
    const ids = viewableItems.flatMap(({ item }) => {
      const row = item as FeedRow;
      return row.kind === 'post' ? [row.post.id] : [];
    });
    if (ids.length > 0) shown.current(ids);
  }, []);

  const hasPending = state.pending !== null;
  useEffect(() => {
    if (hasPending) AccessibilityInfo.announceForAccessibilityWithOptions('New posts are available.', { queue: true });
  }, [hasPending]);

  const showNewPosts = () => {
    feed.showPending();
    list.current?.scrollToOffset({ offset: 0, animated: true });
  };

  const firstLoad = !state.loaded && state.status === 'loading';
  const firstLoadFailed = !state.loaded && state.status === 'error' && state.error !== null;

  const listEmpty = firstLoad ? (
    <View style={{ paddingVertical: spacing[600], alignItems: 'center' }}>
      <ProgressCircle label={loadingLabel} />
    </View>
  ) : firstLoadFailed && state.error !== null ? (
    <View>{renderError?.(state.error) ?? <ErrorNotice error={state.error} onRetry={feed.retry} />}</View>
  ) : state.loaded ? (
    <View style={{ minHeight: 320 }}>
      <EmptyState icon={empty.icon} title={empty.title} description={empty.description}>
        {empty.action}
      </EmptyState>
    </View>
  ) : undefined;

  const footer =
    state.status === 'loading' && state.request === 'load-more' ? (
      <View style={{ paddingVertical: spacing[400], alignItems: 'center' }}>
        <ProgressCircle label="Loading more posts" />
      </View>
    ) : state.status === 'error' && state.loaded && state.error !== null ? (
      <ErrorNotice error={state.error} onRetry={feed.retry} style={{ marginTop: spacing[300] }} />
    ) : undefined;

  return (
    <View style={{ flex: 1 }}>
      <FlatList<FeedRow>
        ref={list}
        data={rows}
        extraData={now}
        keyExtractor={(row) => row.key}
        renderItem={({ item }) =>
          item.kind === 'divider' ? <UnreadDivider /> : <PostCard post={item.post} showGroup={showGroup} now={now} onPressMore={openMenu} />
        }
        ItemSeparatorComponent={Separator}
        ListHeaderComponent={header}
        ListEmptyComponent={listEmpty}
        ListFooterComponent={footer}
        onEndReached={feed.loadMore}
        onEndReachedThreshold={0.5}
        refreshing={state.request === 'refresh' && state.status === 'loading'}
        onRefresh={state.loaded ? feed.refresh : undefined}
        onViewableItemsChanged={onViewableItemsChanged}
        viewabilityConfig={VIEWABILITY}
        style={{ flex: 1 }}
        contentContainerStyle={{
          paddingTop: spacing[200],
          paddingBottom: (bottomInset ? insets.bottom : 0) + spacing[500],
          width: '100%',
          maxWidth: MAX_CONTENT_WIDTH,
          alignSelf: 'center',
        }}
      />
      {hasPending ? (
        <View pointerEvents="box-none" style={[StyleSheet.absoluteFill, { alignItems: 'center', paddingTop: spacing[200] }]}>
          <NewPostsButton onPress={showNewPosts} />
        </View>
      ) : null}
    </View>
  );
}

function Separator() {
  const { spacing } = useTheme();
  return <View style={{ height: spacing[300] }} />;
}

/** "New since you last looked", above the first post the person has already seen. */
function UnreadDivider() {
  const { colors, spacing } = useTheme();
  const rule = <View style={{ flex: 1, height: StyleSheet.hairlineWidth, backgroundColor: colors.gray[400] }} />;
  return (
    <View accessible accessibilityRole="header" accessibilityLabel="New since you last looked. Older posts follow." style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[200], paddingVertical: spacing[100] }}>
      {rule}
      <Text variant="metaStrong">New since you last looked</Text>
      {rule}
    </View>
  );
}

/** Floats over the top of the feed; the one accent element while it's shown. */
function NewPostsButton({ onPress }: { onPress: () => void }) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="New posts"
      accessibilityHint="Shows the newest posts at the top of the feed"
      onPress={onPress}
      style={({ pressed }) => ({
        minHeight: theme.minTouchTarget,
        paddingHorizontal: theme.spacing[400],
        borderRadius: 9999,
        justifyContent: 'center',
        backgroundColor: pressed ? theme.colors.accentBackgroundDown : theme.colors.accentBackground,
        shadowColor: '#000',
        shadowOpacity: 0.2,
        shadowRadius: 6,
        shadowOffset: { width: 0, height: 2 },
        elevation: 4,
      })}
    >
      <Text variant="ui" style={[theme.textStyle('ui', 700), { color: theme.colors.staticWhite }]}>
        New posts
      </Text>
    </Pressable>
  );
}
