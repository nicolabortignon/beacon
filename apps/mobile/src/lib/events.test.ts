import type { Post } from '@beacon/core';
import { describe, expect, it, vi } from 'vitest';
import { createEventBus, feedActionFor, type AppEvent } from './events';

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

  it("removes a left group's posts from the home feed only", () => {
    expect(feedActionFor({ kind: 'home' }, { type: 'group-left', groupId: 'g-1' })).toEqual({ type: 'group-left', groupId: 'g-1' });
    expect(feedActionFor({ kind: 'hashtag', tag: 'x' }, { type: 'group-left', groupId: 'g-1' })).toBeNull();
  });
});
