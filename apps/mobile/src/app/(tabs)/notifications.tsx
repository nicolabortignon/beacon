import type { ListedNotification } from '@beacon/core';
import { NotificationListItem, ProgressCircle, useTheme } from '@beacon/ui-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, type ReactElement } from 'react';
import { FlatList, View } from 'react-native';
import { EmptyState } from '@/components/EmptyState';
import { ErrorNotice } from '@/components/ErrorNotice';
import { HeaderButton } from '@/components/HeaderButton';
import { usePhotoSource } from '@/components/PersonAvatar';
import { Screen } from '@/components/Screen';
import { announce } from '@/lib/feedback';
import { isListLoaded, notificationRoute, notificationRow, notificationsStore } from '@/lib/notifications';
import { useApi } from '@/lib/session';
import { useShowFailure } from '@/lib/toast';
import { useNotifications } from '@/lib/useNotifications';
import { useNow } from '@/lib/useNow';

/**
 * The person's notifications, newest first, a page at a time: pull to refresh, more at the end of the
 * list. Opening one goes to its post, or to the comment in place there, and marks it read at once;
 * "Mark all as read" marks everything up to the newest shown. Coming into view, the list checks for
 * new ones and the tab badge's counts are fetched.
 */
export default function NotificationsScreen() {
  const api = useApi();
  const router = useRouter();
  const { spacing } = useTheme();
  const now = useNow();
  const photoSource = usePhotoSource();
  const showFailure = useShowFailure();
  const list = useNotifications(api);
  const { state, items, markRead, markAllRead } = list;

  useFocusEffect(
    useCallback(() => {
      notificationsStore.invalidate();
    }, []),
  );

  const open = useCallback(
    (notification: ListedNotification) => {
      markRead(notification);
      // A moderation notification with nothing to open is only marked read.
      const route = notificationRoute(notification);
      if (route !== null) router.push(route);
    },
    [markRead, router],
  );

  const markAll = async () => {
    const outcome = await markAllRead();
    if (outcome === null) return;
    if (outcome.ok) announce('All notifications marked as read.');
    else showFailure('Your notifications weren’t marked as read', outcome.error);
  };

  const loaded = isListLoaded(state);
  let empty: ReactElement | undefined;
  if (!loaded && state.status === 'loading') {
    empty = (
      <View style={{ paddingVertical: spacing[600], alignItems: 'center' }}>
        <ProgressCircle label="Loading your notifications" />
      </View>
    );
  } else if (!loaded && state.error !== null) {
    empty = <ErrorNotice error={state.error} onRetry={list.retry} style={{ marginTop: spacing[300], marginHorizontal: spacing[300] }} />;
  } else if (loaded) {
    empty = (
      <View style={{ minHeight: 320 }}>
        <EmptyState
          icon="notifications"
          title="No notifications yet"
          description="You’ll see here when someone mentions you, comments on your post, replies to your comment or closes a poll you voted in."
        />
      </View>
    );
  }

  const footer =
    state.request === 'load-more' && state.status === 'loading' ? (
      <View style={{ paddingVertical: spacing[400], alignItems: 'center' }}>
        <ProgressCircle label="Loading more notifications" />
      </View>
    ) : loaded && state.status === 'error' && state.error !== null && items.length > 0 ? (
      <ErrorNotice error={state.error} onRetry={list.retry} style={{ marginTop: spacing[300], marginHorizontal: spacing[300] }} />
    ) : undefined;

  return (
    <Screen
      title="Notifications"
      headerAction={
        items.length > 0 ? (
          // Stays, dimmed, once everything is read, so screen readers don't lose their place.
          <HeaderButton
            label="Mark all as read"
            disabled={!list.hasUnread && !list.markingAll}
            busy={list.markingAll}
            accessibilityHint="Marks every notification as read"
            onPress={markAll}
          />
        ) : null
      }
    >
      <FlatList<ListedNotification>
        data={items}
        extraData={now}
        keyExtractor={(notification) => notification.id}
        renderItem={({ item }) => <NotificationListItem {...notificationRow(item, now, photoSource)} onPress={() => open(item)} />}
        ListEmptyComponent={empty}
        ListFooterComponent={footer}
        onEndReached={list.loadMore}
        onEndReachedThreshold={0.5}
        refreshing={state.request === 'refresh' && state.status === 'loading'}
        onRefresh={() => {
          list.refresh();
          // The badge's counts too; the list is already loading.
          notificationsStore.invalidate();
        }}
        // The rows pad themselves: their text lines up with the title.
        style={{ marginHorizontal: -spacing[300] }}
        contentContainerStyle={{ paddingTop: spacing[200], paddingBottom: spacing[500] }}
      />
    </Screen>
  );
}
