import type {Comment, CommentsPage, RepliesPage} from '@beacon/core';
import {
  type InfiniteData,
  infiniteQueryOptions,
  type QueryClient,
  type QueryFilters
} from '@tanstack/react-query';
import {engagementApi} from '../../../lib/engagementApi';
import {patchCachedPost, postFilters} from '../postCache';

/**
 * Open comments are checked again this often while the realtime stream isn't live, and when the
 * window regains focus. While it is, its events have them loaded again and this is a fallback (see
 * live/).
 */
export const COMMENTS_POLL_MS = 60_000;

export const commentKeys = {
  list: (postId: string) => ['comments', postId] as const,
  replies: (commentId: string) => ['comment-replies', commentId] as const
};

/** Keys of the mutations that change comments, for telling whether one is on its way. */
export const commentMutationKeys = {
  delete: (commentId: string) => ['delete-comment', commentId] as const
};

/** Whether the reader is deleting this comment here, and it isn't all done yet. */
export function isDeletingComment(queryClient: QueryClient, commentId: string): boolean {
  return queryClient.isMutating({mutationKey: commentMutationKeys.delete(commentId)}) > 0;
}

/** Top-level comments: the newest page first, each page oldest first. */
export type CommentsData = InfiniteData<CommentsPage, string | null>;
/** A thread's replies, oldest first. */
export type RepliesData = InfiniteData<RepliesPage, string | null>;

export function commentsQuery(postId: string) {
  return infiniteQueryOptions({
    queryKey: commentKeys.list(postId),
    queryFn: ({pageParam, signal}) => engagementApi.comments(postId, {before: pageParam}, signal),
    initialPageParam: null as string | null,
    getNextPageParam: page => page.olderCursor,
    staleTime: COMMENTS_POLL_MS,
    refetchInterval: COMMENTS_POLL_MS
  });
}

export function repliesQuery(commentId: string) {
  return infiniteQueryOptions({
    queryKey: commentKeys.replies(commentId),
    queryFn: ({pageParam, signal}) =>
      engagementApi.replies(commentId, {cursor: pageParam}, signal),
    initialPageParam: null as string | null,
    getNextPageParam: page => page.nextCursor,
    staleTime: COMMENTS_POLL_MS,
    refetchInterval: COMMENTS_POLL_MS
  });
}

/** Each comment once: a page loaded later can bring one that was added here already. */
function once(comments: Comment[]): Comment[] {
  const seen = new Set<string>();
  return comments.filter(comment => !seen.has(comment.id) && seen.add(comment.id));
}

/** Top-level comments as they're read: oldest first. */
export function commentsInOrder(data: CommentsData | undefined): Comment[] {
  return once(data ? [...data.pages].reverse().flatMap(page => page.items) : []);
}

/**
 * A thread's replies, oldest first. A reply written before the rest of the thread has loaded
 * shows at the end of what has; when the page that has it loads, it moves to its place there.
 */
export function repliesInOrder(data: RepliesData | undefined): Comment[] {
  const replies = data ? data.pages.flatMap(page => page.items) : [];
  const last = new Map(replies.map((reply, index) => [reply.id, index]));
  return replies.filter((reply, index) => last.get(reply.id) === index);
}

/** A comment on its way to the server has this ID until the server answers. */
export function pendingCommentId(idempotencyKey: string): string {
  return `pending:${idempotencyKey}`;
}

export function isPendingComment(comment: Pick<Comment, 'id'>): boolean {
  return comment.id.startsWith('pending:');
}

/** Where a comment is listed: among the post's comments, or in its thread. */
type Place = Pick<Comment, 'postId' | 'parentId'>;

/** The list a comment is in, for cancelling its fetches before it changes (see writeOverFetches). */
export function listFilter({postId, parentId}: Place): QueryFilters {
  return {
    queryKey: parentId === null ? commentKeys.list(postId) : commentKeys.replies(parentId),
    exact: true
  };
}

/** What adding or deleting a comment changes: its list, the post's comments (counts) and the post. */
export function commentFilters(place: Place): QueryFilters[] {
  return [
    ...postFilters(place.postId),
    {queryKey: commentKeys.list(place.postId), exact: true},
    ...(place.parentId === null ? [] : [listFilter(place)])
  ];
}

/** Changes the list a comment belongs in, page by page, if it's cached. */
function updateList(
  queryClient: QueryClient,
  {postId, parentId}: Place,
  change: (items: Comment[], page: number, pages: number) => Comment[]
): void {
  const update = <P extends {items: Comment[]}>(data: InfiniteData<P, string | null> | undefined) =>
    data && {
      ...data,
      pages: data.pages.map((page, index) => ({
        ...page,
        items: change(page.items, index, data.pages.length)
      }))
    };
  if (parentId === null) {
    queryClient.setQueryData<CommentsData>(commentKeys.list(postId), update);
  } else {
    queryClient.setQueryData<RepliesData>(commentKeys.replies(parentId), update);
  }
}

/** A post's comment or reply as cached, wherever it's listed, or undefined. */
export function findCachedComment(
  queryClient: QueryClient,
  postId: string,
  commentId: string
): Comment | undefined {
  const lists: ({pages: {items: Comment[]}[]} | undefined)[] = [
    queryClient.getQueryData<CommentsData>(commentKeys.list(postId)),
    ...queryClient
      .getQueriesData<RepliesData>({queryKey: ['comment-replies']})
      .map(([, data]) => data)
  ];
  for (const data of lists) {
    for (const page of data?.pages ?? []) {
      const found = page.items.find(item => item.id === commentId && item.postId === postId);
      if (found) return found;
    }
  }
  return undefined;
}

/** Applies `change` to a comment where it's cached. */
export function patchComment(
  queryClient: QueryClient,
  comment: Pick<Comment, 'id' | 'postId' | 'parentId'>,
  change: (comment: Comment) => Comment
): void {
  updateList(queryClient, comment, items =>
    items.map(item => (item.id === comment.id ? change(item) : item))
  );
}

/**
 * Lists a new comment last: on the newest page of the post's comments, or the last page of its
 * thread. Returns false when that list isn't loaded, so there's nowhere to show it yet.
 */
export function appendComment(queryClient: QueryClient, comment: Comment): boolean {
  const key =
    comment.parentId === null
      ? commentKeys.list(comment.postId)
      : commentKeys.replies(comment.parentId);
  if (queryClient.getQueryData(key) === undefined) return false;
  updateList(queryClient, comment, (items, page, pages) => {
    const isLast = comment.parentId === null ? page === 0 : page === pages - 1;
    return isLast ? [...items, comment] : items;
  });
  return true;
}

/** Puts the server's comment where `pending` was. False when `pending` isn't listed any more. */
export function replaceComment(queryClient: QueryClient, pending: Comment, comment: Comment): boolean {
  let found = false;
  updateList(queryClient, pending, items =>
    items.map(item => {
      if (item.id !== pending.id) return item;
      found = true;
      return comment;
    })
  );
  return found;
}

export function removeComment(
  queryClient: QueryClient,
  comment: Pick<Comment, 'id' | 'postId' | 'parentId'>
): void {
  updateList(queryClient, comment, items => items.filter(item => item.id !== comment.id));
}

/** Changes the visible top-level count that each page of the post's comments carries. */
function changeTotal(queryClient: QueryClient, postId: string, delta: number): void {
  queryClient.setQueryData<CommentsData>(
    commentKeys.list(postId),
    data =>
      data && {
        ...data,
        pages: data.pages.map(page => ({...page, total: Math.max(0, page.total + delta)}))
      }
  );
}

/** Counts a new comment: on the post, and on its thread or among the top-level comments. */
export function commentAdded(queryClient: QueryClient, comment: Comment): void {
  patchCachedPost(queryClient, comment.postId, post => ({
    ...post,
    commentCount: post.commentCount + 1
  }));
  if (comment.parentId === null) {
    changeTotal(queryClient, comment.postId, 1);
  } else {
    patchComment(
      queryClient,
      {id: comment.parentId, postId: comment.postId, parentId: null},
      parent => ({...parent, replyCount: parent.replyCount + 1})
    );
  }
}

/**
 * Uncounts a deleted comment: a top-level one takes its replies with it. `commentCount`, when the
 * server has said what the post's count is now, is used as it is.
 */
export function commentRemoved(
  queryClient: QueryClient,
  comment: Comment,
  {commentCount}: {commentCount?: number} = {}
): void {
  const gone = comment.parentId === null ? 1 + comment.replyCount : 1;
  patchCachedPost(queryClient, comment.postId, post => ({
    ...post,
    commentCount: commentCount ?? Math.max(0, post.commentCount - gone)
  }));
  if (comment.parentId === null) {
    changeTotal(queryClient, comment.postId, -1);
    queryClient.removeQueries({queryKey: commentKeys.replies(comment.id), exact: true});
  } else {
    patchComment(
      queryClient,
      {id: comment.parentId, postId: comment.postId, parentId: null},
      parent => ({...parent, replyCount: Math.max(0, parent.replyCount - 1)})
    );
  }
}
