import type {UnreadCounts} from '@beacon/core';
import {type QueryClient, useMutation, useQueryClient} from '@tanstack/react-query';
import {errorMessage} from '../lib/errors';
import {notificationKeys, notificationsApi, writeReadAt} from '../lib/notifications';
import {toast} from '../lib/toast';
import {announce} from '../ui/announce';

/**
 * Stops loading the list and the counts, so an answer already on its way can't undo what's about to
 * be shown.
 */
async function holdNotifications(queryClient: QueryClient) {
  await queryClient.cancelQueries({queryKey: notificationKeys.all});
}

function setCounts(queryClient: QueryClient, update: (counts: UnreadCounts) => UnreadCounts) {
  queryClient.setQueryData<UnreadCounts>(notificationKeys.unreadCounts(), counts =>
    counts ? update(counts) : counts
  );
}

/**
 * Marks one notification read as it's opened: at once in the list and the badges, then on the
 * server, whose counts then stand. It goes on after the page has gone (opening one leaves it). If
 * it fails, the notification is unread again and everything is loaded afresh; it's not worth a
 * message on the page the reader went to.
 */
export function useMarkNotificationRead() {
  const queryClient = useQueryClient();
  const {mutate} = useMutation({
    mutationFn: (id: string) => notificationsApi.markRead(id),
    onMutate: async id => {
      await holdNotifications(queryClient);
      const changed = writeReadAt(
        queryClient,
        notification => notification.id === id && notification.readAt === null,
        new Date().toISOString()
      );
      // 100 stands for "99+": one fewer may still be 100 or more.
      if (changed.length > 0) {
        setCounts(queryClient, counts => ({
          ...counts,
          notifications:
            counts.notifications >= 100
              ? counts.notifications
              : Math.max(0, counts.notifications - 1)
        }));
      }
    },
    onSuccess: counts => queryClient.setQueryData(notificationKeys.unreadCounts(), counts),
    onError: (_error, id) => {
      writeReadAt(queryClient, notification => notification.id === id, null);
      void queryClient.invalidateQueries({queryKey: notificationKeys.all});
    }
  });
  return mutate;
}

/**
 * "Mark all as read": every notification up to and including `upTo` (the newest shown, so any
 * that arrived since stay unread), at once in the list and the badges, then on the server. Screen
 * readers hear when it's done. If it fails, they're unread again, and a toast says why.
 */
export function useMarkAllNotificationsRead() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (upTo: string) => notificationsApi.markAllRead({upTo}),
    onMutate: async upTo => {
      await holdNotifications(queryClient);
      const counts = queryClient.getQueryData<UnreadCounts>(notificationKeys.unreadCounts());
      // IDs are UUIDv7s, the same length in lowercase hex, so they sort in time order as text.
      const changed = writeReadAt(
        queryClient,
        notification => notification.readAt === null && notification.id <= upTo,
        new Date().toISOString()
      );
      setCounts(queryClient, current => ({...current, notifications: 0}));
      return {changed, counts};
    },
    onSuccess: counts => {
      queryClient.setQueryData(notificationKeys.unreadCounts(), counts);
      announce('All notifications marked as read.');
    },
    onError: (error, _upTo, context) => {
      const changed = new Set(context?.changed);
      writeReadAt(queryClient, notification => changed.has(notification.id), null);
      if (context?.counts) {
        queryClient.setQueryData(notificationKeys.unreadCounts(), context.counts);
      }
      toast('negative', `Your notifications weren’t marked as read. ${errorMessage(error)}`);
    }
  });
}
