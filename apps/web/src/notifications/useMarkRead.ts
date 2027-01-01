import type {Notification, UnreadCounts} from '@beacon/core';
import {type QueryClient, useMutation, useQueryClient} from '@tanstack/react-query';
import {errorMessage} from '../lib/errors';
import {notificationKeys, notificationsApi, writeReadAt} from '../lib/notifications';
import {toast} from '../lib/toast';
import {announce} from '../ui/announce';

const LIST_KEY = notificationKeys.list()[1];
const COUNTS_KEY = notificationKeys.unreadCounts()[1];

/** What a request to mark read shows before the server answers. */
interface Marked {
  /** The notifications it marks read. */
  pick: (notification: Notification) => boolean;
  readAt: string;
  /** The badges' counts it shows meanwhile. */
  counts: UnreadCounts | undefined;
}

/**
 * Keeps `marked` on screen while the request is on its way: whatever arrives for the list or the
 * counts meanwhile (a refresh when the window regains focus, the minute's check, "Show more") may
 * predate the request, so it's shown marked too. Nothing is cancelled, so a page the reader asked
 * for still arrives. The server's answer settles it. Returns a function that stops.
 */
function keepMarked(queryClient: QueryClient, marked: Marked): () => void {
  return queryClient.getQueryCache().subscribe(event => {
    if (event.type !== 'updated' || event.action.type !== 'success' || event.action.manual) return;
    const [scope, part] = event.query.queryKey;
    if (scope !== notificationKeys.all[0]) return;
    if (part === LIST_KEY) writeReadAt(queryClient, marked.pick, marked.readAt);
    if (part === COUNTS_KEY && marked.counts) {
      queryClient.setQueryData(notificationKeys.unreadCounts(), marked.counts);
    }
  });
}

/** Shows `pick`'s notifications read, and `counts` (from what's shown now) on the badges. */
function showMarked(
  queryClient: QueryClient,
  pick: Marked['pick'],
  counts: (shown: UnreadCounts, changed: readonly string[]) => UnreadCounts
): Marked & {changed: string[]; before: UnreadCounts | undefined} {
  const readAt = new Date().toISOString();
  const changed = writeReadAt(queryClient, pick, readAt);
  const before = queryClient.getQueryData<UnreadCounts>(notificationKeys.unreadCounts());
  const after = before && counts(before, changed);
  if (after) queryClient.setQueryData(notificationKeys.unreadCounts(), after);
  return {pick, readAt, counts: after, changed, before};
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
    onMutate: id => {
      const marked = showMarked(
        queryClient,
        notification => notification.id === id && notification.readAt === null,
        // 100 stands for "99+": one fewer may still be 100 or more.
        (counts, changed) =>
          changed.length === 0 || counts.notifications >= 100
            ? counts
            : {...counts, notifications: Math.max(0, counts.notifications - 1)}
      );
      return {stop: keepMarked(queryClient, marked)};
    },
    onSuccess: counts => queryClient.setQueryData(notificationKeys.unreadCounts(), counts),
    onError: (_error, id, context) => {
      context?.stop();
      writeReadAt(queryClient, notification => notification.id === id, null);
      void queryClient.invalidateQueries({queryKey: notificationKeys.all});
    },
    onSettled: (_data, _error, _id, context) => context?.stop()
  });
  return mutate;
}

/**
 * "Mark all as read": every notification up to and including `upTo` (the newest shown, so any
 * that arrived since stay unread), at once in the list and the badges, then on the server. Screen
 * readers hear when it's done, and the list is loaded afresh to match the server. If it fails,
 * they're unread again, a toast says why, and everything is loaded afresh.
 */
export function useMarkAllNotificationsRead() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (upTo: string) => notificationsApi.markAllRead({upTo}),
    onMutate: upTo => {
      // IDs are UUIDv7s, the same length in lowercase hex, so they sort in time order as text.
      const marked = showMarked(
        queryClient,
        notification => notification.readAt === null && notification.id <= upTo,
        counts => ({...counts, notifications: 0})
      );
      return {
        changed: marked.changed,
        counts: marked.before,
        stop: keepMarked(queryClient, marked)
      };
    },
    onSuccess: counts => {
      queryClient.setQueryData(notificationKeys.unreadCounts(), counts);
      announce('All notifications marked as read.');
    },
    onError: (error, _upTo, context) => {
      context?.stop();
      const changed = new Set(context?.changed);
      writeReadAt(queryClient, notification => changed.has(notification.id), null);
      if (context?.counts) {
        queryClient.setQueryData(notificationKeys.unreadCounts(), context.counts);
      }
      toast('negative', `Your notifications weren’t marked as read. ${errorMessage(error)}`);
      void queryClient.invalidateQueries({queryKey: notificationKeys.all});
    },
    onSettled: (_counts, _error, _upTo, context) => {
      context?.stop();
      void queryClient.invalidateQueries({queryKey: notificationKeys.list()});
    }
  });
}
