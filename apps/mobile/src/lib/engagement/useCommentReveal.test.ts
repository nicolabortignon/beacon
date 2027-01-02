// @vitest-environment jsdom
// useCommentReveal against a stand-in thread and list: each test sets the thread's state, as the
// real one would after each request, and watches what the list is asked to do.

import type { Comment } from '@beacon/core';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { noReactionsFixture } from '../../test/fixtures';
import type { CommentTarget } from './commentTarget';
import { initialThreadState, threadRows, type ThreadState } from './thread';
import { FOCUS_TIMEOUT_MS, useCommentReveal, type CommentScroller } from './useCommentReveal';

const comment = (id: string): Comment => ({
  id,
  postId: 'p-1',
  parentId: null,
  author: { id: 'u-1', displayName: 'Ana Silva', jobTitle: null, department: null, photo: null },
  body: 'Hello',
  createdAt: '2027-01-01T09:00:00Z',
  editedAt: null,
  replyCount: 0,
  reactions: noReactionsFixture(),
  removedByModerator: false,
  viewer: { canEdit: false, canDelete: false, canReply: true, canReact: true },
});

const loaded = (ids: string[], overrides: Partial<ThreadState> = {}): ThreadState => ({
  ...initialThreadState,
  comments: ids.map(comment),
  total: ids.length,
  loaded: true,
  status: 'done',
  ...overrides,
});

function setup(state: ThreadState, target: CommentTarget | null = { commentId: 'c-1', replyId: null }) {
  const scroller: CommentScroller = { scrollToIndex: vi.fn(), scrollToOffset: vi.fn() };
  const list = { current: scroller };
  const thread = { loadOlder: vi.fn(), showReplies: vi.fn(), moreReplies: vi.fn() };
  const hook = renderHook((props: { state: ThreadState }) => useCommentReveal({ ...thread, state: props.state, rows: threadRows(props.state) }, target, list), {
    initialProps: { state },
  });
  return { scroller, thread, hook };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('useCommentReveal', () => {
  it('scrolls to the comment once it has loaded, and asks for screen readers to move to it', () => {
    const { scroller, hook } = setup(loaded(['c-2'], { olderCursor: 'o1' }));
    expect(scroller.scrollToIndex).not.toHaveBeenCalled();
    // "View earlier comments" is the first row, then c-1.
    hook.rerender({ state: loaded(['c-1', 'c-2'], { olderCursor: 'o2' }) });
    expect(scroller.scrollToIndex).toHaveBeenCalledWith({ index: 1, viewPosition: 0.2, animated: true });
    expect(hook.result.current.focusKey).toBe('c-1');
    act(() => hook.result.current.tookFocus());
    expect(hook.result.current.focusKey).toBeNull();
  });

  it('stops looking once the reader takes over, and neither scrolls nor moves focus', () => {
    const { scroller, thread, hook } = setup(loaded(['c-3'], { olderCursor: 'o1' }));
    expect(thread.loadOlder).toHaveBeenCalledTimes(1);
    act(() => hook.result.current.takeOver());
    hook.rerender({ state: loaded(['c-2', 'c-3'], { olderCursor: 'o2' }) });
    hook.rerender({ state: loaded(['c-1', 'c-2', 'c-3']) });
    expect(thread.loadOlder).toHaveBeenCalledTimes(1);
    expect(scroller.scrollToIndex).not.toHaveBeenCalled();
    expect(hook.result.current.focusKey).toBeNull();
  });

  it('lets go of focus when the reader takes over before screen readers have moved', () => {
    const { hook } = setup(loaded(['c-1']));
    expect(hook.result.current.focusKey).toBe('c-1');
    act(() => hook.result.current.takeOver());
    expect(hook.result.current.focusKey).toBeNull();
  });

  it('lets go of focus after about 2 seconds', () => {
    const { hook } = setup(loaded(['c-1']));
    act(() => vi.advanceTimersByTime(FOCUS_TIMEOUT_MS));
    expect(hook.result.current.focusKey).toBeNull();
    expect(FOCUS_TIMEOUT_MS).toBe(2_000);
  });

  it('gets near a row not measured yet and tries again, then gives up and lets go of focus', () => {
    const { scroller, hook } = setup(loaded(['c-1']));
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      act(() => hook.result.current.scrollFailed({ index: 40, averageItemLength: 100 }));
      act(() => vi.advanceTimersByTime(100));
    }
    expect(scroller.scrollToOffset).toHaveBeenCalledWith({ offset: 4000, animated: false });
    // The first try, then three more.
    expect(scroller.scrollToIndex).toHaveBeenCalledTimes(4);
    expect(hook.result.current.focusKey).toBeNull();
  });

  it('doesn’t try again once the reader takes over', () => {
    const { scroller, hook } = setup(loaded(['c-1']));
    act(() => hook.result.current.scrollFailed({ index: 40, averageItemLength: 100 }));
    act(() => hook.result.current.takeOver());
    act(() => vi.advanceTimersByTime(100));
    expect(scroller.scrollToIndex).toHaveBeenCalledTimes(1);
  });

  it('does nothing without a target', () => {
    const { scroller, thread, hook } = setup(loaded(['c-1'], { olderCursor: 'o1' }), null);
    expect(thread.loadOlder).not.toHaveBeenCalled();
    expect(scroller.scrollToIndex).not.toHaveBeenCalled();
    expect(hook.result.current.focusKey).toBeNull();
  });
});
