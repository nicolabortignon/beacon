import type { Notification } from '@beacon/core';
import { describe, expect, it, vi } from 'vitest';
import { createApiClient, type ApiFetch } from './api';
import {
  NOTIFICATIONS_PAGE_SIZE,
  getUnreadCounts,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  parseNotification,
  parseUnreadCounts,
} from './notificationsApi';

const ana: Notification = {
  id: '01900000-0000-7000-8000-000000000002',
  kind: 'comment_reply',
  actor: { id: 'u-1', displayName: 'Ana Silva', jobTitle: 'Designer', department: null, photo: null },
  group: { id: 'g-1', name: 'Marketing', privacy: 'closed' },
  postId: 'p-1',
  commentId: 'c-9',
  commentParentId: 'c-7',
  excerpt: 'Launch on Friday?',
  moderation: null,
  createdAt: '2027-01-01T09:00:00Z',
  readAt: null,
};
const ben: Notification = {
  ...ana,
  id: '01900000-0000-7000-8000-000000000001',
  kind: 'post_mention',
  commentId: null,
  commentParentId: null,
  excerpt: null,
  readAt: '2027-01-01T10:00:00Z',
};

function clientAnswering(status: number, body?: unknown) {
  const fetch = vi.fn<ApiFetch>(async () => ({
    status,
    headers: { get: () => null },
    text: async () => (body === undefined ? '' : JSON.stringify(body)),
  }));
  return { fetch, api: createApiClient({ baseUrl: 'https://beacon.example.com', token: 'tok', fetch }) };
}

describe('listNotifications', () => {
  it('asks for the newest notifications, 20 at a time', async () => {
    const { fetch, api } = clientAnswering(200, { items: [ana, ben], nextCursor: 'c2' });
    expect(await listNotifications(api, {})).toEqual({ ok: true, data: { items: [ana, ben], nextCursor: 'c2', newestId: ana.id } });
    expect(NOTIFICATIONS_PAGE_SIZE).toBe(20);
    expect(fetch.mock.calls[0]![0]).toBe('https://beacon.example.com/api/v1/me/notifications?limit=20');
    expect(fetch.mock.calls[0]![1].method).toBe('GET');
  });

  it('passes the cursor for the next page', async () => {
    const { fetch, api } = clientAnswering(200, { items: [], nextCursor: null });
    await listNotifications(api, { cursor: 'c2' });
    expect(fetch.mock.calls[0]![0]).toBe('https://beacon.example.com/api/v1/me/notifications?cursor=c2&limit=20');
  });

  it('drops malformed notifications but keeps the rest', async () => {
    const { api } = clientAnswering(200, {
      items: [ana, { ...ana, id: 'y', actor: null }, { ...ana, id: 'z', readAt: 5 }, ben],
      nextCursor: null,
    });
    expect(await listNotifications(api, {})).toMatchObject({ ok: true, data: { items: [ana, ben], nextCursor: null } });
  });

  it('keeps a kind it doesn’t know, from a newer server, to show in general words', async () => {
    const reaction = { ...ana, id: '01900000-0000-7000-8000-000000000003', kind: 'post_reaction' };
    const { api } = clientAnswering(200, { items: [reaction, ana], nextCursor: null });
    expect(await listNotifications(api, {})).toEqual({
      ok: true,
      data: { items: [{ ...ana, id: reaction.id, kind: 'unknown', rawKind: 'post_reaction' }, ana], nextCursor: null, newestId: reaction.id },
    });
  });

  it('says which is the newest notification sent, even one too malformed to show, for "Mark all as read"', async () => {
    const newest = '01900000-0000-7000-8000-000000000009';
    const { api } = clientAnswering(200, { items: [{ ...ana, id: newest, actor: null }, ana, ben], nextCursor: null });
    expect(await listNotifications(api, {})).toEqual({ ok: true, data: { items: [ana, ben], nextCursor: null, newestId: newest } });
    const empty = clientAnswering(200, { items: [], nextCursor: null });
    expect(await listNotifications(empty.api, {})).toMatchObject({ ok: true, data: { newestId: null } });
  });

  it('refuses a page without items or with a malformed cursor', async () => {
    for (const body of [{ nextCursor: null }, { items: [], nextCursor: 3 }, null, []]) {
      const { api } = clientAnswering(200, body);
      expect(await listNotifications(api, {})).toMatchObject({ ok: false, error: { kind: 'invalid-response' } });
    }
  });
});

describe('getUnreadCounts', () => {
  it('reads the unread counts', async () => {
    const { fetch, api } = clientAnswering(200, { notifications: 100, chat: 0 });
    expect(await getUnreadCounts(api)).toEqual({ ok: true, data: { notifications: 100, chat: 0 } });
    expect(fetch.mock.calls[0]![0]).toBe('https://beacon.example.com/api/v1/me/unread-counts');
  });

  it('refuses counts that aren’t whole numbers', async () => {
    for (const body of [{ notifications: -1, chat: 0 }, { notifications: 1.5, chat: 0 }, { chat: 0 }, { notifications: '3', chat: 0 }, null]) {
      const { api } = clientAnswering(200, body);
      expect(await getUnreadCounts(api)).toMatchObject({ ok: false, error: { kind: 'invalid-response' } });
    }
  });
});

describe('markNotificationRead', () => {
  it('posts to the notification, with its ID encoded, and answers with the counts', async () => {
    const { fetch, api } = clientAnswering(200, { notifications: 2, chat: 0 });
    expect(await markNotificationRead(api, 'a/b')).toEqual({ ok: true, data: { notifications: 2, chat: 0 } });
    expect(fetch.mock.calls[0]![0]).toBe('https://beacon.example.com/api/v1/me/notifications/a%2Fb/read');
    expect(fetch.mock.calls[0]![1].method).toBe('POST');
  });

  it('reports one that is not found', async () => {
    const { api } = clientAnswering(404, { type: 'about:blank', title: 'Not found', status: 404, code: 'not_found' });
    expect(await markNotificationRead(api, ana.id)).toMatchObject({ ok: false, error: { kind: 'http', status: 404, code: 'not_found' } });
  });
});

describe('markAllNotificationsRead', () => {
  it('marks everything up to the newest shown, and answers with the counts', async () => {
    const { fetch, api } = clientAnswering(200, { notifications: 0, chat: 0 });
    expect(await markAllNotificationsRead(api, { upTo: ana.id })).toEqual({ ok: true, data: { notifications: 0, chat: 0 } });
    expect(fetch.mock.calls[0]![0]).toBe('https://beacon.example.com/api/v1/me/notifications/read');
    expect(fetch.mock.calls[0]![1]).toMatchObject({ method: 'POST', body: JSON.stringify({ upTo: ana.id }) });
  });
});

describe('parseNotification', () => {
  it('reads a missing excerpt, comment or read time as null', () => {
    const { excerpt: _excerpt, commentId: _commentId, commentParentId: _parent, readAt: _readAt, ...rest } = ben;
    expect(parseNotification(rest)).toEqual({ ...ben, readAt: null });
  });

  it('reads a kind it doesn’t know, or none, as unknown', () => {
    expect(parseNotification({ ...ana, kind: 'post_reaction' })).toEqual({ ...ana, kind: 'unknown', rawKind: 'post_reaction' });
    expect(parseNotification({ ...ana, kind: 7 })).toEqual({ ...ana, kind: 'unknown' });
  });

  it('reads one about a group itself, without a post', () => {
    const appointed = { ...ana, kind: 'group_admin_appointed', postId: null, excerpt: null };
    expect(parseNotification(appointed)).toEqual(appointed);
  });

  it('reads an owner or admin joining a secret group the reader is in, about the group itself (Peacock)', () => {
    const joined = { ...ana, kind: 'org_admin_joined', group: { id: 'g-9', name: 'Board', privacy: 'secret' }, postId: null, commentId: null, excerpt: null };
    expect(parseNotification(joined)).toEqual(joined);
    // Like every kind but moderation's, it names who joined and where.
    expect(parseNotification({ ...joined, actor: null })).toBeUndefined();
    expect(parseNotification({ ...joined, group: null })).toBeUndefined();
  });

  it('refuses one without an ID, a group or an actor, or with a post that isn’t an ID', () => {
    expect(parseNotification({ ...ana, id: 7 })).toBeUndefined();
    expect(parseNotification({ ...ana, postId: 7 })).toBeUndefined();
    expect(parseNotification({ ...ana, group: { id: 'g-1' } })).toBeUndefined();
    expect(parseNotification({ ...ana, actor: { id: 'u-1' } })).toBeUndefined();
    expect(parseNotification({ ...ana, createdAt: null })).toBeUndefined();
  });

  it('reads a moderation notification, which names nobody and may have no group', () => {
    const resolved = {
      ...ana,
      kind: 'report_resolved',
      actor: null,
      group: null,
      postId: null,
      commentId: null,
      commentParentId: null,
      excerpt: null,
      moderation: { contentKind: 'message', outcome: 'removed', contentGone: true },
    };
    expect(parseNotification(resolved)).toEqual(resolved);
    const removed = { ...resolved, kind: 'content_removed', group: ana.group, moderation: { contentKind: 'post', outcome: 'removed', contentGone: false } };
    expect(parseNotification(removed)).toEqual(removed);
    // Without `contentGone`, it wasn't gone.
    const unsaid = { ...resolved, moderation: { contentKind: 'message', outcome: 'removed' } };
    expect(parseNotification(unsaid)?.moderation).toEqual({ contentKind: 'message', outcome: 'removed', contentGone: false });
    // A kind the app doesn't know, from a newer server, may name nobody too.
    expect(parseNotification({ ...resolved, kind: 'post_pinned' })).toEqual({ ...resolved, kind: 'unknown', rawKind: 'post_pinned' });
  });

  it('refuses a kind that names someone without its actor or group, and a malformed moderation', () => {
    expect(parseNotification({ ...ana, actor: null })).toBeUndefined();
    expect(parseNotification({ ...ana, group: null })).toBeUndefined();
    expect(parseNotification({ ...ana, kind: 'report_resolved', actor: null, moderation: { contentKind: 'poll', outcome: 'removed' } })).toBeUndefined();
    // Missing, as from an older server: none.
    const { moderation: _moderation, ...older } = ana;
    expect(parseNotification(older)).toEqual(ana);
  });
});

describe('parseUnreadCounts', () => {
  it('reads a missing chat count as 0', () => {
    expect(parseUnreadCounts({ notifications: 3 })).toEqual({ notifications: 3, chat: 0 });
  });
});
