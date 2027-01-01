// @vitest-environment jsdom
// useCommentTarget against a stand-in thread whose state each test sets, as the real one would
// after each request it's asked for.

import type { Comment } from '@beacon/core';
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { noReactionsFixture } from '../../test/fixtures';
import type { CommentTarget } from './commentTarget';
import { initialThreadState, type ThreadState } from './thread';
import { useCommentTarget } from './useCommentTarget';

const comment = (id: string, overrides: Partial<Comment> = {}): Comment => ({
  id,
  postId: 'p-1',
  parentId: null,
  author: { id: 'u-1', displayName: 'Ana Silva', jobTitle: null, department: null },
  body: 'Hello',
  createdAt: '2027-01-01T09:00:00Z',
  editedAt: null,
  replyCount: 0,
  reactions: noReactionsFixture(),
  viewer: { canEdit: false, canDelete: false, canReply: true, canReact: true },
  ...overrides,
});

const loaded = (comments: Comment[], overrides: Partial<ThreadState> = {}): ThreadState => ({
  ...initialThreadState,
  comments,
  total: comments.length,
  loaded: true,
  status: 'done',
  ...overrides,
});

function setup(target: CommentTarget | null, state: ThreadState) {
  const thread = { loadOlder: vi.fn(), showReplies: vi.fn(), moreReplies: vi.fn() };
  const hook = renderHook((props: { state: ThreadState }) => useCommentTarget({ ...thread, state: props.state }, target), { initialProps: { state } });
  return { thread, hook };
}

afterEach(cleanup);

describe('useCommentTarget', () => {
  it('loads earlier comments until the comment is there, then names its row', () => {
    const target = { commentId: 'c-1', replyId: null };
    const { thread, hook } = setup(target, loaded([comment('c-2')], { olderCursor: 'o1' }));
    expect(thread.loadOlder).toHaveBeenCalledTimes(1);
    expect(hook.result.current).toBeNull();
    hook.rerender({ state: loaded([comment('c-2')], { olderCursor: 'o1', request: 'older', status: 'loading' }) });
    expect(thread.loadOlder).toHaveBeenCalledTimes(1);
    hook.rerender({ state: loaded([comment('c-1'), comment('c-2')]) });
    expect(hook.result.current).toBe('c-1');
  });

  it('opens a reply’s thread', () => {
    const { thread } = setup({ commentId: 'c-1', replyId: 'c-3' }, loaded([comment('c-1', { replyCount: 1 })]));
    expect(thread.showReplies).toHaveBeenCalledWith('c-1');
  });

  it('shows the comment only once, so a refresh later leaves the reader where they are', () => {
    const target = { commentId: 'c-1', replyId: null };
    const { thread, hook } = setup(target, loaded([comment('c-1')]));
    expect(hook.result.current).toBe('c-1');
    hook.rerender({ state: loaded([comment('c-2')], { olderCursor: 'o1' }) });
    expect(thread.loadOlder).not.toHaveBeenCalled();
    expect(hook.result.current).toBe('c-1');
  });

  it('stops looking after ten more pages', () => {
    const { thread, hook } = setup({ commentId: 'c-0', replyId: null }, loaded([comment('c-99')], { olderCursor: 'o1' }));
    for (let page = 1; page <= 12; page += 1) hook.rerender({ state: loaded([comment(`c-${99 - page}`)], { olderCursor: `o${page + 1}` }) });
    expect(thread.loadOlder).toHaveBeenCalledTimes(10);
    expect(hook.result.current).toBeNull();
  });

  it('does nothing without a target', () => {
    const { thread, hook } = setup(null, loaded([comment('c-2')], { olderCursor: 'o1' }));
    expect(thread.loadOlder).not.toHaveBeenCalled();
    expect(hook.result.current).toBeNull();
  });
});
