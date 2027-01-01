import {type Post, SEEN_LIMITS} from '@beacon/core';
import {type QueryClient, useQueryClient} from '@tanstack/react-query';
import {type Ref, useCallback, useEffect, useState} from 'react';
import {engagementApi} from '../../lib/engagementApi';
import {sessionQueryKey, useCurrentUser} from '../../lib/session';
import {useInView} from '../useInView';
import {sendAsMutation} from '../../lib/sendAsMutation';
import {ViewReporter} from './views';

/** One reporter per signed-in person (and per query client, so each test has its own). */
const reporters = new WeakMap<
  QueryClient,
  {userId: string; reporter: ViewReporter; stop: () => void}
>();

function reporterFor(queryClient: QueryClient, userId: string): ViewReporter {
  let entry = reporters.get(queryClient);
  if (entry?.userId !== userId) {
    // Someone else signed in: nothing of the last session's goes with theirs.
    entry?.stop();
    const reporter = new ViewReporter((postIds, options) =>
      sendAsMutation(queryClient, () => engagementApi.reportViews(postIds, options))
    );
    const stopFlushing = reporter.flushWhenHidden();
    // Signing out forgets the session, and with it the views still waiting to be sent.
    const stopWatching = queryClient.getQueryCache().subscribe(event => {
      if (event.type !== 'removed' || event.query.queryKey[0] !== sessionQueryKey[0]) return;
      created.stop();
      if (reporters.get(queryClient) === created) reporters.delete(queryClient);
    });
    const created = {
      userId,
      reporter,
      stop: () => {
        stopWatching();
        stopFlushing();
        reporter.stop();
      }
    };
    entry = created;
    reporters.set(queryClient, entry);
  }
  return entry.reporter;
}

/** Whether `userId` has reported `postId` already this session (without starting a reporter). */
function isReported(queryClient: QueryClient, userId: string, postId: string): boolean {
  const entry = reporters.get(queryClient);
  return entry?.userId === userId && entry.reporter.hasReported(postId);
}

type Author = Pick<Post, 'id' | 'author'>;

/**
 * A ref for a post's article that reports the post as seen once at least half of it has been on
 * screen for a second (see SEEN_LIMITS). Never the reader's own posts. `articleRef` is kept too.
 */
export function useViewReport(
  post: Author,
  articleRef?: Ref<HTMLElement>
): (element: HTMLElement | null) => void {
  const queryClient = useQueryClient();
  const readerId = useCurrentUser()?.id;
  const postId = post.id;
  // Reported once a session: after that it isn't watched any more.
  const [isDone, setDone] = useState(
    () => readerId !== undefined && isReported(queryClient, readerId, postId)
  );
  const watch = useInView(
    () => {
      if (!readerId) return;
      reporterFor(queryClient, readerId).report(postId);
      setDone(true);
    },
    {
      enabled: readerId !== undefined && readerId !== post.author.id && !isDone,
      visibleFraction: SEEN_LIMITS.visibleFraction,
      visibleMs: SEEN_LIMITS.visibleMs
    }
  );
  return useCallback(
    (element: HTMLElement | null) => {
      watch(element);
      if (typeof articleRef === 'function') articleRef(element);
      else if (articleRef) articleRef.current = element;
    },
    [watch, articleRef]
  );
}

/** Reports a post as seen when its own page opens (not the reader's own). */
export function useReportViewOnOpen(post: Author | undefined): void {
  const queryClient = useQueryClient();
  const readerId = useCurrentUser()?.id;
  const postId = post?.id;
  const authorId = post?.author.id;
  useEffect(() => {
    if (!readerId || !postId || authorId === readerId) return;
    reporterFor(queryClient, readerId).report(postId);
  }, [queryClient, readerId, postId, authorId]);
}
