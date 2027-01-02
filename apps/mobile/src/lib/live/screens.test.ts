import type { Comment, Post } from '@beacon/core';
import { describe, expect, it } from 'vitest';
import { noReactionsFixture, postPlaceholders, postViewer } from '../../test/fixtures';
import { initialThreadState, threadReducer, type PendingComment, type ThreadState } from '../engagement/thread';
import { feedLiveStep, postScreenLiveStep, threadLookups } from './screens';
import type { CommentChange } from './signals';

const post: Post = {
  id: 'p-1',
  group: { id: 'g-1', name: 'Design', privacy: 'open' },
  author: { id: 'u-1', displayName: 'Ada Lovelace', jobTitle: null, department: null, photo: null },
  body: 'Hello',
  createdAt: '2027-01-01T09:00:00Z',
  editedAt: null,
  pinned: false,
  ...postPlaceholders(),
  viewer: postViewer(),
};

describe('feedLiveStep', () => {
  const home = { kind: 'home' } as const;
  const group = { kind: 'group', groupId: 'g-1' } as const;
  const hashtag = { kind: 'hashtag', tag: 'launch' } as const;

  it('sets counts, replaces edited posts and removes deleted ones in every feed', () => {
    for (const scope of [home, group, hashtag]) {
      expect(feedLiveStep(scope, { type: 'post-counts', postId: 'p-1', counts: { seenCount: 3 } })).toEqual({ type: 'post-live', postId: 'p-1', counts: { seenCount: 3 } });
      expect(feedLiveStep(scope, { type: 'post-refreshed', post })).toEqual({ type: 'post-refreshed', post });
      expect(feedLiveStep(scope, { type: 'post-deleted', postId: 'p-1' })).toEqual({ type: 'post-deleted', postId: 'p-1' });
      expect(feedLiveStep(scope, { type: 'resync' })).toBe('resync');
    }
  });

  it('has only the feeds a new post may be in look for it', () => {
    expect(feedLiveStep(home, { type: 'new-posts', feed: { kind: 'home' } })).toBe('check');
    expect(feedLiveStep(home, { type: 'new-posts', feed: { kind: 'group', groupId: 'g-1' } })).toBeNull();
    expect(feedLiveStep(group, { type: 'new-posts', feed: { kind: 'group', groupId: 'g-1' } })).toBe('check');
    expect(feedLiveStep(group, { type: 'new-posts', feed: { kind: 'group', groupId: 'g-2' } })).toBeNull();
    expect(feedLiveStep(hashtag, { type: 'new-posts', feed: { kind: 'hashtag' } })).toBe('check');
    expect(feedLiveStep(hashtag, { type: 'new-posts', feed: { kind: 'home' } })).toBeNull();
  });

  it('drops a group’s posts from home and hashtag feeds when the reader is no longer in it, and looks for posts after joining', () => {
    expect(feedLiveStep(home, { type: 'membership-changed', groupId: 'g-1', role: null })).toEqual({ type: 'group-left', groupId: 'g-1' });
    expect(feedLiveStep(hashtag, { type: 'membership-changed', groupId: 'g-1', role: null })).toEqual({ type: 'group-left', groupId: 'g-1' });
    // The group's own screen reloads the group, and its posts with it.
    expect(feedLiveStep(group, { type: 'membership-changed', groupId: 'g-1', role: null })).toBeNull();
    expect(feedLiveStep(home, { type: 'membership-changed', groupId: 'g-1', role: 'member' })).toBe('check');
    expect(feedLiveStep(hashtag, { type: 'membership-changed', groupId: 'g-1', role: 'member' })).toBeNull();
  });

  it('keeps a group’s posts in hashtag feeds and Saved for owners and admins who leave it, who still read them (Peacock)', () => {
    const left = { type: 'membership-changed', groupId: 'g-1', role: null } as const;
    const reader = { readsEveryGroup: true };
    expect(feedLiveStep(home, left, reader)).toEqual({ type: 'group-left', groupId: 'g-1' });
    expect(feedLiveStep(hashtag, left, reader)).toBeNull();
    expect(feedLiveStep({ kind: 'saved' }, left, reader)).toBeNull();
    expect(feedLiveStep(hashtag, left, { readsEveryGroup: false })).toEqual({ type: 'group-left', groupId: 'g-1' });
  });

  it('leaves comments to the post’s screen', () => {
    expect(feedLiveStep(home, { type: 'comment-deleted', postId: 'p-1', commentId: 'c-1', removedByModerator: false })).toBeNull();
  });
});

describe('postScreenLiveStep', () => {
  it('takes its own post’s counts and edits', () => {
    expect(postScreenLiveStep('p-1', 'g-1', { type: 'post-counts', postId: 'p-1', counts: { commentCount: 2 } })).toEqual({ kind: 'counts', counts: { commentCount: 2 } });
    expect(postScreenLiveStep('p-1', 'g-1', { type: 'post-counts', postId: 'p-2', counts: { commentCount: 2 } })).toBeNull();
    expect(postScreenLiveStep('p-1', 'g-1', { type: 'post-refreshed', post })).toEqual({ kind: 'replace', post });
  });

  it('says its post was deleted, without leaving the screen', () => {
    expect(postScreenLiveStep('p-1', 'g-1', { type: 'post-deleted', postId: 'p-1' })).toEqual({ kind: 'deleted' });
    expect(postScreenLiveStep('p-1', 'g-1', { type: 'post-deleted', postId: 'p-2' })).toBeNull();
  });

  it('loads the post again after leaving its group, and after resync', () => {
    expect(postScreenLiveStep('p-1', 'g-1', { type: 'membership-changed', groupId: 'g-1', role: null })).toEqual({ kind: 'reload' });
    expect(postScreenLiveStep('p-1', 'g-1', { type: 'membership-changed', groupId: 'g-2', role: null })).toBeNull();
    expect(postScreenLiveStep('p-1', null, { type: 'resync' })).toEqual({ kind: 'reload' });
  });
});

describe('threadLookups', () => {
  const comment = (id: string, parentId: string | null = null, replyCount = 0): Comment => ({
    id,
    postId: 'p-1',
    parentId,
    author: { id: 'u-1', displayName: 'Ada Lovelace', jobTitle: null, department: null, photo: null },
    body: 'Hi',
    createdAt: '2027-01-01T09:00:00Z',
    editedAt: null,
    replyCount,
    reactions: noReactionsFixture(),
    removedByModerator: false,
    viewer: { canEdit: false, canDelete: false, canReply: true, canReact: true },
  });
  const pending = (parentId: string | null): PendingComment => ({
    localId: 'local-1',
    draft: { postId: 'p-1', body: 'Mine', parentId },
    segments: [],
    replyTo: null,
    author: { id: 'u-reader', displayName: 'Me', jobTitle: null, department: null, photo: null },
    createdAt: '2027-01-01T09:00:00Z',
    status: 'sending',
    failure: null,
    unclear: null,
  });
  const loaded = (): ThreadState => {
    let state = threadReducer(initialThreadState, { type: 'start', request: 'initial', requestId: 1 });
    state = threadReducer(state, { type: 'page', requestId: 1, page: { items: [comment('c-1', null, 1), comment('c-2')], olderCursor: null, total: 2 } });
    state = threadReducer(state, { type: 'replies-start', parentId: 'c-1', requestId: 1 });
    return threadReducer(state, { type: 'replies-page', parentId: 'c-1', requestId: 1, page: { items: [comment('r-1', 'c-1')], nextCursor: null } });
  };
  const change = (commentId: string, parentId: string | null | undefined, mine = false): CommentChange => ({ commentId, parentId, mine });

  it('looks at the newest comments for a new one, unless it’s listed or the reader’s on its way', () => {
    expect(threadLookups(loaded(), [change('c-3', null)])).toEqual({ newest: true, edited: [], threads: [] });
    expect(threadLookups(loaded(), [change('c-2', null)])).toEqual({ newest: false, edited: [], threads: [] });
    const sending = threadReducer(loaded(), { type: 'pending-added', pending: pending(null) });
    expect(threadLookups(sending, [change('c-3', null, true)]).newest).toBe(false);
    expect(threadLookups(sending, [change('c-3', null, false)]).newest).toBe(true);
  });

  it('looks at an open thread for a new reply, and at the newest comments for its count', () => {
    expect(threadLookups(loaded(), [change('r-2', 'c-1')])).toEqual({ newest: true, edited: [], threads: ['c-1'] });
    // A thread never opened shows its count only.
    expect(threadLookups(loaded(), [change('r-9', 'c-2')])).toEqual({ newest: true, edited: [], threads: [] });
    expect(threadLookups(loaded(), [change('r-1', 'c-1')])).toEqual({ newest: false, edited: [], threads: [] });
    const replying = threadReducer(loaded(), { type: 'pending-added', pending: pending('c-1') });
    expect(threadLookups(replying, [change('r-2', 'c-1', true)])).toEqual({ newest: false, edited: [], threads: [] });
  });

  it('finds an edited comment where it is listed', () => {
    expect(threadLookups(loaded(), [change('c-2', undefined), change('r-1', undefined), change('x', undefined)])).toEqual({ newest: false, edited: ['c-2'], threads: ['c-1'] });
  });

  it('asks for nothing before the comments have loaded', () => {
    expect(threadLookups(initialThreadState, [change('c-3', null)])).toEqual({ newest: false, edited: [], threads: [] });
  });
});
