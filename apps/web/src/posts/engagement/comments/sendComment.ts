import {ApiError} from '@beacon/api';
import {type Comment, IDEMPOTENCY_KEY_HEADER, type UserSummary} from '@beacon/core';
import type {QueryClient} from '@tanstack/react-query';
import {engagementApi} from '../../../lib/engagementApi';
import {errorMessage} from '../../../lib/errors';
import {formatWait} from '../../../lib/format';
import {problemOf} from '../../../lib/http';
import {newIdempotencyKey} from '../../../lib/posts';
import {writeOverFetches} from '../cacheWrites';
import {localChangeKeys, trackLocalChange} from '../localChanges';
import {sendAsMutation} from '../../../lib/sendAsMutation';
import {noReactions} from '../reactions';
import {
  appendComment,
  commentAdded,
  commentFilters,
  commentKeys,
  commentRemoved,
  pendingCommentId,
  removeComment,
  replaceComment
} from './commentsCache';

export interface CommentAttempt {
  postId: string;
  /** The thread's top-level comment, for a reply. */
  parentId: string | null;
  author: UserSummary;
  body: string;
  /** Goes with the request, so a retry after a lost answer can't post the comment twice. */
  idempotencyKey: string;
}

export type SendResult =
  | {ok: true; comment: Comment}
  | {
      ok: false;
      error: unknown;
      mayHaveBeenPosted: boolean;
      /** The key the last request went with: sending the same text again reuses it. */
      idempotencyKey: string;
    };

/** The server refused the key because it was used for a different comment. */
function isReusedKey(error: unknown): boolean {
  const problem = problemOf(error);
  return problem?.status === 422 && IDEMPOTENCY_KEY_HEADER in problem.fieldErrors;
}

/**
 * Posts a comment or reply. It shows at once, as being sent, at the end of its list and in the
 * counts; the server's comment takes its place, or, if the server refuses it, it goes again.
 * Until it has settled, the post's comments count as changing here (see localChanges.ts).
 */
export function sendComment(
  queryClient: QueryClient,
  attempt: CommentAttempt
): Promise<SendResult> {
  const sending = send(queryClient, attempt);
  trackLocalChange(queryClient, localChangeKeys.comments(attempt.postId), sending);
  return sending;
}

async function send(
  queryClient: QueryClient,
  {postId, parentId, author, body, idempotencyKey}: CommentAttempt
): Promise<SendResult> {
  const pending: Comment = {
    id: pendingCommentId(idempotencyKey),
    postId,
    parentId,
    author,
    body,
    createdAt: new Date().toISOString(),
    editedAt: null,
    replyCount: 0,
    reactions: noReactions(),
    viewer: {canEdit: false, canDelete: false, canReply: false, canReact: false},
    removedByModerator: false
  };
  // Refreshes already on their way would bring the lists back without it.
  const filters = commentFilters({postId, parentId});
  await writeOverFetches(queryClient, filters, () => {
    appendComment(queryClient, pending);
    commentAdded(queryClient, pending);
  });
  let key = idempotencyKey;
  const attempt = () =>
    sendAsMutation(queryClient, () => engagementApi.createComment(postId, {body, parentId}, key));
  const create = async () => {
    try {
      return await attempt();
    } catch (error) {
      if (!isReusedKey(error)) throw error;
      // Once, with a key of its own.
      key = newIdempotencyKey();
      return attempt();
    }
  };
  let comment: Comment;
  try {
    comment = await create();
  } catch (error) {
    await writeOverFetches(queryClient, filters, () => {
      removeComment(queryClient, pending);
      commentRemoved(queryClient, pending);
    });
    return {
      ok: false,
      error,
      mayHaveBeenPosted: !(error instanceof ApiError) || error.status >= 500,
      idempotencyKey: key
    };
  }
  await writeOverFetches(queryClient, filters, () => {
    if (!replaceComment(queryClient, pending, comment) && !appendComment(queryClient, comment)) {
      // Its thread wasn't loaded yet: load it with the new reply in it.
      if (parentId !== null) {
        void queryClient.invalidateQueries({queryKey: commentKeys.replies(parentId)});
      }
    }
  });
  return {ok: true, comment};
}

/** Why the server refused a comment, for the reader. */
export function commentRefusal(error: unknown): string {
  const problem = problemOf(error);
  if (problem?.code === 'rate_limited') {
    return `You’re commenting quickly. Try again ${formatWait(problem.retryAfterSeconds)}.`;
  }
  const body = problem?.fieldErrors.body;
  if (problem?.code === 'validation_failed' && body) return body;
  return errorMessage(error, {
    group_archived: 'The group has been archived, so nobody can comment in it.',
    forbidden: 'Only members of the group can comment.',
    not_found: 'It may have been deleted.'
  });
}
