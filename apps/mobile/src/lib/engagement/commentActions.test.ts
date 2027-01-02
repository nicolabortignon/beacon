import type { Comment, CommentViewer } from '@beacon/core';
import { describe, expect, it } from 'vitest';
import { noReactionsFixture } from '../../test/fixtures';
import {
  commentActions,
  commentAuthorLabel,
  commentCopyText,
  discardPendingMessage,
  pendingActions,
  pendingFailedAnnouncement,
  pendingSheetTitle,
  pendingSpokenState,
  pendingStatus,
  replacePendingMessage,
} from './commentActions';
import type { PendingComment } from './thread';

const viewer = (flags: Partial<CommentViewer> = {}): CommentViewer => ({ canEdit: false, canDelete: false, canReply: false, canReact: false, ...flags });

const comment = (flags: Partial<CommentViewer> = {}, body = 'Hello'): Comment => ({
  id: 'c-1',
  postId: 'p-1',
  parentId: null,
  author: { id: 'u-1', displayName: 'Ada Lovelace', jobTitle: null, department: null, photo: null },
  body,
  createdAt: '2027-01-01T09:00:00Z',
  editedAt: null,
  replyCount: 0,
  reactions: noReactionsFixture(),
  removedByModerator: false,
  viewer: viewer(flags),
});

const pending = (status: PendingComment['status'], retryable = true, unclear = false): PendingComment => ({
  localId: 'l-1',
  draft: { postId: 'p-1', body: 'Hi', parentId: null },
  segments: [{ kind: 'text', text: 'Hi' }],
  replyTo: null,
  author: comment().author,
  createdAt: '2027-01-01T09:00:00Z',
  status,
  failure:
    status === 'failed'
      ? { message: { title: 'The server is taking too long to answer', detail: 'Check your connection and try again.' }, retryable, rejected: null }
      : null,
  unclear: unclear ? { postId: 'p-1', body: 'Hi', parentId: null, key: 'key-1' } : null,
});

describe('commentActions', () => {
  it('offers only copying when the server allows nothing else', () => {
    expect(commentActions(comment())).toEqual(['copy']);
  });

  it('follows the viewer flags, in the order React, Reply, Copy text, Edit, Delete', () => {
    expect(commentActions(comment({ canEdit: true, canDelete: true, canReply: true, canReact: true }))).toEqual(['react', 'reply', 'copy', 'edit', 'delete']);
    expect(commentActions(comment({ canReply: true, canDelete: true }))).toEqual(['reply', 'copy', 'delete']);
    expect(commentActions(comment({ canReact: true, canEdit: true }))).toEqual(['react', 'copy', 'edit']);
  });

  it('offers reporting it, before deleting, when the reader may report it', () => {
    expect(commentActions(comment({ canReply: true, canDelete: true }), { mayReport: true })).toEqual(['reply', 'copy', 'report', 'delete']);
    expect(commentActions(comment({ canReply: true, canDelete: true }), { mayReport: false })).toEqual(['reply', 'copy', 'delete']);
    expect(commentActions(comment(), { mayReport: true })).toEqual(['copy', 'report']);
  });
});

describe('pendingActions', () => {
  it('offers copying while a comment is being sent', () => {
    expect(pendingActions(pending('sending'), { canComment: true })).toEqual(['copy']);
  });

  it('offers to try again, edit, copy or discard a comment that wasn’t sent', () => {
    expect(pendingActions(pending('failed'), { canComment: true })).toEqual(['retry', 'edit', 'copy', 'discard']);
  });

  it('doesn’t offer to try again when that can’t help', () => {
    expect(pendingActions(pending('failed', false), { canComment: true })).toEqual(['edit', 'copy', 'discard']);
  });

  it('offers only copying and discarding when the person can’t comment any more, so the text can’t be lost in a hidden bar', () => {
    expect(pendingActions(pending('failed'), { canComment: false })).toEqual(['copy', 'discard']);
    expect(pendingActions(pending('sending'), { canComment: false })).toEqual(['copy']);
  });
});

describe('what a comment being sent, or not sent, says', () => {
  it('says it’s being sent', () => {
    expect(pendingStatus(pending('sending'))).toBe('Sending…');
    expect(pendingSpokenState(pending('sending'))).toBe('sending');
    expect(pendingSheetTitle(pending('sending'))).toBe('Sending comment');
  });

  it('says it wasn’t sent and why, in whole sentences', () => {
    const failed = pending('failed');
    expect(pendingStatus(failed)).toBe('Not sent. The server is taking too long to answer. Check your connection and try again.');
    expect(pendingSpokenState(failed)).toBe('not sent');
    expect(pendingSheetTitle(failed)).toBe('Comment not sent');
    expect(pendingFailedAnnouncement(failed)).toBe('Your comment wasn’t sent.');
    expect(discardPendingMessage(failed)).toBe('It wasn’t sent, and what you wrote will be lost.');
    expect(replacePendingMessage(failed)).toBe('The comment that wasn’t sent goes back in the comment bar instead.');
  });

  it('says it may have been sent when no clear answer came back, never that it wasn’t', () => {
    const unclear = pending('failed', true, true);
    expect(pendingStatus(unclear)).toBe('May have been sent. The server is taking too long to answer. Check your connection and try again.');
    expect(pendingSpokenState(unclear)).toBe('may have been sent');
    expect(pendingSheetTitle(unclear)).toBe('Comment may have been sent');
    expect(pendingFailedAnnouncement(unclear)).toBe('Your comment may have been sent, but that couldn’t be confirmed.');
    expect(discardPendingMessage(unclear)).toBe('It may have been sent. If it was, it will still show on the post.');
    expect(replacePendingMessage(unclear)).toBe('The comment that may have been sent goes back in the comment bar instead.');
    for (const text of [pendingStatus(unclear), pendingSheetTitle(unclear), pendingFailedAnnouncement(unclear), discardPendingMessage(unclear)]) {
      expect(text).not.toMatch(/not sent|wasn’t sent/i);
    }
  });

  it('doesn’t add a second full stop to a title that ends a sentence', () => {
    const failed = { ...pending('failed'), failure: { message: { title: 'Something went wrong.', detail: 'Try again.' }, retryable: true, rejected: null } };
    expect(pendingStatus(failed)).toBe('Not sent. Something went wrong. Try again.');
  });
});

describe('commentAuthorLabel', () => {
  it('names the author, when it was written and whether it was edited', () => {
    expect(commentAuthorLabel({ author: 'Ada Lovelace', replyTo: null, when: '5 minutes ago, 1 January 2027 at 09:00', edited: true })).toBe(
      'Ada Lovelace, 5 minutes ago, 1 January 2027 at 09:00, edited',
    );
  });

  it('says a reply is a reply, and to whom', () => {
    expect(commentAuthorLabel({ author: 'Grace Hopper', replyTo: 'Ada Lovelace', when: '2 minutes ago', edited: false })).toBe(
      'Grace Hopper, reply to Ada Lovelace, 2 minutes ago',
    );
  });

  it('leaves out what isn’t known', () => {
    expect(commentAuthorLabel({ author: 'Grace Hopper', replyTo: null, when: null, edited: false })).toBe('Grace Hopper');
  });
});

describe('commentCopyText', () => {
  it('copies what readers see: mentions as @Name, no Markdown', () => {
    expect(commentCopyText('Thanks @[Ada Lovelace](user:01890a5d-ac96-774b-bcce-b302099a8057), **great** work #design')).toBe('Thanks @Ada Lovelace, great work #design');
  });

  it('keeps lines apart', () => {
    expect(commentCopyText('- one\n- two\n\n> quoted')).toBe('one\ntwo\nquoted');
  });
});
