import type {QueryClient} from '@tanstack/react-query';

/** A comment or reply that wasn't posted, with its text to be written again. */
export interface UnsentComment {
  body: string;
  /** Why it wasn't posted, for under the editor. */
  error: string;
  /** The key of an attempt that may have posted it anyway: sending the same text reuses it. */
  idempotencyKey: string | null;
}

type Receiver = (comment: UnsentComment) => void;

// The composers open now, per query client: one for each post's comments and each thread.
const openComposers = new WeakMap<QueryClient, Map<string, Receiver>>();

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
  receive: Receiver
): () => void {
  let composers = openComposers.get(queryClient);
  if (!composers) {
    composers = new Map();
    openComposers.set(queryClient, composers);
  }
  const id = composerId(postId, parentId);
  composers.set(id, receive);
  return () => {
    if (composers.get(id) === receive) composers.delete(id);
  };
}

/**
 * Gives back a comment that wasn't posted: to its composer if one is open, or else keeps it
 * until one opens (see `keptUnsentComment`). Returns whether an open composer took it.
 */
export function returnUnsentComment(
  queryClient: QueryClient,
  postId: string,
  parentId: string | null,
  comment: UnsentComment
): boolean {
  const receive = openComposers.get(queryClient)?.get(composerId(postId, parentId));
  if (receive) {
    receive(comment);
    return true;
  }
  // Nothing watches the query, so the client would drop it after five minutes without this.
  queryClient.setQueryDefaults(['unsent-comment'], {gcTime: Infinity, staleTime: Infinity});
  queryClient.setQueryData<UnsentComment>(unsentCommentKey(postId, parentId), kept =>
    kept
      ? // Both texts, and no key: together they're a new comment.
        {body: `${kept.body}\n\n${comment.body}`, error: comment.error, idempotencyKey: null}
      : comment
  );
  return false;
}

/** The comment kept for a composer while it was closed, if there is one. */
export function keptUnsentComment(
  queryClient: QueryClient,
  postId: string,
  parentId: string | null
): UnsentComment | null {
  return queryClient.getQueryData<UnsentComment>(unsentCommentKey(postId, parentId)) ?? null;
}

/** Forgets the comment kept for a composer, once the composer has it. */
export function dropUnsentComment(
  queryClient: QueryClient,
  postId: string,
  parentId: string | null
): void {
  queryClient.removeQueries({queryKey: unsentCommentKey(postId, parentId), exact: true});
}
