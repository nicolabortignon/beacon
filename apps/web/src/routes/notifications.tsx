import {
  Button,
  ButtonGroup,
  Content,
  Heading,
  IllustratedMessage,
  InlineAlert,
  ListViewContext
} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useInfiniteQuery, useQuery, useQueryClient} from '@tanstack/react-query';
import {useEffect, useRef} from 'react';
import {PageLayout} from '../app/PageLayout';
import {errorMessage} from '../lib/errors';
import {notificationKeys, notificationsQuery, unreadCountsQuery} from '../lib/notifications';
import {useShowMore} from '../lib/useShowMore';
import {notificationItem} from '../notifications/notificationItem';
import {useMarkAllNotificationsRead, useMarkNotificationRead} from '../notifications/useMarkRead';
import {NotificationList} from '../ui/NotificationList';
import {useUnreadCounts} from '../ui/unread';

// The list, then "Show more" under it; neither widens the page.
const listArea = style({display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0});

/**
 * The reader's notifications, newest first, a page at a time. Opening one (a click, or Enter on
 * the list) goes to its post or comment and marks it read; "Mark all as read" marks everything up
 * to the newest shown.
 *
 * The list is as tall as its rows and the window scrolls, so more load from "Show more" under it
 * (see useShowMore), never as the list scrolls. It's loaded afresh when the page opens, when the
 * window regains focus, and when the unread count rises while it's open.
 */
export function NotificationsPage() {
  const notifications = useInfiniteQuery(notificationsQuery);
  const shown = notifications.data?.pages.flatMap(page => page.items) ?? [];
  const area = useRef<HTMLDivElement>(null);
  const {showMore, controls} = useShowMore(notifications, shown, area);
  const markRead = useMarkNotificationRead();
  const markAll = useMarkAllNotificationsRead();
  useRefreshWhenMoreArrive();

  const newest = shown[0];
  // Unread ones may be further down than those shown: marking all reaches them too.
  const unreadCount = useUnreadCounts().notifications;
  const hasUnread =
    shown.some(notification => notification.readAt === null) ||
    (newest !== undefined && unreadCount > 0);

  function open(id: string) {
    const notification = shown.find(candidate => candidate.id === id);
    if (notification?.readAt === null) markRead(id);
  }

  function markAllRead() {
    if (!newest) return;
    markAll.mutate(newest.id);
    // The button goes with the last unread notification: focus goes to the first one instead.
    requestAnimationFrame(() => area.current?.querySelector<HTMLElement>('[role="row"]')?.focus());
  }

  return (
    <PageLayout
      title="Notifications"
      isNarrow
      actions={
        hasUnread && (
          <Button variant="secondary" onPress={markAllRead}>
            Mark all as read
          </Button>
        )
      }>
      <div ref={area} className={listArea}>
        {notifications.isError && shown.length === 0 ? (
          <IllustratedMessage styles={style({marginY: 32})}>
            <Heading>Your notifications couldn’t be loaded</Heading>
            <Content>{errorMessage(notifications.error)}</Content>
            <ButtonGroup>
              <Button variant="secondary" onPress={() => void notifications.refetch()}>
                Try again
              </Button>
            </ButtonGroup>
          </IllustratedMessage>
        ) : (
          // NotificationList has no onAction of its own yet, so the S2 ListView inside it takes
          // one from its context. No `onLoadMore`: see useShowMore.
          <ListViewContext value={{onAction: key => open(String(key))}}>
            <NotificationList
              items={shown.map(notificationItem)}
              loadingState={notifications.isPending ? 'loading' : 'idle'}
            />
          </ListViewContext>
        )}
        {notifications.hasNextPage && (
          <div ref={controls}>
            {notifications.isFetchNextPageError ? (
              <InlineAlert variant="negative">
                <Heading>More notifications couldn’t be loaded</Heading>
                <Content>
                  {errorMessage(notifications.error)}{' '}
                  <Button
                    variant="secondary"
                    isPending={notifications.isFetchingNextPage}
                    onPress={showMore}>
                    Try again
                  </Button>
                </Content>
              </InlineAlert>
            ) : (
              <Button
                variant="secondary"
                isPending={notifications.isFetchingNextPage}
                onPress={showMore}>
                Show more notifications
              </Button>
            )}
          </div>
        )}
      </div>
    </PageLayout>
  );
}

/**
 * Loads the list afresh when the server's unread count (checked every minute) rises: more have
 * arrived. Not when the first count arrives; the list is loading then anyway.
 */
function useRefreshWhenMoreArrive() {
  const queryClient = useQueryClient();
  const unread = useQuery(unreadCountsQuery).data?.notifications;
  const previous = useRef(unread);
  useEffect(() => {
    if (unread !== undefined && previous.current !== undefined && unread > previous.current) {
      void queryClient.invalidateQueries({queryKey: notificationKeys.list()});
    }
    previous.current = unread;
  }, [unread, queryClient]);
}
