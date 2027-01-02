import type { Comment, CommentsPage, UserSummary } from '@beacon/core';
import { describe, expect, it } from 'vitest';
import { noReactionsFixture } from '../../test/fixtures';
import {
  initialThreadState,
  removedCommentCount,
  threadReducer,
  threadRows,
  type PendingComment,
  type ThreadAction,
  type ThreadRow,
  type ThreadState,
} from './thread';

const ada: UserSummary = { id: 'u-ada', displayName: 'Ada Lovelace', jobTitle: null, department: null, photo: null };

/** UUIDv7-shaped IDs that sort by `n`, as real comment IDs sort by time. */
const cid = (n: number) => `01900000-0000-7000-8000-${String(n).padStart(12, '0')}`;

const comment = (n: number, overrides: Partial<Comment> = {}): Comment => ({
  id: cid(n),
  postId: 'p-1',
  parentId: null,
  author: ada,
  body: `Comment ${n}`,
  createdAt: '2027-01-01T09:00:00Z',
  editedAt: null,
  replyCount: 0,
  reactions: noReactionsFixture(),
  removedByModerator: false,
  viewer: { canEdit: false, canDelete: false, canReply: true, canReact: true },
  ...overrides,
});
const reply = (n: number, parent: number, overrides: Partial<Comment> = {}) => comment(n, { parentId: cid(parent), ...overrides });

const page = (items: Comment[], olderCursor: string | null = null, total = items.length): CommentsPage => ({ items, olderCursor, total });

const pending = (localId: string, parentId: string | null = null, overrides: Partial<PendingComment> = {}): PendingComment => ({
  localId,
  draft: { postId: 'p-1', body: `Pending ${localId}`, parentId },
  segments: [{ kind: 'text', text: `Pending ${localId}` }],
  replyTo: null,
  author: ada,
  createdAt: '2027-01-01T10:00:00Z',
  status: 'sending',
  failure: null,
  unclear: null,
  ...overrides,
});

const run = (state: ThreadState, ...actions: ThreadAction[]) => actions.reduce(threadReducer, state);
const loaded = (...actions: ThreadAction[]) => run(initialThreadState, { type: 'start', request: 'initial', requestId: 1 }, ...actions);

/** What the list shows, in order, in a compact form. */
function shown(state: ThreadState): string[] {
  return threadRows(state).map((row: ThreadRow) => {
    switch (row.kind) {
      case 'earlier':
        return `earlier:${row.status}`;
      case 'comment':
        return `${row.comment.parentId === null ? '' : '  '}${Number(row.comment.id.slice(-12))}`;
      case 'pending':
        return `${row.pending.draft.parentId === null ? '' : '  '}pending:${row.pending.localId}:${row.pending.status}`;
      case 'replies':
        return `  replies:${row.control.kind}${'label' in row.control ? `:${row.control.label}` : ''}`;
    }
  });
}

describe('loading comments', () => {
  it('shows the newest page oldest first, with "View earlier comments" when there are more', () => {
    const state = loaded({ type: 'page', requestId: 1, page: page([comment(5), comment(6)], 'older-1', 9) });
    expect(shown(state)).toEqual(['earlier:idle', '5', '6']);
    expect(state.total).toBe(9);
  });

  it('puts earlier comments above, without repeating any', () => {
    const state = loaded(
      { type: 'page', requestId: 1, page: page([comment(5), comment(6)], 'older-1', 4) },
      { type: 'start', request: 'older', requestId: 2 },
      { type: 'page', requestId: 2, page: page([comment(3), comment(4), comment(5)], null, 4) },
    );
    expect(shown(state)).toEqual(['3', '4', '5', '6']);
  });

  it('ignores answers to requests that were replaced', () => {
    const state = loaded({ type: 'start', request: 'refresh', requestId: 2 }, { type: 'page', requestId: 1, page: page([comment(1)]) });
    expect(state.loaded).toBe(false);
  });

  it('says when earlier comments are loading or failed, and keeps the comments on screen', () => {
    const base = loaded({ type: 'page', requestId: 1, page: page([comment(5)], 'older-1', 3) });
    expect(shown(run(base, { type: 'start', request: 'older', requestId: 2 }))).toEqual(['earlier:loading', '5']);
    expect(shown(run(base, { type: 'start', request: 'older', requestId: 2 }, { type: 'failed', requestId: 2, error: { kind: 'network' } }))).toEqual([
      'earlier:error',
      '5',
    ]);
  });

  it('takes new and edited comments from a background check, without moving what’s shown', () => {
    const state = loaded(
      { type: 'page', requestId: 1, page: page([comment(5), comment(6)]) },
      { type: 'checked', page: page([comment(6, { body: 'Edited' }), comment(7)], 'older', 3), since: 0 },
    );
    expect(shown(state)).toEqual(['5', '6', '7']);
    expect(state.comments[1]!.body).toBe('Edited');
    expect(state.total).toBe(3);
  });
});

describe('replies', () => {
  const withParent = () => loaded({ type: 'page', requestId: 1, page: page([comment(1, { replyCount: 3 }), comment(9)]) });

  it('offers to show a comment’s replies', () => {
    expect(shown(withParent())).toEqual(['1', '  replies:show:View 3 replies', '9']);
    expect(shown(loaded({ type: 'page', requestId: 1, page: page([comment(1, { replyCount: 1 })]) }))).toEqual(['1', '  replies:show:View 1 reply']);
  });

  it('loads them oldest first under their comment, then offers more or to hide them', () => {
    let state = run(withParent(), { type: 'replies-start', parentId: cid(1), requestId: 7 });
    expect(shown(state)).toEqual(['1', '  replies:loading', '9']);
    state = run(state, { type: 'replies-page', parentId: cid(1), requestId: 7, page: { items: [reply(2, 1), reply(3, 1)], nextCursor: 'more' } });
    expect(shown(state)).toEqual(['1', '  2', '  3', '  replies:more:View more replies', '9']);
    state = run(state, { type: 'replies-start', parentId: cid(1), requestId: 8 }, { type: 'replies-page', parentId: cid(1), requestId: 8, page: { items: [reply(3, 1), reply(4, 1)], nextCursor: null } });
    expect(shown(state)).toEqual(['1', '  2', '  3', '  4', '  replies:hide:Hide replies', '9']);
    expect(shown(run(state, { type: 'replies-hide', parentId: cid(1) }))).toEqual(['1', '  replies:show:View 3 replies', '9']);
    expect(shown(run(state, { type: 'replies-hide', parentId: cid(1) }, { type: 'replies-show', parentId: cid(1) }))).toEqual(['1', '  2', '  3', '  4', '  replies:hide:Hide replies', '9']);
  });

  it('says when replies failed to load', () => {
    const state = run(withParent(), { type: 'replies-start', parentId: cid(1), requestId: 7 }, { type: 'replies-failed', parentId: cid(1), requestId: 7, error: { kind: 'timeout' } });
    expect(shown(state)).toEqual(['1', '  replies:error', '9']);
  });
});

describe('sending comments', () => {
  const base = () => loaded({ type: 'page', requestId: 1, page: page([comment(1, { replyCount: 2 }), comment(5)], null, 2) });

  it('shows a new comment at the end while it’s sent, then the comment the server made', () => {
    let state = run(base(), { type: 'pending-added', pending: pending('a') });
    expect(shown(state)).toEqual(['1', '  replies:show:View 2 replies', '5', 'pending:a:sending']);
    state = run(state, { type: 'pending-sent', localId: 'a', comment: comment(8) });
    expect(shown(state)).toEqual(['1', '  replies:show:View 2 replies', '5', '8']);
    expect(state.total).toBe(3);
  });

  it('shows a new reply under its comment, and keeps it there once sent, even with the thread closed', () => {
    let state = run(base(), { type: 'pending-added', pending: pending('r', cid(1)) });
    expect(shown(state)).toEqual(['1', '  pending:r:sending', '  replies:show:View 2 replies', '5']);
    state = run(state, { type: 'pending-sent', localId: 'r', comment: reply(9, 1) });
    expect(shown(state)).toEqual(['1', '  9', '  replies:show:View 2 replies', '5']);
    expect(state.comments[0]!.replyCount).toBe(3);
    // Opening the thread lists the reply once, after the ones loaded.
    state = run(state, { type: 'replies-start', parentId: cid(1), requestId: 4 }, { type: 'replies-page', parentId: cid(1), requestId: 4, page: { items: [reply(2, 1), reply(9, 1)], nextCursor: 'm' } });
    expect(shown(state)).toEqual(['1', '  2', '  9', '  replies:more:View more replies', '5']);
  });

  it('keeps a comment that wasn’t sent, marked, until it is sent again or discarded', () => {
    const failure = { message: { title: "Can't reach the server", detail: 'Check your connection, then try again.' }, retryable: true, rejected: null };
    let state = run(base(), { type: 'pending-added', pending: pending('a') }, { type: 'pending-failed', localId: 'a', failure, unclear: null });
    expect(shown(state)).toEqual(['1', '  replies:show:View 2 replies', '5', 'pending:a:failed']);
    expect(state.pending[0]!.failure).toEqual(failure);
    state = run(state, { type: 'pending-retry', localId: 'a' });
    expect(shown(state).at(-1)).toBe('pending:a:sending');
    expect(shown(run(state, { type: 'pending-removed', localId: 'a' }))).toEqual(['1', '  replies:show:View 2 replies', '5']);
  });

  it('keeps comments that are being sent through a reload', () => {
    const state = run(base(), { type: 'pending-added', pending: pending('a') }, { type: 'start', request: 'refresh', requestId: 2 }, { type: 'page', requestId: 2, page: page([comment(5)]) });
    expect(shown(state)).toEqual(['5', 'pending:a:sending']);
  });
});

describe('changes to comments', () => {
  const base = () =>
    run(
      loaded({ type: 'page', requestId: 1, page: page([comment(1, { replyCount: 2 }), comment(5)], null, 2) }),
      { type: 'replies-start', parentId: cid(1), requestId: 2 },
      { type: 'replies-page', parentId: cid(1), requestId: 2, page: { items: [reply(2, 1), reply(3, 1)], nextCursor: null } },
    );

  it('shows an edited comment or reply in place', () => {
    const state = run(base(), { type: 'comment-updated', comment: comment(5, { body: 'Edited' }) }, { type: 'comment-updated', comment: reply(3, 1, { body: 'Also edited' }) });
    expect(state.comments[1]!.body).toBe('Edited');
    expect(state.replies[cid(1)]!.items[1]!.body).toBe('Also edited');
  });

  it('removes a deleted reply and counts one reply fewer', () => {
    const state = run(base(), { type: 'comment-removed', commentId: cid(2) });
    expect(shown(state)).toEqual(['1', '  3', '  replies:hide:Hide replies', '5']);
    expect(state.comments[0]!.replyCount).toBe(1);
  });

  it('turns a comment a moderator removed into its tombstone, keeping its replies and counts', () => {
    const state = run(base(), { type: 'comment-tombstoned', commentId: cid(1) });
    expect(shown(state)).toEqual(['1', '  2', '  3', '  replies:hide:Hide replies', '5']);
    expect(state.comments[0]).toMatchObject({ body: '', removedByModerator: true, replyCount: 2 });
    expect(state.total).toBe(2);
  });

  it('turns a reply a moderator removed into its tombstone in its thread', () => {
    const state = run(base(), { type: 'comment-tombstoned', commentId: cid(2) });
    expect(state.replies[cid(1)]!.items[0]).toMatchObject({ body: '', removedByModerator: true });
    expect(state.comments[0]!.replyCount).toBe(2);
  });

  it('removes a deleted comment with its replies', () => {
    const state = run(base(), { type: 'comment-removed', commentId: cid(1) });
    expect(shown(state)).toEqual(['5']);
    expect(state.total).toBe(1);
    expect(state.replies[cid(1)]).toBeUndefined();
  });

  it('counts how many comments a deletion takes away from the post', () => {
    expect(removedCommentCount(comment(1, { replyCount: 4 }))).toBe(5);
    expect(removedCommentCount(reply(2, 1))).toBe(1);
  });
});

describe('answers to requests made before a change here', () => {
  const liked = { ...noReactionsFixture(), counts: { ...noReactionsFixture().counts, like: 1 }, total: 1, viewerReaction: 'like' as const };
  const base = () => loaded({ type: 'page', requestId: 1, page: page([comment(1, { replyCount: 2 }), comment(5)], null, 2) });

  it('don’t undo a reaction or an edit confirmed after a background check started', () => {
    const before = base();
    const since = before.changes;
    const state = run(
      before,
      { type: 'comment-updated', comment: comment(5, { reactions: liked }) },
      { type: 'comment-updated', comment: comment(1, { replyCount: 2, body: 'Edited' }) },
      { type: 'checked', page: page([comment(1, { replyCount: 2 }), comment(5)]), since },
    );
    expect(state.comments.map((item) => [item.body, item.reactions.viewerReaction])).toEqual([
      ['Edited', null],
      ['Comment 5', 'like'],
    ]);
  });

  it('take a check that started after the change', () => {
    const changed = run(base(), { type: 'comment-updated', comment: comment(5, { reactions: liked }) });
    const state = run(changed, { type: 'checked', page: page([comment(1, { replyCount: 2 }), comment(5, { body: 'Edited elsewhere' })]), since: changed.changes });
    expect(state.comments[1]).toMatchObject({ body: 'Edited elsewhere', reactions: noReactionsFixture() });
  });

  it('don’t bring back a comment deleted here', () => {
    const before = run(base(), { type: 'pending-added', pending: pending('a') }, { type: 'pending-sent', localId: 'a', comment: comment(8) });
    const since = before.changes;
    const state = run(before, { type: 'comment-removed', commentId: cid(8) }, { type: 'checked', page: page([comment(1, { replyCount: 2 }), comment(5), comment(8)]), since });
    expect(shown(state)).toEqual(['1', '  replies:show:View 2 replies', '5']);
  });

  it('keep a reply sent meanwhile in its comment’s count', () => {
    const before = base();
    const since = before.changes;
    const state = run(
      before,
      { type: 'pending-added', pending: pending('r', cid(1)) },
      { type: 'pending-sent', localId: 'r', comment: reply(9, 1) },
      { type: 'checked', page: page([comment(1, { replyCount: 2 }), comment(5)]), since },
    );
    expect(state.comments[0]!.replyCount).toBe(3);
  });

  it('on a reload, keep what changed here and the comments sent meanwhile, and leave deleted ones out', () => {
    const state = run(
      base(),
      { type: 'start', request: 'refresh', requestId: 2 },
      { type: 'comment-updated', comment: comment(5, { reactions: liked }) },
      { type: 'comment-removed', commentId: cid(1) },
      { type: 'pending-added', pending: pending('a') },
      { type: 'pending-sent', localId: 'a', comment: comment(8) },
      { type: 'page', requestId: 2, page: page([comment(1, { replyCount: 2 }), comment(5), comment(6)]) },
    );
    expect(shown(state)).toEqual(['5', '6', '8']);
    expect(state.comments[0]!.reactions.viewerReaction).toBe('like');
  });

  it('when loading earlier comments, don’t bring back one deleted here', () => {
    const state = run(
      loaded({ type: 'page', requestId: 1, page: page([comment(5), comment(6)], 'older-1') }),
      { type: 'start', request: 'older', requestId: 2 },
      { type: 'comment-removed', commentId: cid(5) },
      { type: 'page', requestId: 2, page: page([comment(4), comment(5)], null) },
    );
    expect(shown(state)).toEqual(['4', '6']);
  });

  it('when loading replies, don’t bring back one deleted here or undo a reaction to one', () => {
    const state = run(
      base(),
      { type: 'replies-start', parentId: cid(1), requestId: 2 },
      { type: 'replies-page', parentId: cid(1), requestId: 2, page: { items: [reply(2, 1)], nextCursor: 'more' } },
      { type: 'replies-start', parentId: cid(1), requestId: 3 },
      { type: 'comment-updated', comment: reply(2, 1, { reactions: liked }) },
      { type: 'replies-page', parentId: cid(1), requestId: 3, page: { items: [reply(2, 1), reply(3, 1)], nextCursor: null } },
    );
    expect(state.replies[cid(1)]!.items.map((item) => [Number(item.id.slice(-12)), item.reactions.viewerReaction])).toEqual([
      [2, 'like'],
      [3, null],
    ]);

    const deleted = run(
      base(),
      { type: 'replies-start', parentId: cid(1), requestId: 2 },
      { type: 'replies-page', parentId: cid(1), requestId: 2, page: { items: [reply(2, 1)], nextCursor: 'more' } },
      { type: 'replies-start', parentId: cid(1), requestId: 3 },
      { type: 'comment-removed', commentId: cid(2) },
      { type: 'replies-page', parentId: cid(1), requestId: 3, page: { items: [reply(2, 1), reply(3, 1)], nextCursor: null } },
    );
    expect(shown(deleted)).toEqual(['1', '  3', '  replies:hide:Hide replies', '5']);
  });
});

describe('reply rows', () => {
  it('say whose comment a reply answers, for screen readers', () => {
    const grace: UserSummary = { id: 'u-grace', displayName: 'Grace Hopper', jobTitle: null, department: null, photo: null };
    const state = run(
      loaded({ type: 'page', requestId: 1, page: page([comment(1, { replyCount: 1 })]) }),
      { type: 'replies-start', parentId: cid(1), requestId: 2 },
      { type: 'replies-page', parentId: cid(1), requestId: 2, page: { items: [reply(2, 1, { author: grace })], nextCursor: null } },
    );
    const rows = threadRows(state).filter((row) => row.kind === 'comment');
    expect(rows.map((row) => (row.kind === 'comment' ? row.replyTo : undefined))).toEqual([null, 'Ada Lovelace']);
  });
});

describe('live changes', () => {
  const counts = { like: 2, love: 1, celebrate: 0, thanks: 0, insightful: 0, funny: 0, sad: 0 };
  const withThread = () =>
    run(
      loaded({ type: 'page', requestId: 1, page: page([comment(1, { replyCount: 1 }), comment(3)]) }),
      { type: 'replies-start', parentId: cid(1), requestId: 2 },
      { type: 'replies-page', parentId: cid(1), requestId: 2, page: { items: [reply(2, 1)], nextCursor: null } },
    );

  it('sets a comment’s or a reply’s reaction counts, keeping the reader’s own reaction', () => {
    const mine = run(withThread(), { type: 'comment-updated', comment: reply(2, 1, { reactions: { ...noReactionsFixture(), viewerReaction: 'love' } }) });
    const state = run(
      mine,
      { type: 'comment-reactions', commentId: cid(3), counts, total: 3 },
      { type: 'comment-reactions', commentId: cid(2), counts, total: 3 },
    );
    expect(state.comments[1]?.reactions).toEqual({ counts, total: 3, viewerReaction: null });
    expect(state.replies[cid(1)]?.items[0]?.reactions).toEqual({ counts, total: 3, viewerReaction: 'love' });
    // Not a change made here: a check on its way may still bring the comment's edits.
    expect(state.changes).toBe(mine.changes);
    expect(run(state, { type: 'comment-reactions', commentId: cid(3), counts, total: 3 })).toBe(state);
  });

  it('takes an open thread’s replies as they are now, keeping what changed here since they were asked for', () => {
    const before = withThread();
    const since = before.changes;
    const deletedHere = run(before, { type: 'comment-removed', commentId: cid(2) });
    const state = run(deletedHere, { type: 'replies-refreshed', parentId: cid(1), items: [reply(2, 1), reply(4, 1)], nextCursor: null, since });
    expect(shown(state)).toEqual(['1', '  4', '  replies:hide:Hide replies', '3']);
  });

  it('leaves a thread that isn’t loaded, or is loading, to its own request', () => {
    const state = loaded({ type: 'page', requestId: 1, page: page([comment(1, { replyCount: 1 })]) });
    expect(run(state, { type: 'replies-refreshed', parentId: cid(1), items: [reply(2, 1)], nextCursor: null, since: 0 })).toEqual(state);
  });
});
