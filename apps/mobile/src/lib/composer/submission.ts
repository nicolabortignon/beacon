// Sending a new post exactly once. Its Idempotency-Key makes a retry after a lost answer return the
// post that was created instead of posting it twice, so a key is reused only to retry the very same
// post to the same group, after a failure that leaves it unclear whether the post was created. Pure,
// so it can be unit-tested in Node.

import { IDEMPOTENCY_KEY_HEADER, type Post } from '@beacon/core';
import type { ApiError, ApiResult } from '../api';

/** A send that may have created the post although no success came back. */
export interface Attempt {
  readonly key: string;
  readonly groupId: string;
  readonly body: string;
}

export interface Draft {
  readonly groupId: string;
  readonly body: string;
}

export interface SendOutcome {
  readonly result: ApiResult<Post>;
  /** Kept for retrying the same post when it's unclear whether it was created; null otherwise. */
  readonly unclear: Attempt | null;
}

/** True when the post may have been created anyway: no answer, a server error, or an answer that couldn't be read. */
export function mayHaveBeenCreated(error: ApiError): boolean {
  switch (error.kind) {
    case 'network':
    case 'timeout':
    case 'invalid-response':
    case 'aborted':
      return true;
    case 'http':
      return error.status >= 500;
  }
}

/** True when the server turned the key down because it was used for a different request. */
export function isKeyRejected(error: ApiError): boolean {
  const header = IDEMPOTENCY_KEY_HEADER.toLowerCase();
  return error.kind === 'http' && error.status === 422 && error.fieldErrors.some((problem) => problem.field.toLowerCase() === header);
}

/**
 * Creates the post: with the unclear attempt's key when this is the same post to the same group,
 * otherwise with a new key. A key the server turns down gets one more try with a new key.
 */
export async function sendPost(
  create: (groupId: string, body: string, key: string) => Promise<ApiResult<Post>>,
  draft: Draft,
  unclear: Attempt | null,
  newKey: () => string,
): Promise<SendOutcome> {
  let key = unclear !== null && unclear.groupId === draft.groupId && unclear.body === draft.body ? unclear.key : newKey();
  let result = await create(draft.groupId, draft.body, key);
  if (!result.ok && isKeyRejected(result.error)) {
    key = newKey();
    result = await create(draft.groupId, draft.body, key);
  }
  const maybeCreated = !result.ok && mayHaveBeenCreated(result.error);
  return { result, unclear: maybeCreated ? { key, groupId: draft.groupId, body: draft.body } : null };
}

/** Line endings and surrounding space, which the server may tidy. */
const comparable = (body: string) => body.replace(/\r\n?/g, '\n').normalize('NFC').trim();

/**
 * True when the post that came back isn't the one sent: an earlier post returned for its key. The
 * composer then says what was posted instead of closing.
 */
export function postedDifferently(draft: Draft, post: Pick<Post, 'group' | 'body'>): boolean {
  return post.group.id !== draft.groupId || comparable(post.body) !== comparable(draft.body);
}
