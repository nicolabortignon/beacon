// What a comment's action sheet offers, from the server's `viewer` flags, and what "Copy text"
// copies. Comments being sent, or that weren't sent, have their own actions. Copy is British
// English. Pure, so it can be unit-tested in Node.

import { beaconMarkdownPlainText, parseBeaconMarkdown, type Comment } from '@beacon/core';
import type { PendingComment } from './thread';

export type CommentAction = 'react' | 'reply' | 'copy' | 'edit' | 'delete';
export type PendingAction = 'retry' | 'edit' | 'copy' | 'discard';

/** The sheet's actions, in order. Copying is always there; the rest follow the viewer flags. */
export function commentActions(comment: Pick<Comment, 'viewer'>): CommentAction[] {
  const { viewer } = comment;
  const actions: CommentAction[] = [];
  if (viewer.canReact) actions.push('react');
  if (viewer.canReply) actions.push('reply');
  actions.push('copy');
  if (viewer.canEdit) actions.push('edit');
  if (viewer.canDelete) actions.push('delete');
  return actions;
}

/** A comment being sent can be copied; one that wasn't sent can also be sent again, edited or discarded. */
export function pendingActions(pending: PendingComment): PendingAction[] {
  if (pending.status === 'sending') return ['copy'];
  return [...(pending.failure?.retryable === true ? (['retry'] as const) : []), 'edit', 'copy', 'discard'];
}

export const COMMENT_ACTION_LABELS: Readonly<Record<CommentAction, string>> = {
  react: 'React',
  reply: 'Reply',
  copy: 'Copy text',
  edit: 'Edit comment',
  delete: 'Delete comment',
};

export const COMMENT_ACTION_HINTS: Readonly<Record<CommentAction, string>> = {
  react: 'Opens the reactions',
  reply: 'Replies in this comment’s thread',
  copy: 'Copies the comment’s text',
  edit: 'Opens the comment in the comment bar',
  delete: 'Asks you to confirm first',
};

export const PENDING_ACTION_LABELS: Readonly<Record<PendingAction, string>> = {
  retry: 'Try again',
  edit: 'Edit comment',
  copy: 'Copy text',
  discard: 'Discard comment',
};

/** What readers see: the text without Markdown, mentions as @Name. */
export function commentCopyText(body: string): string {
  return beaconMarkdownPlainText(parseBeaconMarkdown(body));
}
