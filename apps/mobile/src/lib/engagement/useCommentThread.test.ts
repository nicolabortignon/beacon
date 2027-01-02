// @vitest-environment jsdom
// useCommentThread against stand-in API calls that each test answers when it chooses: the first
// page, replies, and sending comments optimistically with an Idempotency-Key per attempt. React
// Native's AppState and Expo Router's focus effect are small stand-ins.

import type { Comment, CommentsPage, RepliesPage, UserSummary } from '@beacon/core';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiClient, ApiResult } from '../api';
import { createComment, deleteComment, editComment, listComments, listReplies } from '../engagementApi';
import { noReactionsFixture } from '../../test/fixtures';
import { localChangeKeys, localChanges } from '../live/localChanges';
import { liveSignals, type CommentChange } from '../live/signals';
import { useCommentThread } from './useCommentThread';

vi.mock('../engagementApi', () => ({
  listComments: vi.fn(),
  listReplies: vi.fn(),
  createComment: vi.fn(),
  editComment: vi.fn(),
  deleteComment: vi.fn(),
}));

/** The app's AppState listeners, for telling the hook the app came back to the foreground. */
const appState = vi.hoisted(() => ({ listeners: new Set<(state: string) => void>() }));

vi.mock('react-native', () => ({
  AppState: {
    currentState: 'active',
    addEventListener: (_type: string, listener: (state: string) => void) => {
      appState.listeners.add(listener);
      return { remove: () => appState.listeners.delete(listener) };
    },
  },
}));

// The screen is focused while the hook is mounted.
vi.mock('expo-router', async () => {
  const React = await import('react');
  return { useFocusEffect: (effect: () => undefined | (() => void)) => React.useEffect(() => effect(), [effect]) };
});

const changeAppState = (state: string) => act(() => appState.listeners.forEach((listener) => listener(state)));

const api = {} as ApiClient;
const me: UserSummary = { id: '01890a5d-ac96-774b-bcce-000000000003', displayName: 'Katherine Johnson', jobTitle: null, department: null, photo: null };

const comment = (id: string, overrides: Partial<Comment> = {}): Comment => ({
  id,
  postId: 'p-1',
  parentId: null,
  author: me,
  body: `Comment ${id}`,
  createdAt: '2027-01-01T09:00:00Z',
  editedAt: null,
  replyCount: 0,
  reactions: noReactionsFixture(),
  removedByModerator: false,
  viewer: { canEdit: true, canDelete: true, canReply: true, canReact: true },
  ...overrides,
});

/** A promise the test resolves, inside act, when it wants the answer to arrive. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, answer: (value: T) => act(async () => resolve(value)) };
}

function render(postId = 'p-1') {
  const first = deferred<ApiResult<CommentsPage>>();
  vi.mocked(listComments).mockReturnValueOnce(first.promise);
  const onCountChange = vi.fn();
  const hook = renderHook(() => useCommentThread({ api, postId, self: me, onCountChange }));
  return { hook, first, onCountChange, thread: () => hook.result.current };
}

const page = (items: Comment[]): ApiResult<CommentsPage> => ({ ok: true, data: { items, olderCursor: null, total: items.length } });

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('useCommentThread', () => {
  it('loads the newest comments, then a comment’s replies on request', async () => {
    const { first, thread } = render();
    await first.answer(page([comment('c-1', { replyCount: 1 })]));
    const replies = deferred<ApiResult<RepliesPage>>();
    vi.mocked(listReplies).mockReturnValueOnce(replies.promise);
    act(() => thread().showReplies('c-1'));
    expect(vi.mocked(listReplies).mock.calls[0]![1]).toBe('c-1');
    await replies.answer({ ok: true, data: { items: [comment('c-2', { parentId: 'c-1' })], nextCursor: null } });
    expect(thread().rows.map((row) => row.key)).toEqual(['c-1', 'c-2', 'replies:c-1']);
  });

  it('shows a new comment at once, then the one the server made, and counts it on the post', async () => {
    const { first, thread, onCountChange } = render();
    await first.answer(page([]));
    const created = deferred<ApiResult<Comment>>();
    vi.mocked(createComment).mockReturnValueOnce(created.promise);
    act(() => thread().send({ body: 'Hello', segments: [{ kind: 'text', text: 'Hello' }], replyTo: null, unclear: null }));
    expect(thread().state.pending).toMatchObject([{ status: 'sending', draft: { body: 'Hello', parentId: null }, author: me }]);
    const [, postId, request, key] = vi.mocked(createComment).mock.calls[0]!;
    expect({ postId, request }).toEqual({ postId: 'p-1', request: { body: 'Hello', parentId: null } });
    expect(key).toMatch(/^[0-9a-z]+-[0-9a-f]{32}$/);
    await created.answer({ ok: true, data: comment('c-9', { body: 'Hello' }) });
    expect(thread().state.pending).toEqual([]);
    expect(thread().state.comments.map((item) => item.id)).toEqual(['c-9']);
    expect(onCountChange).toHaveBeenCalledWith(1);
  });

  it('sends a reply under the comment it answers', async () => {
    const { first, thread } = render();
    await first.answer(page([comment('c-1')]));
    vi.mocked(createComment).mockReturnValueOnce(new Promise(() => undefined));
    act(() => thread().send({ body: 'Yes', segments: [], replyTo: { parentId: 'c-1', commentId: 'c-4', author: me }, unclear: null }));
    expect(vi.mocked(createComment).mock.calls[0]![2]).toEqual({ body: 'Yes', parentId: 'c-1' });
  });

  it('keeps a comment that wasn’t sent, and tries again with the same key when it may have been created', async () => {
    const { first, thread, onCountChange } = render();
    await first.answer(page([]));
    const lost = deferred<ApiResult<Comment>>();
    vi.mocked(createComment).mockReturnValueOnce(lost.promise);
    act(() => thread().send({ body: 'Hello', segments: [], replyTo: null, unclear: null }));
    await lost.answer({ ok: false, error: { kind: 'timeout' } });
    const [pending] = thread().state.pending;
    expect(pending).toMatchObject({ status: 'failed', failure: { retryable: true } });

    const retried = deferred<ApiResult<Comment>>();
    vi.mocked(createComment).mockReturnValueOnce(retried.promise);
    act(() => thread().retrySend(pending!.localId));
    expect(thread().state.pending[0]!.status).toBe('sending');
    const calls = vi.mocked(createComment).mock.calls;
    expect(calls[1]![3]).toBe(calls[0]![3]);
    await retried.answer({ ok: true, data: comment('c-9') });
    expect(thread().state.comments.map((item) => item.id)).toEqual(['c-9']);
    expect(onCountChange).toHaveBeenCalledTimes(1);
  });

  it('saves an edit and shows it in place, or says why it failed', async () => {
    const { first, thread } = render();
    await first.answer(page([comment('c-1')]));
    vi.mocked(editComment).mockResolvedValueOnce({ ok: true, data: comment('c-1', { body: 'Edited', editedAt: '2027-01-01T10:00:00Z' }) });
    let outcome: Awaited<ReturnType<ReturnType<typeof thread>['saveEdit']>> | undefined;
    await act(async () => {
      outcome = await thread().saveEdit('c-1', 'Edited');
    });
    expect(outcome).toEqual({ ok: true });
    expect(thread().state.comments[0]!.body).toBe('Edited');

    vi.mocked(editComment).mockResolvedValueOnce({ ok: false, error: { kind: 'network' } });
    await act(async () => {
      outcome = await thread().saveEdit('c-1', 'Again');
    });
    expect(outcome).toEqual({ ok: false, error: { kind: 'network' } });
    expect(thread().state.comments[0]!.body).toBe('Edited');
  });

  it('removes a deleted comment with its replies from the post’s count', async () => {
    const { first, thread, onCountChange } = render();
    await first.answer(page([comment('c-1', { replyCount: 2 })]));
    vi.mocked(deleteComment).mockResolvedValueOnce({ ok: true, data: undefined });
    await act(async () => {
      await thread().remove(thread().state.comments[0]!);
    });
    expect(thread().state.comments).toEqual([]);
    expect(onCountChange).toHaveBeenCalledWith(-3);
  });

  it('sends a comment put back with Edit under its earlier key, when it may have been created and is unchanged', async () => {
    const { first, thread, onCountChange } = render();
    await first.answer(page([]));
    const lost = deferred<ApiResult<Comment>>();
    vi.mocked(createComment).mockReturnValueOnce(lost.promise);
    act(() => thread().send({ body: 'Hello', segments: [], replyTo: null, unclear: null }));
    await lost.answer({ ok: false, error: { kind: 'timeout' } });
    const [pending] = thread().state.pending;
    // Edit: the comment goes back in the bar with its try, and is sent again from there.
    act(() => thread().discard(pending!.localId));
    const again = deferred<ApiResult<Comment>>();
    vi.mocked(createComment).mockReturnValueOnce(again.promise);
    act(() => thread().send({ body: 'Hello', segments: [], replyTo: null, unclear: pending!.unclear }));
    const calls = vi.mocked(createComment).mock.calls;
    expect(calls[1]![3]).toBe(calls[0]![3]);
    await again.answer({ ok: true, data: comment('c-9', { body: 'Hello' }) });
    expect(thread().state.comments.map((item) => item.id)).toEqual(['c-9']);
    expect(onCountChange).toHaveBeenCalledTimes(1);
  });

  it('keeps the key through a 429 after a timeout, so a third try can’t post the comment twice', async () => {
    const { first, thread } = render();
    await first.answer(page([]));
    vi.mocked(createComment)
      .mockResolvedValueOnce({ ok: false, error: { kind: 'timeout' } })
      .mockResolvedValueOnce({
        ok: false,
        error: { kind: 'http', status: 429, code: 'rate_limited', title: null, detail: null, fieldErrors: [], retryAfterSeconds: 5 },
      })
      .mockReturnValueOnce(new Promise(() => undefined));
    await act(async () => thread().send({ body: 'Hello', segments: [], replyTo: null, unclear: null }));
    const localId = thread().state.pending[0]!.localId;
    await act(async () => thread().retrySend(localId));
    expect(thread().state.pending[0]).toMatchObject({ status: 'failed', unclear: { body: 'Hello' } });
    await act(async () => thread().retrySend(localId));
    const keys = vi.mocked(createComment).mock.calls.map((call) => call[3]);
    expect(new Set(keys).size).toBe(1);
  });

  it('checks for new comments when the app comes back to the foreground', async () => {
    const { first, thread } = render();
    await first.answer(page([comment('c-1')]));
    const check = deferred<ApiResult<CommentsPage>>();
    vi.mocked(listComments).mockReturnValueOnce(check.promise);
    changeAppState('background');
    expect(listComments).toHaveBeenCalledTimes(1);
    changeAppState('active');
    expect(listComments).toHaveBeenCalledTimes(2);
    expect(vi.mocked(listComments).mock.calls[1]![2]).toEqual({});
    await check.answer(page([comment('c-1'), comment('c-2')]));
    expect(thread().state.comments.map((item) => item.id)).toEqual(['c-1', 'c-2']);
  });

  it('stops asking for replies once the screen has gone', async () => {
    const { hook, first, thread } = render();
    await first.answer(page([comment('c-1', { replyCount: 2 })]));
    vi.mocked(listReplies).mockReturnValueOnce(new Promise(() => undefined));
    act(() => thread().showReplies('c-1'));
    const signal = vi.mocked(listReplies).mock.calls[0]![3];
    expect(signal?.aborted).toBe(false);
    hook.unmount();
    expect(signal?.aborted).toBe(true);
  });

  it('counts a comment that was already gone as deleted', async () => {
    const { first, thread } = render();
    await first.answer(page([comment('c-1')]));
    vi.mocked(deleteComment).mockResolvedValueOnce({
      ok: false,
      error: { kind: 'http', status: 404, code: 'not_found', title: null, detail: null, fieldErrors: [], retryAfterSeconds: null },
    });
    let result: Awaited<ReturnType<ReturnType<typeof thread>['remove']>> | undefined;
    await act(async () => {
      result = await thread().remove(thread().state.comments[0]!);
    });
    expect(result).toEqual({ ok: true });
    expect(thread().state.comments).toEqual([]);
  });
});

describe('useCommentThread, live', () => {
  const counts = { like: 1, love: 0, celebrate: 0, thanks: 0, insightful: 0, funny: 0, sad: 0 };
  const changed = (...changes: CommentChange[]) => act(() => liveSignals.emit({ type: 'comments-changed', postId: 'p-1', changes }));
  const ids = (items: readonly Comment[]) => items.map((item) => item.id);

  it('brings in a comment someone else wrote, at the end', async () => {
    const { first, thread } = render();
    await first.answer(page([comment('c-1')]));
    const check = deferred<ApiResult<CommentsPage>>();
    vi.mocked(listComments).mockReturnValueOnce(check.promise);
    changed({ commentId: 'c-2', parentId: null, mine: false });
    expect(vi.mocked(listComments).mock.calls[1]![2]).toEqual({});
    await check.answer(page([comment('c-1'), comment('c-2')]));
    expect(ids(thread().state.comments)).toEqual(['c-1', 'c-2']);
  });

  it('leaves other posts’ comments alone', async () => {
    const { first } = render();
    await first.answer(page([comment('c-1')]));
    act(() => liveSignals.emit({ type: 'comments-changed', postId: 'p-2', changes: [{ commentId: 'c-2', parentId: null, mine: false }] }));
    act(() => liveSignals.emit({ type: 'comment-deleted', postId: 'p-2', commentId: 'c-1', removedByModerator: false }));
    expect(listComments).toHaveBeenCalledTimes(1);
  });

  it('brings a new reply into an open thread, following its pages to the end', async () => {
    const { first, thread } = render();
    await first.answer(page([comment('c-1', { replyCount: 1 })]));
    vi.mocked(listReplies).mockResolvedValueOnce({ ok: true, data: { items: [comment('r-1', { parentId: 'c-1' })], nextCursor: null } });
    await act(async () => thread().showReplies('c-1'));
    vi.mocked(listComments).mockResolvedValueOnce(page([comment('c-1', { replyCount: 3 })]));
    vi.mocked(listReplies)
      .mockResolvedValueOnce({ ok: true, data: { items: [comment('r-1', { parentId: 'c-1' }), comment('r-2', { parentId: 'c-1' })], nextCursor: 'next' } })
      .mockResolvedValueOnce({ ok: true, data: { items: [comment('r-3', { parentId: 'c-1' })], nextCursor: null } });
    await act(async () => changed({ commentId: 'r-3', parentId: 'c-1', mine: false }));
    expect(vi.mocked(listReplies).mock.calls.slice(1).map((call) => call[2])).toEqual([{ cursor: null }, { cursor: 'next' }]);
    expect(thread().rows.map((row) => row.key)).toEqual(['c-1', 'r-1', 'r-2', 'r-3', 'replies:c-1']);
    expect(thread().state.comments[0]!.replyCount).toBe(3);
  });

  it('looks back through earlier pages for an edited comment', async () => {
    const { first, thread } = render();
    await first.answer({ ok: true, data: { items: [comment('c-3')], olderCursor: 'older', total: 2 } });
    vi.mocked(listComments).mockResolvedValueOnce({ ok: true, data: { items: [comment('c-1')], olderCursor: null, total: 2 } });
    await act(async () => thread().loadOlder());
    vi.mocked(listComments)
      .mockResolvedValueOnce({ ok: true, data: { items: [comment('c-3')], olderCursor: 'older', total: 2 } })
      .mockResolvedValueOnce({ ok: true, data: { items: [comment('c-1', { body: 'Edited' })], olderCursor: null, total: 2 } });
    await act(async () => changed({ commentId: 'c-1', parentId: undefined, mine: false }));
    expect(vi.mocked(listComments).mock.calls.slice(2).map((call) => call[2])).toEqual([{}, { before: 'older' }]);
    expect(thread().state.comments.map((item) => item.body)).toEqual(['Edited', 'Comment c-3']);
  });

  it('takes away a comment someone else deleted', async () => {
    const { first, thread } = render();
    await first.answer(page([comment('c-1'), comment('c-2')]));
    act(() => liveSignals.emit({ type: 'comment-deleted', postId: 'p-1', commentId: 'c-1', removedByModerator: false }));
    act(() => liveSignals.emit({ type: 'comment-deleted', postId: 'p-1', commentId: 'c-1', removedByModerator: false }));
    expect(ids(thread().state.comments)).toEqual(['c-2']);
    expect(thread().state.total).toBe(1);
  });

  it('turns a comment a moderator removed into its tombstone, in its place', async () => {
    const { first, thread } = render();
    await first.answer(page([comment('c-1', { replyCount: 2 }), comment('c-2')]));
    act(() => liveSignals.emit({ type: 'comment-deleted', postId: 'p-1', commentId: 'c-1', removedByModerator: true }));
    act(() => liveSignals.emit({ type: 'comment-deleted', postId: 'p-1', commentId: 'c-1', removedByModerator: true }));
    expect(ids(thread().state.comments)).toEqual(['c-1', 'c-2']);
    expect(thread().state.comments[0]).toMatchObject({ body: '', removedByModerator: true, replyCount: 2 });
    expect(thread().state.total).toBe(2);
  });

  it('sets reaction counts, even over a check that was on its way', async () => {
    const { first, thread } = render();
    await first.answer(page([comment('c-1')]));
    const check = deferred<ApiResult<CommentsPage>>();
    vi.mocked(listComments).mockReturnValueOnce(check.promise);
    changed({ commentId: 'c-2', parentId: null, mine: false });
    act(() => liveSignals.emit({ type: 'comment-reactions', postId: 'p-1', commentId: 'c-1', counts, total: 1 }));
    await check.answer(page([comment('c-1'), comment('c-2')]));
    expect(thread().state.comments[0]!.reactions.total).toBe(1);
  });

  it('looks again after resync, at the newest comments and open threads, unless it just has', async () => {
    const { first, thread } = render();
    await first.answer(page([comment('c-1', { replyCount: 1 })]));
    act(() => liveSignals.emit({ type: 'resync' }));
    expect(listComments).toHaveBeenCalledTimes(1);
    vi.mocked(listReplies).mockResolvedValueOnce({ ok: true, data: { items: [comment('r-1', { parentId: 'c-1' })], nextCursor: null } });
    await act(async () => thread().showReplies('c-1'));
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 60_000);
    vi.mocked(listComments).mockResolvedValueOnce(page([comment('c-1', { replyCount: 1 })]));
    vi.mocked(listReplies).mockResolvedValueOnce({ ok: true, data: { items: [comment('r-1', { parentId: 'c-1' })], nextCursor: null } });
    await act(async () => liveSignals.emit({ type: 'resync' }));
    expect(listComments).toHaveBeenCalledTimes(2);
    expect(listReplies).toHaveBeenCalledTimes(2);
    clock.mockRestore();
  });

  it('looks at the newest comments once earlier ones that got in the way have loaded', async () => {
    const { first, thread } = render();
    await first.answer({ ok: true, data: { items: [comment('c-3')], olderCursor: 'older', total: 3 } });
    const older = deferred<ApiResult<CommentsPage>>();
    vi.mocked(listComments).mockReturnValueOnce(older.promise);
    act(() => thread().loadOlder());
    changed({ commentId: 'c-4', parentId: null, mine: false });
    expect(listComments).toHaveBeenCalledTimes(2);
    vi.mocked(listComments).mockResolvedValueOnce({ ok: true, data: { items: [comment('c-3'), comment('c-4')], olderCursor: 'older', total: 4 } });
    await older.answer({ ok: true, data: { items: [comment('c-1')], olderCursor: null, total: 3 } });
    expect(listComments).toHaveBeenCalledTimes(3);
    expect(vi.mocked(listComments).mock.calls[2]![2]).toEqual({});
    expect(ids(thread().state.comments)).toEqual(['c-1', 'c-3', 'c-4']);
  });

  it('keeps looking for an edited comment when a later look calls off the one that was', async () => {
    const { first, thread } = render();
    await first.answer({ ok: true, data: { items: [comment('c-3')], olderCursor: 'older', total: 2 } });
    vi.mocked(listComments).mockResolvedValueOnce({ ok: true, data: { items: [comment('c-1')], olderCursor: null, total: 2 } });
    await act(async () => thread().loadOlder());
    vi.mocked(listComments).mockReturnValueOnce(new Promise(() => undefined));
    changed({ commentId: 'c-1', parentId: undefined, mine: false });
    vi.mocked(listComments)
      .mockResolvedValueOnce({ ok: true, data: { items: [comment('c-3'), comment('c-4')], olderCursor: 'older', total: 3 } })
      .mockResolvedValueOnce({ ok: true, data: { items: [comment('c-1', { body: 'Edited' })], olderCursor: null, total: 3 } });
    await act(async () => changed({ commentId: 'c-4', parentId: null, mine: false }));
    expect(thread().state.comments.map((item) => item.body)).toEqual(['Edited', 'Comment c-3', 'Comment c-4']);
  });

  // A post of their own: other tests leave sends on post p-1 that never settle.
  it('counts as the reader’s own change while a comment is sent, so the routing leaves the count to it', async () => {
    const { first, thread } = render('p-7');
    await first.answer(page([]));
    const created = deferred<ApiResult<Comment>>();
    vi.mocked(createComment).mockReturnValueOnce(created.promise);
    act(() => thread().send({ body: 'Hello', segments: [], replyTo: null, unclear: null }));
    expect(localChanges.has(localChangeKeys.comments('p-7'))).toBe(true);
    await created.answer({ ok: true, data: comment('c-9', { postId: 'p-7' }) });
    expect(localChanges.has(localChangeKeys.comments('p-7'))).toBe(false);
  });

  it('counts as the reader’s own deletion while a comment is deleted here', async () => {
    const { first, thread } = render('p-8');
    await first.answer(page([comment('c-1', { postId: 'p-8' })]));
    const deleted = deferred<Awaited<ReturnType<typeof deleteComment>>>();
    vi.mocked(deleteComment).mockReturnValueOnce(deleted.promise);
    let removal: Promise<unknown> | undefined;
    act(() => {
      removal = thread().remove(thread().state.comments[0]!);
    });
    expect(localChanges.has(localChangeKeys.deletingComment('c-1'))).toBe(true);
    expect(localChanges.has(localChangeKeys.comments('p-8'))).toBe(true);
    await deleted.answer({ ok: true, data: undefined });
    await act(async () => removal);
    expect(localChanges.has(localChangeKeys.deletingComment('c-1'))).toBe(false);
    expect(localChanges.has(localChangeKeys.comments('p-8'))).toBe(false);
  });
});

