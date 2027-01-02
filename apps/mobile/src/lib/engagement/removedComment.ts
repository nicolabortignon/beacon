// A comment a moderator removed (Eltanin): what its tombstone says, and what screen readers hear.
// Pure, so it can be unit-tested in Node.

import { commentAuthorLabel } from './commentActions';

/** What a comment a moderator removed says in its place. */
export const REMOVED_COMMENT_TEXT = 'Removed by a moderator';

/**
 * The tombstone's one element for screen readers: who wrote it, that it's a reply and to whom,
 * when, then what happened: "Ada Lovelace, reply to Grace Hopper, 5 minutes ago: Removed by a
 * moderator".
 */
export function removedCommentLabel({ author, replyTo, when }: { readonly author: string; readonly replyTo: string | null; readonly when: string | null }): string {
  return `${commentAuthorLabel({ author, replyTo, when, edited: false })}: ${REMOVED_COMMENT_TEXT}`;
}
