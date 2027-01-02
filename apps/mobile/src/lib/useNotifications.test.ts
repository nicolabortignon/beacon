// @vitest-environment jsdom
// useNotifications against a stand-in server whose requests each test answers when it chooses.

import type { ListedNotification, Notification } from '@beacon/core';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeServer } from '../test/fakeServer';
import { createNotificationsStore } from './notifications';
import { useNotifications } from './useNotifications';

/** UUIDv7-shaped IDs that sort by `n`, as real notification IDs sort by time. */
const nid = (n: number) => `01900000-0000-7000-8000-${String(n).padStart(12, '0')}`;

const notification = (n: number, overrides: Partial<Notification> = {}): Notification => ({
  id: nid(n),
  kind: 'post_mention',
  actor: { id: 'u-1', displayName: 'Ana Silva', jobTitle: null, department: null, photo: null },
  group: { id: 'g-1', name: 'Marketing', privacy: 'open' },
  postId: 'p-1',
  commentId: null,
  commentParentId: null,
  excerpt: null,
  createdAt: '2027-01-01T09:00:00Z',
  moderation: null,
  readAt: null,
  ...overrides,
});

const ids = (items: readonly ListedNotification[]) => items.map((item) => Number(item.id.slice(-12)));
const unread = (items: readonly ListedNotification[]) => items.filter((item) => item.readAt === null).map((item) => Number(item.id.slice(-12)));

function setup() {
  const server = fakeServer();
  const store = createNotificationsStore();
  const hook = renderHook(() => useNotifications(server.api, store));
  return { ...server, store, hook };
}

afterEach(cleanup);

describe('useNotifications', () => {
  it('loads the newest page, then the next one at the end of the list', async () => {
    const { to, hook } = setup();
    expect(hook.result.current.state.status).toBe('loading');
    await to('/me/notifications')[0]!.answer(200, { items: [notification(3), notification(2)], nextCursor: 'c2' });
    act(() => hook.result.current.loadMore());
    expect(to('/me/notifications')[1]!.path).toBe('/api/v1/me/notifications?cursor=c2&limit=20');
    await to('/me/notifications')[1]!.answer(200, { items: [notification(1)], nextCursor: null });
    expect(ids(hook.result.current.items)).toEqual([3, 2, 1]);
  });

  it('marks one read at once, then takes the counts the server answers with', async () => {
    const { to, store, hook } = setup();
    store.setCounts({ notifications: 2, chat: 0 });
    await to('/me/notifications')[0]!.answer(200, { items: [notification(2), notification(1)], nextCursor: null });
    act(() => hook.result.current.markRead(hook.result.current.items[0]!));
    expect(unread(hook.result.current.items)).toEqual([1]);
    expect(store.counts()).toEqual({ notifications: 1, chat: 0 });
    const request = to(`/me/notifications/${nid(2)}/read`)[0]!;
    expect(request.method).toBe('POST');
    await request.answer(200, { notifications: 4, chat: 0 });
    expect(store.counts()).toEqual({ notifications: 4, chat: 0 });
  });

  it('leaves one already read alone', async () => {
    const { to, requests, hook } = setup();
    await to('/me/notifications')[0]!.answer(200, { items: [notification(1, { readAt: '2027-01-01T10:00:00Z' })], nextCursor: null });
    act(() => hook.result.current.markRead(hook.result.current.items[0]!));
    expect(requests).toHaveLength(1);
  });

  it('shows one unread again when marking it fails, and checks everything afresh', async () => {
    const { to, store, hook } = setup();
    let invalidated = 0;
    store.onInvalidate(() => invalidated++);
    await to('/me/notifications')[0]!.answer(200, { items: [notification(1)], nextCursor: null });
    act(() => hook.result.current.markRead(hook.result.current.items[0]!));
    await to(`/me/notifications/${nid(1)}/read`)[0]!.answer(503);
    expect(unread(hook.result.current.items)).toEqual([1]);
    expect(invalidated).toBe(1);
  });

  it('marks all read up to the newest shown, and says when it’s done', async () => {
    const { to, store, hook } = setup();
    store.setCounts({ notifications: 30, chat: 1 });
    await to('/me/notifications')[0]!.answer(200, { items: [notification(3), notification(2)], nextCursor: 'c2' });
    expect(hook.result.current.hasUnread).toBe(true);
    let outcome: Promise<unknown> = Promise.resolve();
    act(() => {
      outcome = hook.result.current.markAllRead();
    });
    expect(unread(hook.result.current.items)).toEqual([]);
    expect(store.counts()).toEqual({ notifications: 0, chat: 1 });
    expect(hook.result.current.hasUnread).toBe(false);
    const request = to('/me/notifications/read')[0]!;
    expect(request.body).toEqual({ upTo: nid(3) });
    await request.answer(200, { notifications: 0, chat: 1 });
    await expect(outcome).resolves.toEqual({ ok: true });
  });

  it('shows them unread again when marking all fails, checks the counts afresh, and says why', async () => {
    const { to, store, hook } = setup();
    const invalidated = vi.fn();
    store.onInvalidate(invalidated);
    store.setCounts({ notifications: 2, chat: 0 });
    await to('/me/notifications')[0]!.answer(200, { items: [notification(2), notification(1)], nextCursor: null });
    let outcome: Promise<unknown> = Promise.resolve();
    act(() => {
      outcome = hook.result.current.markAllRead();
    });
    await to('/me/notifications/read')[0]!.answer(429, { type: 'about:blank', title: 'Too many requests', status: 429, code: 'rate_limited' });
    await expect(outcome).resolves.toMatchObject({ ok: false, error: { kind: 'http', code: 'rate_limited' } });
    expect(unread(hook.result.current.items)).toEqual([2, 1]);
    expect(invalidated).toHaveBeenCalledTimes(1);
  });

  it('is busy marking all until the server answers', async () => {
    const { to, hook } = setup();
    await to('/me/notifications')[0]!.answer(200, { items: [notification(1)], nextCursor: null });
    expect(hook.result.current.markingAll).toBe(false);
    act(() => void hook.result.current.markAllRead());
    expect(hook.result.current.markingAll).toBe(true);
    await to('/me/notifications/read')[0]!.answer(200, { notifications: 0, chat: 0 });
    expect(hook.result.current.markingAll).toBe(false);
  });

  it('marks all up to the newest notification sent, even one too malformed to show', async () => {
    const { to, hook } = setup();
    await to('/me/notifications')[0]!.answer(200, { items: [{ ...notification(5), actor: null }, notification(2)], nextCursor: null });
    expect(ids(hook.result.current.items)).toEqual([2]);
    act(() => void hook.result.current.markAllRead());
    expect(to('/me/notifications/read')[0]!.body).toEqual({ upTo: nid(5) });
  });

  it('lists a kind it doesn’t know, so it can be read and counted', async () => {
    const { to, hook } = setup();
    await to('/me/notifications')[0]!.answer(200, { items: [{ ...notification(2), kind: 'post_reaction' }, notification(1)], nextCursor: null });
    expect(hook.result.current.items.map((item) => item.kind)).toEqual(['unknown', 'post_mention']);
  });

  it('ignores the counts of a mark-read answered after a newer one was made', async () => {
    const { to, store, hook } = setup();
    store.setCounts({ notifications: 5, chat: 0 });
    await to('/me/notifications')[0]!.answer(200, { items: [notification(2), notification(1)], nextCursor: null });
    act(() => hook.result.current.markRead(hook.result.current.items[0]!));
    act(() => hook.result.current.markRead(hook.result.current.items[1]!));
    expect(store.counts()).toEqual({ notifications: 3, chat: 0 });
    await to(`/me/notifications/${nid(1)}/read`)[0]!.answer(200, { notifications: 3, chat: 0 });
    await to(`/me/notifications/${nid(2)}/read`)[0]!.answer(200, { notifications: 4, chat: 0 });
    expect(store.counts()).toEqual({ notifications: 3, chat: 0 });
  });

  it('ignores a mark-read answered after signing out', async () => {
    const { to, store, hook } = setup();
    store.setCounts({ notifications: 1, chat: 0 });
    await to('/me/notifications')[0]!.answer(200, { items: [notification(1)], nextCursor: null });
    act(() => hook.result.current.markRead(hook.result.current.items[0]!));
    act(() => store.clear());
    await to(`/me/notifications/${nid(1)}/read`)[0]!.answer(200, { notifications: 0, chat: 0 });
    expect(store.counts()).toBeNull();
  });

  it('has nothing to mark before anything is shown', async () => {
    const { hook } = setup();
    let outcome: unknown;
    await act(async () => {
      outcome = await hook.result.current.markAllRead();
    });
    expect(outcome).toBeNull();
  });

  it('checks quietly for new ones when notifications are invalidated, keeping those loaded', async () => {
    const { to, store, hook } = setup();
    await to('/me/notifications')[0]!.answer(200, { items: [notification(2), notification(1)], nextCursor: null });
    act(() => store.invalidate());
    const check = to('/me/notifications')[1]!;
    expect(hook.result.current.state.status).toBe('done');
    await check.answer(200, { items: [notification(3), notification(2)], nextCursor: 'c2' });
    expect(ids(hook.result.current.items)).toEqual([3, 2, 1]);
  });

  it('checks for new ones when the unread count rises', async () => {
    const { to, store } = setup();
    store.setCounts({ notifications: 1, chat: 0 });
    await to('/me/notifications')[0]!.answer(200, { items: [notification(1)], nextCursor: null });
    act(() => store.setCounts({ notifications: 0, chat: 0 }));
    expect(to('/me/notifications')).toHaveLength(1);
    act(() => store.setCounts({ notifications: 1, chat: 0 }));
    expect(to('/me/notifications')).toHaveLength(2);
  });

  it('tries a first page that failed again when invalidated, instead of checking', async () => {
    const { to, store, hook } = setup();
    await to('/me/notifications')[0]!.answer(503);
    expect(hook.result.current.state.status).toBe('error');
    act(() => store.invalidate());
    expect(hook.result.current.state.status).toBe('loading');
    await to('/me/notifications')[1]!.answer(200, { items: [notification(1)], nextCursor: null });
    expect(ids(hook.result.current.items)).toEqual([1]);
  });

  it('keeps one marked read here over a check the server answered before it knew', async () => {
    const { to, store, hook } = setup();
    await to('/me/notifications')[0]!.answer(200, { items: [notification(1)], nextCursor: null });
    act(() => store.invalidate());
    act(() => hook.result.current.markRead(hook.result.current.items[0]!));
    await to('/me/notifications')[1]!.answer(200, { items: [notification(1)], nextCursor: null });
    expect(unread(hook.result.current.items)).toEqual([]);
  });
});
