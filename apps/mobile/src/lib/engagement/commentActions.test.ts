import type { Comment, CommentViewer } from '@beacon/core';
import { describe, expect, it } from 'vitest';
import { commentActions, commentCopyText, pendingActions } from './commentActions';
import type { PendingComment } from './thread';

const viewer = (flags: Partial<CommentViewer> = {}): CommentViewer => ({ canEdit: false, canDelete: false, canReply: false, canReact: false, ...flags });

const comment = (flags: Partial<CommentViewer> = {}, body = 'Hello'): Comment => ({
  id: 'c-1',
  postId: 'p-1',
  parentId: null,
  author: { id: 'u-1', displayName: 'Ada Lovelace', jobTitle: null, department: null },
  body,
  createdAt: '2027-01-01T09:00:00Z',
  editedAt: null,
  replyCount: 0,
  reactions: { counts: { like: 0, love: 0, celebrate: 0, thanks: 0, insightful: 0, funny: 0, sad: 0 }, total: 0, viewerReaction: null },
  viewer: viewer(flags),
});

const pending = (status: PendingComment['status'], retryable = true): PendingComment => ({
  localId: 'l-1',
  draft: { postId: 'p-1', body: 'Hi', parentId: null },
  segments: [{ kind: 'text', text: 'Hi' }],
  replyTo: null,
  author: comment().author,
  createdAt: '2027-01-01T09:00:00Z',
  status,
  failure: status === 'failed' ? { message: { title: 'Oops', detail: 'Try again.' }, retryable, rejected: null } : null,
  unclear: null,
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
});

describe('pendingActions', () => {
  it('offers copying while a comment is being sent', () => {
    expect(pendingActions(pending('sending'))).toEqual(['copy']);
  });

  it('offers to try again, edit, copy or discard a comment that wasn’t sent', () => {
    expect(pendingActions(pending('failed'))).toEqual(['retry', 'edit', 'copy', 'discard']);
  });

  it('doesn’t offer to try again when that can’t help', () => {
    expect(pendingActions(pending('failed', false))).toEqual(['edit', 'copy', 'discard']);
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
