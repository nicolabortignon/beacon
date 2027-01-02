import type { Post } from '@beacon/core';
import { describe, expect, it, vi } from 'vitest';
import { createEventBus, feedActionFor, patchPost, postScreenActionFor, type AppEvent } from './events';
import { noReactionsFixture, postPlaceholders, postViewer } from '../test/fixtures';

const post = (groupId: string): Post => ({
  id: 'p-1',
  group: { id: groupId, name: 'Design', privacy: 'open' },
  author: { id: 'u-1', displayName: 'Ada Lovelace', jobTitle: null, department: null, photo: null },
  body: 'Hello',
  createdAt: '2026-12-31T09:00:00Z',
  editedAt: null,
  pinned: false,
  ...postPlaceholders(),
  viewer: postViewer({ canEdit: true, canDelete: true }),
});

describe('createEventBus', () => {
  it('delivers events to every subscriber until they unsubscribe', () => {
    const bus = createEventBus();
    const first = vi.fn();
    const second = vi.fn();
    const stopFirst = bus.subscribe(first);
    bus.subscribe(second);
    const event: AppEvent = { type: 'post-removed', postId: 'p-1' };
    bus.emit(event);
    stopFirst();
    bus.emit(event);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(2);
  });

  it('still reaches every listener when one unsubscribes while handling the event', () => {
    const bus = createEventBus();
    const later = vi.fn();
    const stop = bus.subscribe(() => stop());
    bus.subscribe(later);
    bus.emit({ type: 'group-left', groupId: 'g-1' });
    expect(later).toHaveBeenCalledOnce();
  });
});

describe('feedActionFor', () => {
  it('sends a new post to the home feed and to its own group feed only', () => {
    const created: AppEvent = { type: 'post-created', post: post('g-1') };
    expect(feedActionFor({ kind: 'home' }, created)).toEqual({ type: 'post-created', post: post('g-1') });
    expect(feedActionFor({ kind: 'group', groupId: 'g-1' }, created)).toEqual({ type: 'post-created', post: post('g-1') });
    expect(feedActionFor({ kind: 'group', groupId: 'g-2' }, created)).toBeNull();
    expect(feedActionFor({ kind: 'hashtag', tag: 'design' }, created)).toBeNull();
  });

  it('applies edits and deletions wherever the post is listed', () => {
    for (const scope of [{ kind: 'home' }, { kind: 'group', groupId: 'g-2' }, { kind: 'hashtag', tag: 'x' }] as const) {
      expect(feedActionFor(scope, { type: 'post-updated', post: post('g-1') })).toMatchObject({ type: 'post-updated' });
      expect(feedActionFor(scope, { type: 'post-removed', postId: 'p-1' })).toEqual({ type: 'post-removed', postId: 'p-1' });
    }
  });

  it("removes a left group's posts from the home and hashtag feeds, and Saved", () => {
    const left: AppEvent = { type: 'group-left', groupId: 'g-1' };
    expect(feedActionFor({ kind: 'home' }, left)).toEqual({ type: 'group-left', groupId: 'g-1' });
    expect(feedActionFor({ kind: 'hashtag', tag: 'x' }, left)).toEqual({ type: 'group-left', groupId: 'g-1' });
    expect(feedActionFor({ kind: 'saved' }, left)).toEqual({ type: 'group-left', groupId: 'g-1' });
    expect(feedActionFor({ kind: 'group', groupId: 'g-1' }, left)).toBeNull();
  });

  it("keeps a left group's posts in hashtag feeds and Saved for owners and admins, who still read them (Peacock)", () => {
    const left: AppEvent = { type: 'group-left', groupId: 'g-1' };
    const reader = { readsEveryGroup: true };
    // Home lists the groups the reader is in, whoever they are.
    expect(feedActionFor({ kind: 'home' }, left, reader)).toEqual({ type: 'group-left', groupId: 'g-1' });
    expect(feedActionFor({ kind: 'hashtag', tag: 'x' }, left, reader)).toBeNull();
    expect(feedActionFor({ kind: 'saved' }, left, reader)).toBeNull();
    expect(feedActionFor({ kind: 'hashtag', tag: 'x' }, left, { readsEveryGroup: false })).toEqual({ type: 'group-left', groupId: 'g-1' });
  });

  it('keeps new posts out of Saved, and shows changes to the posts it lists', () => {
    expect(feedActionFor({ kind: 'saved' }, { type: 'post-created', post: post('g-1') })).toBeNull();
    const settings = { saved: false };
    expect(feedActionFor({ kind: 'saved' }, { type: 'post-patched', postId: 'p-1', patch: { settings } })).toEqual({
      type: 'post-patched',
      postId: 'p-1',
      patch: { settings },
    });
  });
});

describe('postScreenActionFor', () => {
  const shown = post('g-1');

  it('shows an edit or pin of the post, and says when it was deleted', () => {
    const edited = { ...shown, body: 'Edited' };
    expect(postScreenActionFor(shown.id, shown.group.id, { type: 'post-updated', post: edited })).toEqual({ kind: 'replace', post: edited });
    expect(postScreenActionFor(shown.id, shown.group.id, { type: 'post-removed', postId: shown.id })).toEqual({ kind: 'deleted' });
  });

  it('loads the post again when the person leaves its group, since they may no longer be able to read it', () => {
    expect(postScreenActionFor(shown.id, shown.group.id, { type: 'group-left', groupId: 'g-1' })).toEqual({ kind: 'reload' });
    expect(postScreenActionFor(shown.id, shown.group.id, { type: 'group-left', groupId: 'g-2' })).toBeNull();
  });

  it('can say the post was deleted before it has loaded', () => {
    expect(postScreenActionFor('p-1', null, { type: 'post-removed', postId: 'p-1' })).toEqual({ kind: 'deleted' });
    expect(postScreenActionFor('p-1', null, { type: 'group-left', groupId: 'g-1' })).toBeNull();
  });

  it('ignores other posts, and the group changing', () => {
    expect(postScreenActionFor(shown.id, shown.group.id, { type: 'post-removed', postId: 'p-2' })).toBeNull();
    expect(postScreenActionFor(shown.id, shown.group.id, { type: 'post-updated', post: { ...shown, id: 'p-2' } })).toBeNull();
    expect(postScreenActionFor(shown.id, shown.group.id, { type: 'post-created', post: { ...shown, id: 'p-2' } })).toBeNull();
  });
});

describe('a change to part of a post’s engagement', () => {
  const liked = { ...noReactionsFixture(), counts: { ...noReactionsFixture().counts, like: 1 }, total: 1, viewerReaction: 'like' as const, recent: [] };
  const patched: AppEvent = { type: 'post-patched', postId: 'p-1', patch: { reactions: liked } };

  it('reaches every feed that may list the post', () => {
    for (const scope of [{ kind: 'home' }, { kind: 'group', groupId: 'g-1' }, { kind: 'hashtag', tag: 'design' }] as const) {
      expect(feedActionFor(scope, patched)).toEqual({ type: 'post-patched', postId: 'p-1', patch: { reactions: liked } });
    }
  });

  it('reaches the post’s own screen, and no other', () => {
    expect(postScreenActionFor('p-1', 'g-1', patched)).toEqual({ kind: 'patch', patch: { reactions: liked } });
    expect(postScreenActionFor('p-2', 'g-1', patched)).toBeNull();
  });

  it('changes only what it names, keeping the rest of each screen’s own copy', () => {
    const fresher = { ...post('g-1'), body: 'Edited', commentCount: 4 };
    expect(patchPost(fresher, { reactions: liked })).toEqual({ ...fresher, reactions: liked });
  });

  it('sets the reader’s own settings in each copy’s own viewer flags, leaving the others', () => {
    // This screen's copy is newer: the reader may no longer edit it.
    const copy = { ...post('g-1'), viewer: postViewer({ canPin: true, following: true }) };
    expect(patchPost(copy, { settings: { saved: true, muted: true, following: false } }).viewer).toEqual(
      postViewer({ canPin: true, saved: true, muted: true }),
    );
    expect(patchPost(copy, { settings: { saved: true } }).viewer).toEqual(postViewer({ canPin: true, following: true, saved: true }));
  });
});
