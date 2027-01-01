// Brings the comment a link points to into a post's comment thread (commentTarget.ts): asks the
// thread for one page at a time as each answer arrives, and names the comment's row once it's
// there. Only once, so a refresh afterwards leaves the reader where they are.

import { useEffect, useRef, useState } from 'react';
import { nextTargetStep, type CommentTarget, type TargetSearch } from './commentTarget';
import type { CommentThread } from './useCommentThread';

type ThreadControls = Pick<CommentThread, 'state' | 'loadOlder' | 'showReplies' | 'moreReplies'>;

/** The key of the target comment's row once it's in the thread; null until then, or if it can't be found. */
export function useCommentTarget({ state, loadOlder, showReplies, moreReplies }: ThreadControls, target: CommentTarget | null): string | null {
  const [found, setFound] = useState<string | null>(null);
  const finished = useRef(false);
  const search = useRef<TargetSearch>({ olderPages: 0, replyPages: 0 });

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
        showReplies(step.parentId);
        return;
      case 'more-replies':
        search.current = { ...search.current, replyPages: search.current.replyPages + 1 };
        moreReplies(step.parentId);
        return;
      case 'found':
        finished.current = true;
        setFound(step.key);
        return;
      case 'not-found':
        finished.current = true;
        return;
    }
  }, [state, target, loadOlder, showReplies, moreReplies]);

  return found;
}
