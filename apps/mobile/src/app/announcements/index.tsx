// Company announcements, live and ended, newest published first, a page at a time, each opening its
// report (or its post, for readers who can't see the report). For owners and admins, linked from each
// report: the app has no admin area, so this is where the web's Admin › Announcements lives.

import { ANNOUNCEMENT_LIMITS, type Announcement } from '@beacon/core';
import { ListItem, MAX_CONTENT_WIDTH, ProgressCircle, Text, useTheme } from '@beacon/ui-native';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { FlatList, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AnnouncementStatus } from '@/components/announcements/AnnouncementStatus';
import { EmptyState } from '@/components/EmptyState';
import { ErrorNotice } from '@/components/ErrorNotice';
import { announcementDestination, announcementMeta, announcementsStore, reportSummary } from '@/lib/announcements';
import { listAnnouncements } from '@/lib/announcementsApi';
import { usePagedList } from '@/lib/engagement/usePagedList';
import { useApi } from '@/lib/session';
import { formatTimeAgo, parseTime } from '@/lib/time';
import { useNow } from '@/lib/useNow';

/** What a row says to screen readers: its visible text, in reading order, without the separators. */
function rowLabel(announcement: Announcement, now: number): string {
  const published = parseTime(announcement.publishedAt);
  const when = published === null ? '' : `, ${formatTimeAgo(published, now)}`;
  return [
    announcement.title,
    announcement.endedAt === null ? 'Live' : 'Ended',
    `Published by ${announcement.author.displayName} in ${announcement.group.name}${when}`,
    announcement.report === null ? null : reportSummary(announcement, announcement.report),
  ]
    .filter((part) => part !== null)
    .join('. ');
}

export default function AnnouncementsScreen() {
  const api = useApi();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { spacing } = useTheme();
  const now = useNow();
  const [canPublish, setCanPublish] = useState(false);
  const load = useCallback(
    async (cursor: string | null, signal: AbortSignal) => {
      const result = await listAnnouncements(api, { cursor }, signal);
      if (result.ok && cursor === null) setCanPublish(result.data.viewerCanPublish);
      return result;
    },
    [api],
  );
  const list = usePagedList<Announcement>(load, (announcement) => announcement.id);
  const { state, refresh } = list;
  // Published, ended or unpublished from a screen above this one: checked again.
  useEffect(() => announcementsStore.onInvalidate(refresh), [refresh]);

  const first = state.request === 'search';
  const emptyView =
    first && state.status === 'loading' ? (
      <View style={{ paddingVertical: spacing[600], alignItems: 'center' }}>
        <ProgressCircle label="Loading announcements" />
      </View>
    ) : state.status === 'error' && state.error !== null && state.items.length === 0 ? (
      <ErrorNotice error={state.error} onRetry={list.retry} />
    ) : state.status === 'done' ? (
      <View style={{ minHeight: 320 }}>
        <EmptyState
          icon="pin"
          title="No announcements yet"
          description={
            canPublish
              ? 'To make one, open the menu on one of your posts in the company group and choose “Make an announcement”.'
              : 'Announcements from your organisation’s owners and admins appear here.'
          }
        />
      </View>
    ) : undefined;
  const footer =
    state.request === 'load-more' && state.status === 'loading' ? (
      <View style={{ paddingVertical: spacing[400], alignItems: 'center' }}>
        <ProgressCircle label="Loading more announcements" />
      </View>
    ) : state.status === 'error' && state.error !== null && state.items.length > 0 ? (
      <ErrorNotice error={state.error} onRetry={list.retry} style={{ marginTop: spacing[300] }} />
    ) : undefined;

  return (
    <FlatList<Announcement>
      data={state.items}
      extraData={now}
      keyExtractor={(announcement) => announcement.id}
      renderItem={({ item }) => {
        const destination = announcementDestination(item);
        return (
          <ListItem
            title={item.title}
            strong
            meta={[announcementMeta(item, now), item.report === null ? null : reportSummary(item, item.report)]}
            trailing={<AnnouncementStatus endedAt={item.endedAt} />}
            accessibilityLabel={rowLabel(item, now)}
            accessibilityHint={destination.pathname === '/announcements/[id]' ? 'Opens its report' : 'Opens its post'}
            onPress={() => router.push(destination)}
          />
        );
      }}
      ListHeaderComponent={
        <Text style={{ paddingHorizontal: spacing[300], paddingBottom: spacing[300] }}>
          {`Live announcements are pinned at the top of everyone’s Home until they acknowledge or dismiss them. Up to ${ANNOUNCEMENT_LIMITS.maxLive} can be live at once.`}
        </Text>
      }
      ListEmptyComponent={emptyView}
      ListFooterComponent={footer}
      onEndReached={list.loadMore}
      onEndReachedThreshold={0.5}
      refreshing={state.request === 'refresh' && state.status === 'loading'}
      onRefresh={refresh}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={{
        paddingTop: spacing[200],
        paddingBottom: insets.bottom + spacing[500],
        paddingHorizontal: spacing[200],
        width: '100%',
        maxWidth: MAX_CONTENT_WIDTH,
        alignSelf: 'center',
      }}
    />
  );
}
