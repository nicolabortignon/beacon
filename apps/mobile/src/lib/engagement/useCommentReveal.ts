// Shows the comment a link points to on a post's screen (a notification): finds it in the thread
// (useCommentTarget), scrolls the list to it, and names the row screen readers should move to. The
// reader comes first: once they scroll, type or press something (`takeOver`), it stops looking and
// neither scrolls nor moves focus. Focus is let go once taken, after FOCUS_TIMEOUT_MS, or when the row
// can't be scrolled to.

import { useCallback, useEffect, useRef, useState } from 'react';
import type { CommentTarget } from './commentTarget';
import type { ThreadRow } from './thread';
import { useCommentTarget } from './useCommentTarget';
import type { CommentThread } from './useCommentThread';

/** How long screen readers may be moved to the comment after it's found. */
export const FOCUS_TIMEOUT_MS = 2_000;
/** Where the comment sits once scrolled to: near the top, under the header. */
const VIEW_POSITION = 0.2;
/** Tries after the first to scroll to a row the list hasn't measured yet. */
const SCROLL_RETRIES = 3;
const SCROLL_RETRY_MS = 100;

/** The parts of a FlatList this uses. */
export interface CommentScroller {
  scrollToIndex(params: { index: number; viewPosition: number; animated: boolean }): void;
  scrollToOffset(params: { offset: number; animated: boolean }): void;
}

type ThreadControls = Pick<CommentThread, 'state' | 'rows' | 'loadOlder' | 'showReplies' | 'moreReplies'>;

export interface CommentReveal {
  /** The row screen readers should move to, until it has (`tookFocus`) or the reveal lets go. */
  readonly focusKey: string | null;
  readonly tookFocus: () => void;
  /** The reader scrolled, typed or pressed something: stop looking, and leave the list and focus alone. */
  readonly takeOver: () => void;
  /** For the list's `onScrollToIndexFailed`. */
  readonly scrollFailed: (info: { index: number; averageItemLength: number }) => void;
}

export function useCommentReveal(thread: ThreadControls, target: CommentTarget | null, list: { readonly current: CommentScroller | null }): CommentReveal {
  const { key, stop } = useCommentTarget(thread, target);
  const tookOver = useRef(false);
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const rows = useRef<readonly ThreadRow[]>(thread.rows);
  useEffect(() => {
    rows.current = thread.rows;
  });

  // Timers stop with the screen.
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const later = useCallback((run: () => void, ms: number) => {
    const timer = setTimeout(() => {
      timers.current.delete(timer);
      run();
    }, ms);
    timers.current.add(timer);
  }, []);
  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const timer of pending) clearTimeout(timer);
      pending.clear();
    };
  }, []);

  const letGo = useCallback(() => setFocusKey(null), []);

  useEffect(() => {
    if (key === null || tookOver.current) return;
    const index = rows.current.findIndex((row) => row.key === key);
    if (index < 0) return;
    list.current?.scrollToIndex({ index, viewPosition: VIEW_POSITION, animated: true });
    setFocusKey(key);
    later(letGo, FOCUS_TIMEOUT_MS);
  }, [key, list, later, letGo]);

  const takeOver = useCallback(() => {
    if (tookOver.current) return;
    tookOver.current = true;
    stop();
    setFocusKey(null);
  }, [stop]);

  // Rows further down than those measured so far can't be scrolled to directly: get near, then try again.
  const retries = useRef(0);
  const scrollFailed = useCallback(
    ({ index, averageItemLength }: { index: number; averageItemLength: number }) => {
      if (tookOver.current) return;
      list.current?.scrollToOffset({ offset: averageItemLength * index, animated: false });
      if (retries.current >= SCROLL_RETRIES) {
        setFocusKey(null);
        return;
      }
      retries.current += 1;
      later(() => {
        if (!tookOver.current) list.current?.scrollToIndex({ index, viewPosition: VIEW_POSITION, animated: true });
      }, SCROLL_RETRY_MS);
    },
    [list, later],
  );

  return { focusKey, tookFocus: letGo, takeOver, scrollFailed };
}
