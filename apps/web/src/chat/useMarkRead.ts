import {useQueryClient} from '@tanstack/react-query';
import {useCallback, useEffect, useRef, useSyncExternalStore} from 'react';
import {chatApi, chatKeys} from '../lib/chat';
import {sendAsMutation} from '../lib/sendAsMutation';
import {writeOverFetches} from '../posts/engagement/cacheWrites';
import {markedRead} from './chatCache';

/** A conversation is marked read at most this often (Arcturus asks for once a second). */
export const MARK_READ_INTERVAL_MS = 1000;

/** Whether the tab is visible, kept up to date. */
export function useDocumentVisible(): boolean {
  const subscribe = useCallback((onChange: () => void) => {
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, []);
  return useSyncExternalStore(subscribe, () => document.visibilityState === 'visible');
}

export interface MarkReadTarget {
  /** The newest message from the server in the conversation, if it has one. */
  newest: {id: string; isOwn: boolean} | undefined;
  /** The newest message the reader has read, as the server last said. */
  lastReadMessageId: string | null | undefined;
}

/**
 * Marks the open conversation read up to its newest message whenever that's someone else's and
 * isn't known to be read: when it opens with unread messages, and as messages arrive. Not while
 * the tab is hidden: coming back marks what arrived. At most once a second: the first goes at
 * once, and later ones wait for the second to be up, then send the newest. Leaving sends one
 * that's waiting at once, so the list it returns to is right. The server's counts go to the badge.
 * Failures are left for the next message or visit.
 */
export function useMarkRead(conversationId: string, {newest, lastReadMessageId}: MarkReadTarget) {
  const queryClient = useQueryClient();
  const isVisible = useDocumentVisible();
  const state = useRef({
    conversationId,
    /** The last message marked (or being marked) from here. */
    marked: null as string | null,
    /** Waiting for the second to be up. */
    pending: null as string | null,
    lastSentAt: Number.NEGATIVE_INFINITY,
    timer: undefined as ReturnType<typeof setTimeout> | undefined
  });

  const flush = useCallback(() => {
    const current = state.current;
    const upTo = current.pending;
    if (!upTo) return;
    current.pending = null;
    current.marked = upTo;
    current.lastSentAt = Date.now();
    const id = current.conversationId;
    sendAsMutation(queryClient, () => chatApi.markRead(id, upTo)).then(
      counts =>
        writeOverFetches(
          queryClient,
          [{queryKey: chatKeys.list(), exact: true}],
          () => markedRead(queryClient, id, upTo, counts),
          {redoRefetches: true}
        ),
      () => {
        if (current.marked === upTo) current.marked = null;
      }
    );
  }, [queryClient]);

  const isNeeded =
    newest !== undefined &&
    !newest.isOwn &&
    newest.id !== lastReadMessageId &&
    newest.id !== state.current.marked;
  const target = isNeeded ? newest.id : null;

  useEffect(() => {
    if (!target || !isVisible) return;
    const current = state.current;
    current.pending = target;
    if (current.timer) return;
    const wait = current.lastSentAt + MARK_READ_INTERVAL_MS - Date.now();
    if (wait <= 0) {
      flush();
      return;
    }
    current.timer = setTimeout(() => {
      current.timer = undefined;
      flush();
    }, wait);
  }, [target, isVisible, flush]);

  useEffect(
    () => () => {
      const current = state.current;
      if (!current.timer) return;
      clearTimeout(current.timer);
      current.timer = undefined;
      flush();
    },
    [flush]
  );
}
