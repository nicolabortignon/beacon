// A feed of post cards (home, group, hashtag): pull to refresh, the next page near the end, the
// "New since you last looked" divider, and an "N new posts" button for posts found in the background
// (as the realtime stream says they're written), so the list never moves under the person's thumb.
// The parts are exported for lists that show a feed among other content (a group's tabs).

import type { Post } from '@beacon/core';
import { Button, MAX_CONTENT_WIDTH, ProgressCircle, Text, boxShadow, useTheme } from '@beacon/ui-native';
import { useCallback, useEffect, useMemo, useRef, type ReactElement, type ReactNode } from 'react';
import { AccessibilityInfo, FlatList, StyleSheet, View, type ListViewToken } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { EmptyState } from '@/components/EmptyState';
import { ErrorNotice } from '@/components/ErrorNotice';
import type { IconName } from '@/components/Icon';
import { PostCard, usePostMenu } from '@/components/PostCard';
import type { ApiError } from '@/lib/api';
import { usePostViewability } from '@/lib/engagement/useViewReporting';
import { newPostsNotice, pullToRefresh, type FeedRow } from '@/lib/feed';
import type { Feed } from '@/lib/useFeed';
import { useNow } from '@/lib/useNow';


export interface FeedEmptyCopy {
  readonly icon: IconName;
  readonly title: string;
  readonly description: string;
  readonly action?: ReactNode;
}

export interface FeedListProps {
  feed: Feed;
  /** Home and hashtag feeds show each post's group. */
  showGroup: boolean;
  empty: FeedEmptyCopy;
  /** Read out while the first page loads, e.g. "Loading posts". */
  loadingLabel: string;
  /** Space below the last post: tab screens sit above the tab bar, pushed screens above the home indicator. */
  bottomInset?: boolean;
  /** Above the posts, scrolling with them: Home's pinned announcements. */
  header?: ReactElement | null;
}

/**
 * When a post counts as shown: mostly on screen, or, for a post taller than the screen, filling at
 * least half of it (React Native measures the first against the post's own height, which a long
 * post never reaches).
 */
const SHOWN_WHEN = [{ itemVisiblePercentThreshold: 60 }, { viewAreaCoveragePercentThreshold: 50 }] as const;

/** The post in a feed row, for reporting which posts the person has seen (seen by). */
export function feedRowPost(row: FeedRow): { id: string; authorId: string } | null {
  return row.kind === 'post' ? { id: row.post.id, authorId: row.post.author.id } : null;
}

export function FeedList({ feed, showGroup, empty, loadingLabel, bottomInset = false, header }: FeedListProps) {
  const { spacing } = useTheme();
  const insets = useSafeAreaInsets();
  const now = useNow();
  const openMenu = usePostMenu();
  const list = useRef<FlatList<FeedRow>>(null);
  const { state, rows } = feed;
  const extraData = useMemo(() => ({ now, focusPostId: feed.focusPostId }), [now, feed.focusPostId]);
  const pull = pullToRefresh(state);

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
  const reportViews = usePostViewability(feedRowPost);
  const viewability = useMemo(
    () => [...SHOWN_WHEN.map((viewabilityConfig) => ({ viewabilityConfig, onViewableItemsChanged })), ...reportViews],
    [onViewableItemsChanged, reportViews],
  );

  return (
    <View style={{ flex: 1 }}>
      <FlatList<FeedRow>
        ref={list}
        data={rows}
        extraData={extraData}
        keyExtractor={(row) => row.key}
        renderItem={({ item }) => (
          <FeedRowView row={item} showGroup={showGroup} now={now} onPressMore={openMenu} takeFocus={item.kind === 'post' && item.post.id === feed.focusPostId} onTookFocus={feed.tookFocus} />
        )}
        ListHeaderComponent={header ?? undefined}
        ListEmptyComponent={feedEmpty(feed, { empty, loadingLabel, spacing })}
        ListFooterComponent={feedFooter(feed, spacing)}
        onEndReached={feed.loadMore}
        onEndReachedThreshold={0.5}
        refreshing={feedRefreshing(feed)}
        onRefresh={pull === 'refresh' ? feed.refresh : pull === 'retry' ? feed.retry : undefined}
        viewabilityConfigCallbackPairs={viewability}
        style={{ flex: 1 }}
        contentContainerStyle={{
          paddingTop: spacing[200],
          paddingBottom: (bottomInset ? insets.bottom : 0) + spacing[500],
          width: '100%',
          maxWidth: MAX_CONTENT_WIDTH,
          alignSelf: 'center',
        }}
      />
      <NewPostsOverlay feed={feed} onShow={() => list.current?.scrollToOffset({ offset: 0, animated: true })} />
    </View>
  );
}

export interface FeedRowViewProps {
  row: FeedRow;
  showGroup: boolean;
  now: number;
  onPressMore: (post: Post) => void;
  /** The first new post after "N new posts": screen readers move to it. */
  takeFocus?: boolean;
  onTookFocus?: () => void;
}

/** One row of a feed: a post card, or the unread divider. Spaced from the next row. */
export function FeedRowView({ row, showGroup, now, onPressMore, takeFocus = false, onTookFocus }: FeedRowViewProps) {
  const { spacing } = useTheme();
  return (
    <View style={{ marginBottom: spacing[300] }}>
      {row.kind === 'divider' ? (
        <UnreadDivider />
      ) : (
        <PostCard post={row.post} showGroup={showGroup} now={now} onPressMore={onPressMore} takeFocus={takeFocus} onTookFocus={takeFocus ? onTookFocus : undefined} />
      )}
    </View>
  );
}

type Spacing = ReturnType<typeof useTheme>['spacing'];

/** What an empty feed shows: a spinner on the first load, the error, or the empty state. */
export function feedEmpty(
  feed: Feed,
  {
    empty,
    loadingLabel,
    spacing,
    renderError,
  }: { empty: FeedEmptyCopy; loadingLabel: string; spacing: Spacing; renderError?: (error: ApiError) => ReactNode | null },
): ReactElement | undefined {
  const { state } = feed;
  if (!state.loaded && state.status === 'loading') {
    return (
      <View style={{ paddingVertical: spacing[600], alignItems: 'center' }}>
        <ProgressCircle label={loadingLabel} />
      </View>
    );
  }
  if (!state.loaded && state.status === 'error' && state.error !== null) {
    return <View>{renderError?.(state.error) ?? <ErrorNotice error={state.error} onRetry={feed.retry} />}</View>;
  }
  if (!state.loaded) return undefined;
  return (
    <View style={{ minHeight: 320 }}>
      <EmptyState icon={empty.icon} title={empty.title} description={empty.description}>
        {empty.action}
      </EmptyState>
    </View>
  );
}

/** Under the posts: the next page loading, or why it failed. */
export function feedFooter(feed: Feed, spacing: Spacing): ReactElement | undefined {
  const { state } = feed;
  if (state.status === 'loading' && state.request === 'load-more') {
    return (
      <View style={{ paddingVertical: spacing[400], alignItems: 'center' }}>
        <ProgressCircle label="Loading more posts" />
      </View>
    );
  }
  if (state.status === 'error' && state.loaded && state.error !== null) {
    return <ErrorNotice error={state.error} onRetry={feed.retry} style={{ marginTop: spacing[300] }} />;
  }
  return undefined;
}

export function feedRefreshing(feed: Feed): boolean {
  return feed.state.request === 'refresh' && feed.state.status === 'loading';
}

/**
 * The floating "N new posts" button, over the top of the list, while a check has found some. Neutral,
 * not accent: the screen's one accent action stays the one in its header. Pressing it shows them and
 * moves screen readers to the first new post (see Feed.focusPostId).
 */
export function NewPostsOverlay({ feed, onShow }: { feed: Feed; onShow: () => void }) {
  const theme = useTheme();
  const notice = newPostsNotice(feed.state);
  // Rendered after the list so it's drawn on top, which also puts it after the list's rows for
  // screen readers. React Native 0.88 can't reorder that: experimental_accessibilityOrder is behind
  // a feature flag that's off. So its arrival is read out, once for each burst of new posts (the feed
  // remembers, so drawing it again on a group's Posts tab doesn't repeat it), with the count and where
  // to find it; more arriving while it's there only change its count.
  const announcement = notice?.announcement ?? null;
  const { claimNoticeAnnouncement } = feed;
  useEffect(() => {
    if (announcement !== null && claimNoticeAnnouncement()) AccessibilityInfo.announceForAccessibilityWithOptions(announcement, { queue: true });
  }, [announcement, claimNoticeAnnouncement]);
  if (notice === null) return null;
  return (
    <View style={[StyleSheet.absoluteFill, { pointerEvents: 'box-none', alignItems: 'center', paddingTop: theme.spacing[200] }]}>
      <Button
        variant="primary"
        accessibilityHint={notice.hint}
        onPress={() => {
          const first = feed.showPending();
          onShow();
          // Screen readers move to the first new post; without one, they hear that it worked.
          if (first === null) AccessibilityInfo.announceForAccessibilityWithOptions('Showing the newest posts.', { queue: true });
        }}
        style={{ alignSelf: 'center', boxShadow: boxShadow(theme.shadows.elevated) }}
      >
        {notice.label}
      </Button>
    </View>
  );
}

/** "New since you last looked", above the first post the person has already seen. */
function UnreadDivider() {
  const { colors, spacing } = useTheme();
  const rule = <View style={{ flex: 1, height: StyleSheet.hairlineWidth, backgroundColor: colors.gray[400] }} />;
  return (
    <View
      accessible
      accessibilityRole="header"
      accessibilityLabel="New since you last looked. Older posts follow."
      style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[200], paddingVertical: spacing[100] }}
    >
      {rule}
      <Text variant="metaStrong" style={{ flexShrink: 1, textAlign: 'center' }}>
        New since you last looked
      </Text>
      {rule}
    </View>
  );
}
