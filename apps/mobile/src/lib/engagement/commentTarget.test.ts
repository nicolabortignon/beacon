import type { Comment } from '@beacon/core';
import { describe, expect, it } from 'vitest';
import { noReactionsFixture } from '../../test/fixtures';
import { PAGES_TO_FIND, commentTargetFrom, nextTargetStep, type TargetSearch } from './commentTarget';
import { initialThreadState, type RepliesState, type ThreadState } from './thread';

const comment = (id: string, overrides: Partial<Comment> = {}): Comment => ({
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

const replies = (items: Comment[], overrides: Partial<RepliesState> = {}): RepliesState => ({
  items,
  nextCursor: null,
  loaded: true,
  expanded: true,
  status: 'done',
  error: null,
  requestId: 1,
  added: [],
  since: 0,
  ...overrides,
});

const fresh: TargetSearch = { olderPages: 0, replyPages: 0, openedThread: null };

describe('commentTargetFrom', () => {
  it('reads the comment, and the reply in its thread, from the post’s address', () => {
    expect(commentTargetFrom({ commentId: 'c-7' })).toEqual({ commentId: 'c-7', replyId: null });
    expect(commentTargetFrom({ commentId: 'c-7', replyId: 'c-9' })).toEqual({ commentId: 'c-7', replyId: 'c-9' });
  });

  it('has none without a comment, or with one given twice', () => {
    expect(commentTargetFrom({})).toBeNull();
    expect(commentTargetFrom({ commentId: '' })).toBeNull();
    expect(commentTargetFrom({ commentId: ['c-7', 'c-8'] })).toBeNull();
    expect(commentTargetFrom({ replyId: 'c-9' })).toBeNull();
  });
});

describe('nextTargetStep', () => {
  const top = { commentId: 'c-7', replyId: null };
  const reply = { commentId: 'c-7', replyId: 'c-9' };

  it('waits while the comments load', () => {
    expect(nextTargetStep(initialThreadState, top, fresh)).toEqual({ kind: 'wait' });
    expect(nextTargetStep(loaded([], { status: 'loading', request: 'older' }), top, fresh)).toEqual({ kind: 'wait' });
  });

  it('shows a comment that is there', () => {
    expect(nextTargetStep(loaded([comment('c-6'), comment('c-7')]), top, fresh)).toEqual({ kind: 'found', key: 'c-7' });
  });

  it('loads earlier comments until it’s there, ten pages at most', () => {
    const state = loaded([comment('c-8')], { olderCursor: 'o1' });
    expect(nextTargetStep(state, top, fresh)).toEqual({ kind: 'older' });
    expect(nextTargetStep(state, top, { ...fresh, olderPages: PAGES_TO_FIND })).toEqual({ kind: 'not-found' });
    expect(PAGES_TO_FIND).toBe(10);
  });

  it('gives up when there are no earlier comments, or they failed to load, or the comments did', () => {
    expect(nextTargetStep(loaded([comment('c-8')]), top, fresh)).toEqual({ kind: 'not-found' });
    const failed = loaded([comment('c-8')], { olderCursor: 'o1', request: 'older', status: 'error', error: { kind: 'network' } });
    expect(nextTargetStep(failed, top, fresh)).toEqual({ kind: 'not-found' });
    expect(nextTargetStep({ ...initialThreadState, status: 'error', error: { kind: 'network' } }, top, fresh)).toEqual({ kind: 'not-found' });
  });

  it('opens the thread of a reply’s comment, then shows the reply', () => {
    const closed = loaded([comment('c-7', { replyCount: 2 })]);
    expect(nextTargetStep(closed, reply, fresh)).toEqual({ kind: 'show-replies', parentId: 'c-7' });
    const loading = { ...closed, replies: { 'c-7': replies([], { status: 'loading', loaded: false }) } };
    expect(nextTargetStep(loading, reply, fresh)).toEqual({ kind: 'wait' });
    const open = { ...closed, replies: { 'c-7': replies([comment('c-8', { parentId: 'c-7' }), comment('c-9', { parentId: 'c-7' })]) } };
    expect(nextTargetStep(open, reply, fresh)).toEqual({ kind: 'found', key: 'c-9' });
  });

  it('opens a thread closed since its replies loaded', () => {
    const hidden = loaded([comment('c-7', { replyCount: 1 })], { replies: { 'c-7': replies([comment('c-9', { parentId: 'c-7' })], { expanded: false }) } });
    expect(nextTargetStep(hidden, reply, fresh)).toEqual({ kind: 'show-replies', parentId: 'c-7' });
  });

  it('doesn’t open again a thread it opened that the reader has closed, and settles for its comment', () => {
    const closed = loaded([comment('c-7', { replyCount: 2 })], { replies: { 'c-7': replies([comment('c-8', { parentId: 'c-7' })], { expanded: false, nextCursor: 'r2' }) } });
    expect(nextTargetStep(closed, reply, { ...fresh, openedThread: 'c-7' })).toEqual({ kind: 'found', key: 'c-7' });
  });

  it('loads more of the thread until the reply is there, then settles for its comment', () => {
    const partial = loaded([comment('c-7', { replyCount: 40 })], { replies: { 'c-7': replies([comment('c-8', { parentId: 'c-7' })], { nextCursor: 'r2' }) } });
    expect(nextTargetStep(partial, reply, fresh)).toEqual({ kind: 'more-replies', parentId: 'c-7' });
    expect(nextTargetStep(partial, reply, { ...fresh, replyPages: PAGES_TO_FIND })).toEqual({ kind: 'found', key: 'c-7' });
  });

  it('settles for the comment when its thread doesn’t have the reply, or fails to load', () => {
    const without = loaded([comment('c-7', { replyCount: 1 })], { replies: { 'c-7': replies([comment('c-8', { parentId: 'c-7' })]) } });
    expect(nextTargetStep(without, reply, fresh)).toEqual({ kind: 'found', key: 'c-7' });
    const failed = loaded([comment('c-7', { replyCount: 1 })], { replies: { 'c-7': replies([], { status: 'error', loaded: false, error: { kind: 'network' } }) } });
    expect(nextTargetStep(failed, reply, fresh)).toEqual({ kind: 'found', key: 'c-7' });
  });

  it('shows a reply the person sent here, under its closed thread', () => {
    const added = loaded([comment('c-7', { replyCount: 1 })], { replies: { 'c-7': replies([], { loaded: false, expanded: false, status: 'idle', added: [comment('c-9', { parentId: 'c-7' })] }) } });
    expect(nextTargetStep(added, reply, fresh)).toEqual({ kind: 'found', key: 'c-9' });
  });
});
