// Brings the comment a link points to into a post's comment thread (commentTarget.ts): asks the
// thread for one page at a time as each answer arrives, and names the comment's row once it's
// there. Only once, so a refresh afterwards leaves the reader where they are. It stops when the
// reader takes over (`stop`) and after SEARCH_TIMEOUT_MS, so it never pulls the list about late.

import { useCallback, useEffect, useRef, useState } from 'react';
import { nextTargetStep, type CommentTarget, type TargetSearch } from './commentTarget';
import type { CommentThread } from './useCommentThread';

/** How long the search may take in all, from the screen opening. */
export const SEARCH_TIMEOUT_MS = 8_000;

type ThreadControls = Pick<CommentThread, 'state' | 'loadOlder' | 'showReplies' | 'moreReplies'>;

export interface CommentTargetSearch {
  /** The key of the target comment's row once it's in the thread; null until then, or if it can't be found. */
  readonly key: string | null;
  /** The reader has taken over: look no further. */
  readonly stop: () => void;
}

export function useCommentTarget({ state, loadOlder, showReplies, moreReplies }: ThreadControls, target: CommentTarget | null): CommentTargetSearch {
  const [key, setKey] = useState<string | null>(null);
  const finished = useRef(false);
  const search = useRef<TargetSearch>({ olderPages: 0, replyPages: 0, openedThread: null });
  const stop = useCallback(() => {
    finished.current = true;
  }, []);

  useEffect(() => {
    if (target === null) return;
    const timer = setTimeout(stop, SEARCH_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [target, stop]);

  useEffect(() => {
    if (finished.current || target === null) return;
    const step = nextTargetStep(state, target, search.current);
    switch (step.kind) {
      case 'wait':
        return;
      case 'older':
        search.current = { ...search.current, olderPages: search.current.olderPages + 1 };
        loadOlder();
        return;
      case 'show-replies':
        search.current = { ...search.current, openedThread: step.parentId };
        showReplies(step.parentId);
        return;
      case 'more-replies':
        search.current = { ...search.current, replyPages: search.current.replyPages + 1 };
        moreReplies(step.parentId);
        return;
      case 'found':
        finished.current = true;
        setKey(step.key);
        return;
      case 'not-found':
        finished.current = true;
        return;
    }
  }, [state, target, loadOlder, showReplies, moreReplies]);

  return { key, stop };
}
