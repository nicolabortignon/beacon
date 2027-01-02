import type { ListedNotification, Notification, UnreadCounts } from '@beacon/core';
import { describe, expect, it, vi } from 'vitest';
import { createApiClient } from './api';
import { createPhotoSource } from './media/urls';
import { initialListState, type ListState } from './pagedList';
import {
  NO_READ_MARKS,
  countsAfterReadingAll,
  countsAfterReadingOne,
  createNotificationsStore,
  hasUnread,
  markAllRead,
  markRead,
  notificationListReducer,
  notificationRoute,
  notificationRow,
  unmarkRead,
  withReadMarks,
} from './notifications';
import { MINUTE_MS } from './time';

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
const counts = (notifications: number): UnreadCounts => ({ notifications, chat: 0 });

describe('the notifications store', () => {
  it('has no counts until the first answer, then tells its listeners of each change', () => {
    const store = createNotificationsStore();
    const listener = vi.fn();
    store.subscribe(listener);
    expect(store.counts()).toBeNull();
    store.fetched(store.beginFetch(), counts(3));
    expect(store.counts()).toEqual(counts(3));
    store.setCounts(counts(3));
    expect(listener).toHaveBeenCalledTimes(1);
    store.setCounts(counts(2));
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('keeps the same counts object until they change, as React needs', () => {
    const store = createNotificationsStore();
    store.setCounts(counts(3));
    const first = store.counts();
    store.setCounts(counts(3));
    expect(store.counts()).toBe(first);
  });

  it('ignores a fetch that began before the counts changed here, which would undo marking read', () => {
    const store = createNotificationsStore();
    store.setCounts(counts(5));
    const token = store.beginFetch();
    store.setCounts(counts(4));
    store.fetched(token, counts(5));
    expect(store.counts()).toEqual(counts(4));
  });

  it('takes answers to fetches that overlap each other', () => {
    const store = createNotificationsStore();
    const first = store.beginFetch();
    const second = store.beginFetch();
    store.fetched(first, counts(1));
    store.fetched(second, counts(2));
    expect(store.counts()).toEqual(counts(2));
  });

  it('asks everything showing notifications to load them again when invalidated', () => {
    const store = createNotificationsStore();
    const listener = vi.fn();
    const stop = store.onInvalidate(listener);
    store.invalidate();
    expect(listener).toHaveBeenCalledTimes(1);
    stop();
    store.invalidate();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('ignores the counts of a mark-read a newer one has overtaken', () => {
    const store = createNotificationsStore();
    const first = store.beginMutation();
    store.setCounts(counts(4), first);
    const second = store.beginMutation();
    store.setCounts(counts(3), second);
    // The first answer arrives last, from before the second was made.
    store.setCounts(counts(3), second);
    store.setCounts(counts(4), first);
    expect(store.counts()).toEqual(counts(3));
  });

  it('ignores answers to mark-reads made before signing out', () => {
    const store = createNotificationsStore();
    const token = store.beginMutation();
    store.clear();
    store.setCounts(counts(2), token);
    expect(store.counts()).toBeNull();
  });

  it('forgets the counts on signing out, and answers still on their way', () => {
    const store = createNotificationsStore();
    store.setCounts(counts(3));
    const token = store.beginFetch();
    store.clear();
    store.fetched(token, counts(3));
    expect(store.counts()).toBeNull();
  });
});

describe('counts marked read ahead of the answer', () => {
  it('take one off, but 100 stands for "99+", so one fewer may still be 100 or more', () => {
    expect(countsAfterReadingOne(counts(3))).toEqual(counts(2));
    expect(countsAfterReadingOne(counts(0))).toEqual(counts(0));
    expect(countsAfterReadingOne(counts(100))).toEqual(counts(100));
  });

  it('are none after marking all, leaving chats alone', () => {
    expect(countsAfterReadingAll({ notifications: 7, chat: 2 })).toEqual({ notifications: 0, chat: 2 });
  });
});

describe('read marks', () => {
  const at = '2027-01-01T12:00:00Z';
  const items = [notification(3), notification(2), notification(1, { readAt: '2027-01-01T10:00:00Z' })];

  it('show a notification read here at once, and unread again when that fails', () => {
    const marks = markRead(NO_READ_MARKS, nid(2), at);
    expect(withReadMarks(items, marks).map((item) => item.readAt)).toEqual([null, at, '2027-01-01T10:00:00Z']);
    expect(withReadMarks(items, unmarkRead(marks, nid(2))).map((item) => item.readAt)).toEqual([null, null, '2027-01-01T10:00:00Z']);
  });

  it('show everything up to the newest shown read after "Mark all as read", not those that arrived since', () => {
    const marks = markAllRead(NO_READ_MARKS, nid(2), at);
    const shown = withReadMarks([notification(4), ...items], marks);
    expect(shown.map((item) => item.readAt)).toEqual([null, null, at, '2027-01-01T10:00:00Z']);
  });

  it('keep a notification read when the server still lists it unread from before', () => {
    const marks = markRead(NO_READ_MARKS, nid(3), at);
    expect(withReadMarks([notification(3)], marks)[0]!.readAt).toBe(at);
  });

  it('never move "Mark all as read" back to an older notification', () => {
    const marks = markAllRead(markAllRead(NO_READ_MARKS, nid(3), at), nid(2), at);
    expect(marks.upTo?.id).toBe(nid(3));
  });

  it('leave the list as it is when nothing is marked', () => {
    expect(withReadMarks(items, NO_READ_MARKS)).toBe(items);
  });
});

describe('hasUnread', () => {
  it('is true while a notification shown is unread', () => {
    expect(hasUnread([notification(1)], counts(0))).toBe(true);
    expect(hasUnread([notification(1, { readAt: 'x' })], counts(0))).toBe(false);
  });

  it('is true when unread ones are further down than those shown', () => {
    expect(hasUnread([notification(1, { readAt: 'x' })], counts(4))).toBe(true);
  });

  it('is false with nothing shown: there is nothing to mark up to', () => {
    expect(hasUnread([], counts(4))).toBe(false);
  });
});

describe('notificationListReducer', () => {
  const loaded = (items: Notification[], nextCursor: string | null = null): ListState<Notification> => ({
    ...initialListState<Notification>(),
    items,
    nextCursor,
    status: 'done',
    requestId: 1,
  });

  it('pages as other lists do', () => {
    const started = notificationListReducer(initialListState(), { type: 'start', request: 'search', requestId: 1, query: '' });
    const first = notificationListReducer(started, { type: 'page', requestId: 1, page: { items: [notification(2)], nextCursor: 'c2' } });
    expect(ids(first.items)).toEqual([2]);
  });

  it('puts new notifications from a background check on top, and keeps those further down', () => {
    const state = loaded([notification(5), notification(4), notification(3), notification(2)], 'c2');
    const checked = notificationListReducer(state, {
      type: 'checked',
      page: { items: [notification(7), notification(6), notification(5, { readAt: 'x' })], nextCursor: 'c9' },
    });
    expect(ids(checked.items)).toEqual([7, 6, 5, 4, 3, 2]);
    expect(checked.items[2]!.readAt).toBe('x');
    // The next page still follows the last one loaded.
    expect(checked.nextCursor).toBe('c2');
  });

  it('starts again from the check when its page doesn’t reach those loaded, leaving no gap', () => {
    // Three a page: [3, 2, 1] loaded, and five arrived since, so the check's page is [8, 7, 6].
    const state = loaded([notification(3), notification(2), notification(1)], 'c1');
    const checked = notificationListReducer(state, {
      type: 'checked',
      page: { items: [notification(8), notification(7), notification(6)], nextCursor: 'c6' },
    });
    expect(ids(checked.items)).toEqual([8, 7, 6]);
    expect(checked.nextCursor).toBe('c6');
  });

  it('takes a last page as the whole list, dropping older ones no longer listed', () => {
    const state = loaded([notification(5), notification(4), notification(3), notification(2), notification(1)]);
    const checked = notificationListReducer(state, { type: 'checked', page: { items: [notification(6), notification(5), notification(3)], nextCursor: null } });
    expect(ids(checked.items)).toEqual([6, 5, 3]);
    expect(checked.nextCursor).toBeNull();
  });

  it('drops notifications the check no longer lists, such as one whose post was deleted', () => {
    const state = loaded([notification(5), notification(4), notification(3)]);
    const checked = notificationListReducer(state, { type: 'checked', page: { items: [notification(5), notification(3)], nextCursor: null } });
    expect(ids(checked.items)).toEqual([5, 3]);
  });

  it('takes the check’s next page when everything loaded was on it', () => {
    const checked = notificationListReducer(loaded([notification(2)]), { type: 'checked', page: { items: [notification(3), notification(2)], nextCursor: 'c1' } });
    expect(checked.nextCursor).toBe('c1');
  });

  it('empties the list when the check finds none', () => {
    const checked = notificationListReducer(loaded([notification(2)]), { type: 'checked', page: { items: [], nextCursor: null } });
    expect(checked.items).toEqual([]);
  });

  it('ignores a check before the first page has loaded, or while a refresh is loading', () => {
    const page = { items: [notification(9)], nextCursor: null };
    const loading = notificationListReducer(initialListState(), { type: 'start', request: 'search', requestId: 1, query: '' });
    expect(notificationListReducer(loading, { type: 'checked', page })).toBe(loading);
    const refreshing: ListState<Notification> = { ...loaded([notification(1)]), request: 'refresh', status: 'loading' };
    expect(notificationListReducer(refreshing, { type: 'checked', page })).toBe(refreshing);
  });

  it('clears a failed refresh once a check gets through, but not a failed next page', () => {
    const page = { items: [notification(3)], nextCursor: 'c3' };
    const failedRefresh: ListState<Notification> = { ...loaded([notification(3)]), request: 'refresh', status: 'error', error: { kind: 'network' } };
    expect(notificationListReducer(failedRefresh, { type: 'checked', page })).toMatchObject({ status: 'done', error: null });
    const failedMore: ListState<Notification> = {
      ...loaded([notification(3), notification(2)], 'c1'),
      request: 'load-more',
      status: 'error',
      error: { kind: 'network' },
    };
    expect(notificationListReducer(failedMore, { type: 'checked', page })).toMatchObject({ status: 'error', nextCursor: 'c1' });
  });
});

describe('notificationRow', () => {
  const now = Date.parse('2027-01-01T09:05:00Z');

  it('says who did what, where, and when, for the list item', () => {
    const row = notificationRow(notification(1, { excerpt: 'Launch on Friday?' }), now);
    expect(row).toEqual({
      actorName: 'Ana Silva',
      actorId: 'u-1',
      action: 'mentioned you in',
      target: 'Marketing',
      excerpt: 'Launch on Friday?',
      time: '5 minutes ago',
      isUnread: true,
      accessibilityHint: 'Opens the post',
      actorPhoto: null,
    });
  });

  it('shows the actor’s photo over their initials', () => {
    const api = createApiClient({ baseUrl: 'https://beacon.example.com', token: 'tok_123' });
    const media = '0190a3c4-5e6f-7a8b-9c0d-1e2f3a4b5c6d';
    const photo = { thumb: `/api/v1/media/${media}/thumb`, large: `/api/v1/media/${media}/large` };
    const withPhoto = notification(1, { actor: { id: 'u-1', displayName: 'Ana Silva', jobTitle: null, department: null, photo } });
    expect(notificationRow(withPhoto, now, createPhotoSource(api, 2)).actorPhoto).toEqual({
      uri: `https://beacon.example.com/api/v1/media/${media}/thumb`,
      headers: { Authorization: 'Bearer tok_123' },
    });
    expect(notificationRow(notification(1), now, createPhotoSource(api, 2)).actorPhoto).toBeNull();
  });

  it('opens the comment for comment kinds, and says when it was read', () => {
    const row = notificationRow(notification(1, { kind: 'post_comment', commentId: 'c-7', readAt: 'x' }), now + 60 * MINUTE_MS);
    expect(row).toMatchObject({ action: 'commented on your post in', time: '1 hour ago', isUnread: false, accessibilityHint: 'Opens the comment' });
  });

  it('says a kind the app doesn’t know in general words, and opens its post', () => {
    const row = notificationRow({ ...notification(1, { commentId: 'c-7' }), kind: 'unknown', rawKind: 'post_reaction' }, now);
    expect(row).toMatchObject({ actorName: 'Ana Silva', action: 'was active in', target: 'Marketing', accessibilityHint: 'Opens the post' });
    expect(notificationRoute({ ...notification(1, { commentId: 'c-7' }), kind: 'unknown' })).toEqual({ pathname: '/posts/[id]', params: { id: 'p-1' } });
  });

  it('says who made the reader a group’s admin, and opens the group', () => {
    const appointed = notification(1, { kind: 'group_admin_appointed', postId: null, excerpt: null });
    expect(notificationRow(appointed, now)).toMatchObject({
      actorName: 'Ana Silva',
      action: 'made you an admin of',
      target: 'Marketing',
      excerpt: null,
      accessibilityHint: 'Opens the group',
    });
  });

  it('says who added the reader to a required group, and opens the group', () => {
    const added = notification(1, { kind: 'required_group_added', postId: null, excerpt: null });
    expect(notificationRow(added, now)).toMatchObject({
      actorName: 'Ana Silva',
      action: 'added you to the required group',
      target: 'Marketing',
      excerpt: null,
      accessibilityHint: 'Opens the group',
    });
    expect(notificationRoute(added)).toEqual({ pathname: '/groups/[id]', params: { id: 'g-1' } });
  });

  it('says which owner or admin used their admin rights to join a secret group, and opens the group (Peacock)', () => {
    const joined = notification(1, { kind: 'org_admin_joined', group: { id: 'g-9', name: 'Board', privacy: 'secret' }, postId: null, excerpt: null });
    expect(notificationRow(joined, now)).toMatchObject({
      actorName: 'Ana Silva',
      actorId: 'u-1',
      action: 'used their admin rights to join',
      target: 'Board',
      excerpt: null,
      isUnread: true,
      accessibilityHint: 'Opens the group',
    });
    expect(notificationRoute(joined)).toEqual({ pathname: '/groups/[id]', params: { id: 'g-9' } });
  });

  it('leaves the time out when the server sent none it can read', () => {
    expect(notificationRow(notification(1, { createdAt: 'soon' }), now).time).toBe('');
  });

  it('carries the actor’s account ID, so the row’s avatar has their own colour rather than grey', () => {
    const maya = { id: '0190a5d2-0000-7000-8000-000000000001', displayName: 'Maya Lindqvist', jobTitle: null, department: null, photo: null };
    expect(notificationRow(notification(1, { actor: maya }), now)).toMatchObject({ actorName: 'Maya Lindqvist', actorId: maya.id });
  });
});

describe('moderation notifications', () => {
  const now = Date.parse('2027-01-01T09:05:00Z');
  const outcome = (overrides: Partial<Notification>) =>
    notification(1, { kind: 'report_resolved', actor: null, postId: null, excerpt: null, moderation: { contentKind: 'post', outcome: 'removed', contentGone: false }, ...overrides });

  it('tell a reporter what came of their report, naming nobody, and open nothing', () => {
    const resolved = outcome({});
    expect(notificationRow(resolved, now)).toEqual({
      actorName: '',
      actorId: undefined,
      action: 'Your report was reviewed: the post was removed',
      target: '',
      excerpt: null,
      time: '5 minutes ago',
      isUnread: true,
      accessibilityHint: undefined,
      actorPhoto: null,
    });
    expect(notificationRoute(resolved)).toBeNull();
  });

  it('tell a reporter when there was nothing left to remove', () => {
    const gone = outcome({ moderation: { contentKind: 'post', outcome: 'removed', contentGone: true } });
    expect(notificationRow(gone, now)).toMatchObject({ action: 'Your report was reviewed: the post is no longer there', target: '' });
    expect(notificationRoute(gone)).toBeNull();
  });

  it('open a dismissed report the reporter can still read', () => {
    const dismissed = outcome({ postId: 'p-1', excerpt: 'Launch on Friday?', moderation: { contentKind: 'post', outcome: 'dismissed', contentGone: false } });
    expect(notificationRow(dismissed, now)).toMatchObject({ action: 'Your report was reviewed: no action was needed', excerpt: 'Launch on Friday?', accessibilityHint: 'Opens the post' });
    expect(notificationRoute(dismissed)).toEqual({ pathname: '/posts/[id]', params: { id: 'p-1' } });
  });

  it('tell an author where a moderator removed their post, or that it was in a group or a chat', () => {
    const removed = (contentKind: 'post' | 'message', group: Notification['group']) =>
      notificationRow(outcome({ kind: 'content_removed', group, moderation: { contentKind, outcome: 'removed', contentGone: false } }), now);
    expect(removed('post', { id: 'g-1', name: 'Engines', privacy: 'secret' })).toMatchObject({ actorName: '', action: 'A moderator removed your post in', target: 'Engines' });
    expect(removed('post', null)).toMatchObject({ action: 'A moderator removed your post in a group', target: '' });
    expect(removed('message', null)).toMatchObject({ action: 'A moderator removed your message in a chat', target: '' });
  });
});

describe('notificationRoute', () => {
  it('opens the post', () => {
    expect(notificationRoute(notification(1))).toEqual({ pathname: '/posts/[id]', params: { id: 'p-1' } });
  });

  it('opens the group for a notification about the group itself', () => {
    expect(notificationRoute(notification(1, { kind: 'group_admin_appointed', postId: null }))).toEqual({
      pathname: '/groups/[id]',
      params: { id: 'g-1' },
    });
  });

  it('opens a comment in place on the post, or a reply in its thread', () => {
    expect(notificationRoute(notification(1, { kind: 'post_comment', commentId: 'c-7' }))).toEqual({
      pathname: '/posts/[id]',
      params: { id: 'p-1', commentId: 'c-7' },
    });
    expect(notificationRoute(notification(1, { kind: 'comment_reply', commentId: 'c-9', commentParentId: 'c-7' }))).toEqual({
      pathname: '/posts/[id]',
      params: { id: 'p-1', commentId: 'c-7', replyId: 'c-9' },
    });
  });
});
