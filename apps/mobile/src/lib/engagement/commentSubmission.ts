// Sending a comment exactly once, as the post composer sends a post (composer/submission.ts): each
// comment gets its own Idempotency-Key, reused only to retry the very same comment, under the same
// parent, after a failure that leaves it unclear whether it was created. And how a failed send is
// explained: whether trying again can help, and the server's words about the body. Pure, so it can
// be unit-tested in Node.

import type { Comment } from '@beacon/core';
import type { ApiError, ApiResult } from '../api';
import { isKeyRejected, mayHaveBeenCreated, sendFailure, type BodyRejection } from '../composer/submission';
import { apiErrorMessage, type ErrorMessage } from '../messages';

export interface CommentDraft {
  readonly postId: string;
  readonly body: string;
  /** The top-level comment a reply goes under; null for a top-level comment. */
  readonly parentId: string | null;
}

/** A send that may have created the comment although no success came back. */
export interface CommentAttempt extends CommentDraft {
  readonly key: string;
}

export interface CommentSendOutcome {
  readonly result: ApiResult<Comment>;
  /** Kept for retrying the same comment when it's unclear whether it was created; null otherwise. */
  readonly unclear: CommentAttempt | null;
}

const sameComment = (a: CommentDraft, b: CommentDraft) => a.postId === b.postId && a.body === b.body && a.parentId === b.parentId;

/**
 * Creates the comment: with the unclear attempt's key when this is the same comment, otherwise with a
 * new key. A key the server turns down gets one more try with a new key.
 */
export async function sendComment(
  create: (draft: CommentDraft, key: string) => Promise<ApiResult<Comment>>,
  draft: CommentDraft,
  unclear: CommentAttempt | null,
  newKey: () => string,
): Promise<CommentSendOutcome> {
  let key = unclear !== null && sameComment(unclear, draft) ? unclear.key : newKey();
  let result = await create(draft, key);
  if (!result.ok && isKeyRejected(result.error)) {
    key = newKey();
    result = await create(draft, key);
  }
  const maybeCreated = !result.ok && mayHaveBeenCreated(result.error);
  return { result, unclear: maybeCreated ? { ...draft, key } : null };
}

export interface CommentFailure {
  readonly message: ErrorMessage;
  /** Trying again can help: the comment didn't reach the server, or the server was busy. */
  readonly retryable: boolean;
  /** The server refused the body itself (`validation_failed` on `body`), in its words. */
  readonly rejected: BodyRejection | null;
}

/** Why a comment wasn't sent, and whether "Try again" can help. */
export function commentFailure(error: ApiError, body: string): CommentFailure {
  const retryable =
    error.kind !== 'http' || error.status >= 500 || error.status === 429 || error.code === 'rate_limited';
  if (error.kind !== 'http') return { message: apiErrorMessage(error), retryable, rejected: null };
  if (error.code === 'validation_failed') {
    const { rejected, alert } = sendFailure(error, body);
    if (error.fieldErrors.some((problem) => problem.field === 'parentId')) {
      return {
        message: { title: 'The comment you’re replying to was deleted', detail: 'Cancel the reply to post it as a comment instead.' },
        retryable: false,
        rejected,
      };
    }
    return { message: rejected !== null ? { title: 'This comment can’t be sent', detail: rejected.message } : (alert ?? apiErrorMessage(error)), retryable: false, rejected };
  }
  switch (error.code) {
    case 'group_archived':
      return { message: { title: 'This group is archived', detail: 'Nobody can comment on its posts.' }, retryable: false, rejected: null };
    case 'forbidden':
      return { message: { title: 'You can’t comment on this post', detail: 'Only members of its group can comment.' }, retryable: false, rejected: null };
    case 'not_found':
      return { message: { title: 'This post isn’t available any more', detail: 'It may have been deleted.' }, retryable: false, rejected: null };
    default:
      return { message: apiErrorMessage(error), retryable, rejected: null };
  }
}
