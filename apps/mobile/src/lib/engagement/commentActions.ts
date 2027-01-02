// What a comment's action sheet offers, from the server's `viewer` flags, and what "Copy text"
// copies. Comments being sent, or that weren't sent, have their own actions and words: a comment
// whose last try may have created it "may have been sent", never "not sent". Copy is British
// English. Pure, so it can be unit-tested in Node.

import { beaconMarkdownPlainText, parseBeaconMarkdown, type Comment } from '@beacon/core';
import type { PendingComment } from './thread';

export type CommentAction = 'react' | 'reply' | 'copy' | 'edit' | 'report' | 'delete';
export type PendingAction = 'retry' | 'edit' | 'copy' | 'discard';

/**
 * The sheet's actions, in order. Copying is always there; the rest follow the viewer flags, with
 * Report on others' comments (`mayReport`, in reports.ts) just before Delete, which stays last.
 */
export function commentActions(comment: Pick<Comment, 'viewer'>, { mayReport = false }: { readonly mayReport?: boolean } = {}): CommentAction[] {
  const { viewer } = comment;
  const actions: CommentAction[] = [];
  if (viewer.canReact) actions.push('react');
  if (viewer.canReply) actions.push('reply');
  actions.push('copy');
  if (viewer.canEdit) actions.push('edit');
  if (mayReport) actions.push('report');
  if (viewer.canDelete) actions.push('delete');
  return actions;
}

/**
 * A comment being sent can be copied; one that wasn't sent can also be sent again, edited or
 * discarded. Someone who can't comment any more can only copy or discard it: the comment bar it
 * would go back to isn't there, and the server would refuse it.
 */
export function pendingActions(pending: PendingComment, { canComment }: { readonly canComment: boolean }): PendingAction[] {
  if (pending.status === 'sending') return ['copy'];
  if (!canComment) return ['copy', 'discard'];
  return [...(pending.failure?.retryable === true ? (['retry'] as const) : []), 'edit', 'copy', 'discard'];
}

const maybeSent = (pending: PendingComment) => pending.unclear !== null;

/** Ends a title with a full stop unless it ends a sentence already. */
const sentence = (text: string) => (/[.!?…]$/.test(text) ? text : `${text}.`);

/** The line under a comment being sent or that wasn't sent: "Not sent. {why}. {what to do}." */
export function pendingStatus(pending: PendingComment): string {
  if (pending.status === 'sending') return 'Sending…';
  const lead = maybeSent(pending) ? 'May have been sent.' : 'Not sent.';
  const { failure } = pending;
  return failure === null ? lead : `${lead} ${sentence(failure.message.title)} ${failure.message.detail}`;
}

/** After the author's name, for screen readers. */
export function pendingSpokenState(pending: PendingComment): 'sending' | 'not sent' | 'may have been sent' {
  if (pending.status === 'sending') return 'sending';
  return maybeSent(pending) ? 'may have been sent' : 'not sent';
}

export function pendingSheetTitle(pending: PendingComment): string {
  if (pending.status === 'sending') return 'Sending comment';
  return maybeSent(pending) ? 'Comment may have been sent' : 'Comment not sent';
}

/** Said when a send fails. */
export function pendingFailedAnnouncement(pending: PendingComment): string {
  return maybeSent(pending) ? 'Your comment may have been sent, but that couldn’t be confirmed.' : 'Your comment wasn’t sent.';
}

/** The message of "Discard this comment?". */
export function discardPendingMessage(pending: PendingComment): string {
  return maybeSent(pending) ? 'It may have been sent. If it was, it will still show on the post.' : 'It wasn’t sent, and what you wrote will be lost.';
}

/** The message of "Replace what you're writing?", before the comment goes back in the bar. */
export function replacePendingMessage(pending: PendingComment): string {
  return `The comment that ${maybeSent(pending) ? 'may have been sent' : 'wasn’t sent'} goes back in the comment bar instead.`;
}

/**
 * A comment's first element for screen readers, the author's link: who wrote it, that it's a reply
 * and to whom, when, and whether it was edited.
 */
export function commentAuthorLabel({
  author,
  replyTo,
  when,
  edited,
}: {
  readonly author: string;
  /** The author of the comment it replies to; null for a comment. */
  readonly replyTo: string | null;
  readonly when: string | null;
  readonly edited: boolean;
}): string {
  return [author, replyTo === null ? null : `reply to ${replyTo}`, when, edited ? 'edited' : null].filter((part) => part !== null).join(', ');
}

export const COMMENT_ACTION_LABELS: Readonly<Record<CommentAction, string>> = {
  react: 'React',
  reply: 'Reply',
  copy: 'Copy text',
  edit: 'Edit comment',
  report: 'Report comment',
  delete: 'Delete comment',
};

export const COMMENT_ACTION_HINTS: Readonly<Record<CommentAction, string>> = {
  react: 'Opens the reactions',
  reply: 'Replies in this comment’s thread',
  copy: 'Copies the comment’s text',
  edit: 'Opens the comment in the comment bar',
  report: 'Asks why, then tells the moderators',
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
