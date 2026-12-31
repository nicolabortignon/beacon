import type { Post } from '@beacon/core';
import { describe, expect, it, vi } from 'vitest';
import { createEventBus, feedActionFor, postScreenActionFor, restartsFeed, type AppEvent } from './events';

const post = (groupId: string): Post => ({
  id: 'p-1',
  group: { id: groupId, name: 'Design', privacy: 'open' },
  author: { id: 'u-1', displayName: 'Ada Lovelace', jobTitle: null, department: null },
  body: 'Hello',
  createdAt: '2026-12-31T09:00:00Z',
  editedAt: null,
  pinned: false,
  viewer: { canEdit: true, canDelete: true, canPin: false },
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

  it("removes a left group's posts from the home and hashtag feeds", () => {
    const left: AppEvent = { type: 'group-left', groupId: 'g-1' };
    expect(feedActionFor({ kind: 'home' }, left)).toEqual({ type: 'group-left', groupId: 'g-1' });
    expect(feedActionFor({ kind: 'hashtag', tag: 'x' }, left)).toEqual({ type: 'group-left', groupId: 'g-1' });
    expect(feedActionFor({ kind: 'group', groupId: 'g-1' }, left)).toBeNull();
  });
});

describe('restartsFeed', () => {
  it('starts the left group’s own feed again, since its posts may now be for members only', () => {
    const left: AppEvent = { type: 'group-left', groupId: 'g-1' };
    expect(restartsFeed({ kind: 'group', groupId: 'g-1' }, left)).toBe(true);
    expect(restartsFeed({ kind: 'group', groupId: 'g-2' }, left)).toBe(false);
    expect(restartsFeed({ kind: 'home' }, left)).toBe(false);
    expect(restartsFeed({ kind: 'group', groupId: 'g-1' }, { type: 'post-removed', postId: 'p-1' })).toBe(false);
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
