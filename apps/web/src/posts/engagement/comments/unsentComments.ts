import type {SessionResponse} from '@beacon/core';
import type {QueryClient} from '@tanstack/react-query';
import {sessionQueryKey} from '../../../lib/session';

/** A comment or reply that wasn't posted, with its text to be written again. */
export interface UnsentComment {
  body: string;
  /** Why it wasn't posted, for under the editor. */
  error: string;
  /** The key of an attempt that may have posted it anyway: sending the same text reuses it. */
  idempotencyKey: string | null;
  /** Who wrote it: it's only ever given back to them. */
  userId: string;
}

interface Composer {
  /** Who's writing in it. */
  userId: string;
  receive: (comment: UnsentComment) => void;
}

// The composers open now, per query client: one for each post's comments and each thread.
const openComposers = new WeakMap<QueryClient, Map<string, Composer>>();

function composerId(postId: string, parentId: string | null): string {
  return `${postId} ${parentId ?? ''}`;
}

/**
 * Where a composer's unsent comment waits while the composer is closed. It's account data, so
 * it goes when the reader signs out, with the rest of the query cache.
 */
export function unsentCommentKey(postId: string, parentId: string | null) {
  return ['unsent-comment', postId, parentId] as const;
}

/**
 * Registers the open composer for a post's comments (`parentId` null) or a thread's replies, to
 * be handed the comments that come back unsent, even after the composer that sent them has
 * closed. Returns the function that unregisters it.
 */
export function openComposer(
  queryClient: QueryClient,
  postId: string,
  parentId: string | null,
  composer: Composer
): () => void {
  let composers = openComposers.get(queryClient);
  if (!composers) {
    composers = new Map();
    openComposers.set(queryClient, composers);
  }
  const id = composerId(postId, parentId);
  composers.set(id, composer);
  return () => {
    if (composers.get(id) === composer) composers.delete(id);
  };
}

/**
 * What became of a comment given back: an open composer `taken` it, it's `kept` until one opens,
 * or it's `dropped` because its writer is no longer signed in.
 */
export type ReturnedComment = 'taken' | 'kept' | 'dropped';

/**
 * Gives back a comment that wasn't posted: to its composer if one is open for its writer, or
 * else keeps it until one opens (see `keptUnsentComment`). It's kept only while its writer is
 * the one signed in, so nothing of theirs stays for whoever signs in next.
 */
export function returnUnsentComment(
  queryClient: QueryClient,
  postId: string,
  parentId: string | null,
  comment: UnsentComment
): ReturnedComment {
  const composer = openComposers.get(queryClient)?.get(composerId(postId, parentId));
  if (composer?.userId === comment.userId) {
    composer.receive(comment);
    return 'taken';
  }
  const session = queryClient.getQueryData<SessionResponse>(sessionQueryKey);
  if (session?.user.id !== comment.userId) return 'dropped';
  // Nothing watches the query, so the client would drop it after five minutes without this.
  queryClient.setQueryDefaults(['unsent-comment'], {gcTime: Infinity, staleTime: Infinity});
  queryClient.setQueryData<UnsentComment>(unsentCommentKey(postId, parentId), kept =>
    kept?.userId === comment.userId
      ? // Both texts, and no key: together they're a new comment.
        {...comment, body: `${kept.body}\n\n${comment.body}`, idempotencyKey: null}
      : comment
  );
  return 'kept';
}

/** The comment `userId` wrote that was kept for a composer while it was closed, if any. */
export function keptUnsentComment(
  queryClient: QueryClient,
  postId: string,
  parentId: string | null,
  userId: string | undefined
): UnsentComment | null {
  const kept = queryClient.getQueryData<UnsentComment>(unsentCommentKey(postId, parentId));
  return kept && kept.userId === userId ? kept : null;
}

/** Forgets the comment kept for a composer, once the composer has it. */
export function dropUnsentComment(
  queryClient: QueryClient,
  postId: string,
  parentId: string | null
): void {
  queryClient.removeQueries({queryKey: unsentCommentKey(postId, parentId), exact: true});
}
