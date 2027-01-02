import { describe, expect, it, vi } from 'vitest';
import { ada, bo, directConversation, file, groupConversation, member, message, photo, withLastMessage } from '../../test/chatFixtures';
import { createApiClient, type ApiFetch } from '../api';
import {
  CONVERSATIONS_PAGE_SIZE,
  MESSAGES_PAGE_SIZE,
  addConversationMembers,
  createConversation,
  deleteMessage,
  editMessage,
  getConversation,
  listMessageReactors,
  removeMessageReaction,
  setMessageReaction,
  leaveConversation,
  listConversationMembers,
  listConversations,
  listMessages,
  markConversationRead,
  parseConversation,
  sendMessage,
  startDirectConversation,
} from './chatApi';

const ORIGIN = 'https://beacon.example.com';

function clientAnswering(status: number, body?: unknown) {
  const fetch = vi.fn<ApiFetch>(async () => ({
    status,
    headers: { get: () => null },
    text: async () => (body === undefined ? '' : JSON.stringify(body)),
  }));
  return { fetch, api: createApiClient({ baseUrl: ORIGIN, token: 'tok', fetch }) };
}

function sent(fetch: ReturnType<typeof clientAnswering>['fetch']) {
  const [url, init] = fetch.mock.calls[0]!;
  return { url, method: init.method, headers: init.headers, body: init.body === undefined ? undefined : JSON.parse(init.body) };
}

describe('listConversations', () => {
  it('asks for the latest conversations, 20 at a time, and the next page by cursor', async () => {
    const conversation = withLastMessage(directConversation(), message(1), 1);
    const { fetch, api } = clientAnswering(200, { items: [conversation], nextCursor: 'c2' });
    expect(await listConversations(api, {})).toEqual({ ok: true, data: { items: [conversation], nextCursor: 'c2' } });
    expect(CONVERSATIONS_PAGE_SIZE).toBe(20);
    expect(sent(fetch).url).toBe(`${ORIGIN}/api/v1/conversations?limit=20`);

    const next = clientAnswering(200, { items: [], nextCursor: null });
    await listConversations(next.api, { cursor: 'c2' });
    expect(sent(next.fetch).url).toBe(`${ORIGIN}/api/v1/conversations?cursor=c2&limit=20`);
  });

  it('drops a malformed conversation rather than hiding the rest', async () => {
    const { api } = clientAnswering(200, { items: [{ id: 'broken' }, groupConversation()], nextCursor: null });
    expect(await listConversations(api, {})).toEqual({ ok: true, data: { items: [groupConversation()], nextCursor: null } });
  });

  it('refuses a page that isn’t one', async () => {
    const { api } = clientAnswering(200, { items: 'nope' });
    expect(await listConversations(api, {})).toEqual({ ok: false, error: { kind: 'invalid-response', status: 200 } });
  });
});

describe('conversations', () => {
  it('gets one by its id', async () => {
    const { fetch, api } = clientAnswering(200, groupConversation());
    expect(await getConversation(api, 'k-2')).toEqual({ ok: true, data: groupConversation() });
    expect(sent(fetch)).toMatchObject({ url: `${ORIGIN}/api/v1/conversations/k-2`, method: 'GET' });
  });

  it('starts or opens a one-to-one, whichever the server answers', async () => {
    for (const status of [200, 201]) {
      const { fetch, api } = clientAnswering(status, directConversation());
      expect(await startDirectConversation(api, 'u-ada')).toEqual({ ok: true, data: directConversation() });
      expect(sent(fetch)).toMatchObject({ url: `${ORIGIN}/api/v1/conversations/direct`, method: 'POST', body: { userId: 'u-ada' } });
    }
  });

  it('creates a group, leaving a blank name out', async () => {
    const named = clientAnswering(201, groupConversation());
    await createConversation(named.api, ['u-ada', 'u-bo'], '  Design team ');
    expect(sent(named.fetch)).toMatchObject({ url: `${ORIGIN}/api/v1/conversations`, method: 'POST', body: { memberIds: ['u-ada', 'u-bo'], name: 'Design team' } });

    const unnamed = clientAnswering(201, groupConversation({ name: null }));
    await createConversation(unnamed.api, ['u-ada', 'u-bo'], '   ');
    expect(sent(unnamed.fetch).body).toEqual({ memberIds: ['u-ada', 'u-bo'], name: null });
  });

  it('lists the people in one, and leaves one', async () => {
    const list = clientAnswering(200, { items: [member(ada, { role: 'admin' }), { user: null }] });
    expect(await listConversationMembers(list.api, 'k-2')).toEqual({ ok: true, data: { items: [member(ada, { role: 'admin' })] } });
    expect(sent(list.fetch).url).toBe(`${ORIGIN}/api/v1/conversations/k-2/members`);

    const leave = clientAnswering(204);
    expect(await leaveConversation(leave.api, 'k-2', 'u-me')).toEqual({ ok: true, data: undefined });
    expect(sent(leave.fetch)).toMatchObject({ url: `${ORIGIN}/api/v1/conversations/k-2/members/u-me`, method: 'DELETE' });
  });
});

describe('addConversationMembers', () => {
  it('adds people, sending the history choice as given, and answers with everyone in it', async () => {
    const everyone = { items: [member(ada, { role: 'admin' }), member(bo, { history: 'shared', addedBy: ada })] };
    const shared = clientAnswering(200, everyone);
    expect(await addConversationMembers(shared.api, 'k-2', ['u-bo'], true)).toEqual({ ok: true, data: everyone });
    expect(sent(shared.fetch)).toMatchObject({ url: `${ORIGIN}/api/v1/conversations/k-2/members`, method: 'POST', body: { userIds: ['u-bo'], shareHistory: true } });

    const newOnly = clientAnswering(200, everyone);
    await addConversationMembers(newOnly.api, 'k-2', ['u-bo'], false);
    expect(sent(newOnly.fetch).body).toEqual({ userIds: ['u-bo'], shareHistory: false });
  });

  it('leaves the choice out when there’s none to make, which shares nothing', async () => {
    const { fetch, api } = clientAnswering(200, { items: [member(ada)] });
    await addConversationMembers(api, 'k-2', ['u-ada']);
    expect(sent(fetch).body).toEqual({ userIds: ['u-ada'] });
  });

  it('passes the server’s refusal on', async () => {
    const { api } = clientAnswering(403, { code: 'forbidden', title: 'Forbidden', status: 403 });
    expect(await addConversationMembers(api, 'k-2', ['u-bo'], false)).toMatchObject({ ok: false, error: { kind: 'http', status: 403, code: 'forbidden' } });
  });
});

describe('messages', () => {
  it('asks for the newest page, then older ones', async () => {
    const page = { items: [message(1), message(2)], olderCursor: 'm1' };
    const newest = clientAnswering(200, page);
    expect(await listMessages(newest.api, 'k-1', {})).toEqual({ ok: true, data: page });
    expect(MESSAGES_PAGE_SIZE).toBe(20);
    expect(sent(newest.fetch).url).toBe(`${ORIGIN}/api/v1/conversations/k-1/messages?limit=20`);

    const older = clientAnswering(200, { items: [], olderCursor: null });
    await listMessages(older.api, 'k-1', { before: 'm1' });
    expect(sent(older.fetch).url).toBe(`${ORIGIN}/api/v1/conversations/k-1/messages?before=m1&limit=20`);
  });

  it('drops a malformed message', async () => {
    const { api } = clientAnswering(200, { items: [message(1), { id: 'm', body: 3 }], olderCursor: null });
    expect(await listMessages(api, 'k-1', {})).toEqual({ ok: true, data: { items: [message(1)], olderCursor: null } });
  });

  it('reads a tombstone: when it was deleted, and whether a moderator removed it', async () => {
    const removed = message(2, ada, { body: '', deletedAt: '2027-01-01T11:00:00Z', removedByModerator: true });
    const { api } = clientAnswering(200, { items: [message(1), removed], olderCursor: null });
    expect(await listMessages(api, 'k-1', {})).toEqual({ ok: true, data: { items: [message(1), removed], olderCursor: null } });
  });

  it('takes a message without the deletion fields as one that’s there, and drops one with them wrong', async () => {
    const { deletedAt: _deletedAt, removedByModerator: _removed, ...older } = message(1);
    const { api } = clientAnswering(200, { items: [older, { ...message(2), deletedAt: 5 }, { ...message(3), removedByModerator: 'yes' }], olderCursor: null });
    expect(await listMessages(api, 'k-1', {})).toEqual({ ok: true, data: { items: [message(1)], olderCursor: null } });
  });

  it('reads replies, reactions and edits, and takes a message without them as none of those', async () => {
    const reply = message(2, ada, {
      replyTo: { state: 'visible', id: 'm-1', author: ada, excerpt: 'Lunch?', attachmentCount: 1 },
      reactions: {
        counts: { like: 2, love: 0, celebrate: 0, thanks: 0, insightful: 0, funny: 0, sad: 1 },
        total: 3,
        viewerReaction: 'like',
      },
      editedAt: '2027-01-01T10:05:00Z',
    });
    const gone = message(3, ada, { replyTo: { state: 'deleted', id: 'm-1', author: ada, excerpt: null, attachmentCount: 0 } });
    const earlier = message(4, ada, { replyTo: { state: 'unavailable', id: null, author: null, excerpt: null, attachmentCount: 0 } });
    const { replyTo: _replyTo, reactions: _reactions, editedAt: _editedAt, ...older } = message(5);
    const { api } = clientAnswering(200, { items: [reply, gone, earlier, older], olderCursor: null });
    expect(await listMessages(api, 'k-1', {})).toEqual({ ok: true, data: { items: [reply, gone, earlier, message(5)], olderCursor: null } });
  });

  it('reads a quote it can’t make sense of as an earlier message, telling nothing', async () => {
    const unavailable = { state: 'unavailable', id: null, author: null, excerpt: null, attachmentCount: 0 };
    const odd = [
      { state: 'forwarded', id: 'm-1', author: ada, excerpt: 'x', attachmentCount: 0 },
      { state: 'visible', id: 'm-1', author: null, excerpt: 'x', attachmentCount: 0 },
      { state: 'unavailable', id: 'm-1', author: ada, excerpt: 'x', attachmentCount: 2 },
      'quote',
    ];
    const { api } = clientAnswering(200, { items: odd.map((replyTo, n) => ({ ...message(n + 1), replyTo })), olderCursor: null });
    const answer = await listMessages(api, 'k-1', {});
    expect(answer.ok && answer.data.items.map((item) => item.replyTo)).toEqual(odd.map(() => unavailable));
  });

  it('reads messages’ attachments in order, and takes a message without them as having none', async () => {
    const withBoth = message(1, ada, { body: '', attachments: [photo('m-1', 'A cat'), file('m-2')] });
    const { attachments: _attachments, ...older } = message(2);
    const { api } = clientAnswering(200, { items: [withBoth, older], olderCursor: null });
    expect(await listMessages(api, 'k-1', {})).toEqual({ ok: true, data: { items: [withBoth, message(2)], olderCursor: null } });
  });

  it('drops a malformed attachment but keeps its message and the others, text included', async () => {
    const broken = { ...message(3), attachments: [photo('m-3'), { id: 'm-4' }, { ...photo('m-5'), altText: null }, file('m-6')] };
    const notAList = { ...message(4), attachments: 'm-7' };
    const { api } = clientAnswering(200, { items: [broken, notAList], olderCursor: null });
    expect(await listMessages(api, 'k-1', {})).toEqual({
      ok: true,
      data: { items: [message(3, ada, { attachments: [photo('m-3'), file('m-6')] }), message(4)], olderCursor: null },
    });
  });

  it('sends with an Idempotency-Key', async () => {
    const { fetch, api } = clientAnswering(201, message(3));
    expect(await sendMessage(api, 'k-1', 'Hello', 'key-1')).toEqual({ ok: true, data: message(3) });
    const request = sent(fetch);
    expect(request).toMatchObject({ url: `${ORIGIN}/api/v1/conversations/k-1/messages`, method: 'POST', body: { body: 'Hello' } });
    expect(request.headers['Idempotency-Key']).toBe('key-1');
  });

  it('sends attachments in order, with the images’ descriptions, and an empty body with them', async () => {
    const sentBack = message(4, ada, { body: '', attachments: [photo('m-1', 'A cat'), file('m-2')] });
    const { fetch, api } = clientAnswering(201, sentBack);
    expect(await sendMessage(api, 'k-1', '', 'key-2', [{ id: 'm-1', altText: 'A cat' }, { id: 'm-2' }])).toEqual({ ok: true, data: sentBack });
    expect(sent(fetch).body).toEqual({ body: '', attachments: [{ id: 'm-1', altText: 'A cat' }, { id: 'm-2' }] });
  });

  it('leaves attachments out of a message without any', async () => {
    const { fetch, api } = clientAnswering(201, message(3));
    await sendMessage(api, 'k-1', 'Hello', 'key-1', []);
    expect(sent(fetch).body).toEqual({ body: 'Hello' });
  });

  it('sends the message a reply answers, and leaves it out of one that answers nothing', async () => {
    const { fetch, api } = clientAnswering(201, message(3));
    await sendMessage(api, 'k-1', 'Yes', 'key-1', [], 'm-1');
    expect(sent(fetch).body).toEqual({ body: 'Yes', replyToId: 'm-1' });
    const plain = clientAnswering(201, message(3));
    await sendMessage(plain.api, 'k-1', 'Yes', 'key-1', [], null);
    expect(sent(plain.fetch).body).toEqual({ body: 'Yes' });
    const both = clientAnswering(201, message(3));
    await sendMessage(both.api, 'k-1', '', 'key-1', [{ id: 'm-2' }], 'm-1');
    expect(sent(both.fetch).body).toEqual({ body: '', attachments: [{ id: 'm-2' }], replyToId: 'm-1' });
  });

  it('marks read up to a message, answering with the counts', async () => {
    const { fetch, api } = clientAnswering(200, { notifications: 2, chat: 1 });
    expect(await markConversationRead(api, 'k-1', 'm9')).toEqual({ ok: true, data: { notifications: 2, chat: 1 } });
    expect(sent(fetch)).toMatchObject({ url: `${ORIGIN}/api/v1/conversations/k-1/read`, method: 'POST', body: { upTo: 'm9' } });
  });
});

describe('parseConversation', () => {
  it('reads a whole conversation, its preview included', () => {
    const conversation = withLastMessage(groupConversation(), message(4), 2);
    expect(parseConversation(JSON.parse(JSON.stringify(conversation)))).toEqual(conversation);
  });

  it('reads a removed last message’s preview; without the deletion fields it’s of a message that’s there, with them wrong it’s refused', () => {
    const removed = message(4, ada, { body: '', deletedAt: '2027-01-01T11:00:00Z', removedByModerator: true });
    const conversation = withLastMessage(groupConversation(), removed);
    expect(parseConversation(JSON.parse(JSON.stringify(conversation)))?.lastMessage).toMatchObject({ deletedAt: '2027-01-01T11:00:00Z', removedByModerator: true });
    const shown = withLastMessage(groupConversation(), message(5));
    const { deletedAt: _deletedAt, removedByModerator: _removed, ...older } = shown.lastMessage!;
    expect(parseConversation({ ...shown, lastMessage: older })).toEqual(shown);
    expect(parseConversation({ ...shown, lastMessage: { ...older, removedByModerator: 'yes' } })).toBeUndefined();
  });

  it('reads who added each person and what they can read, leniently', () => {
    const added = groupConversation({
      members: [member(ada), member(bo, { history: 'shared', addedBy: ada })],
      viewer: { ...groupConversation().viewer, history: 'since_joining' },
    });
    expect(parseConversation(JSON.parse(JSON.stringify(added)))).toEqual(added);
    // A history this version doesn't know, or none (an older server), reads as from the start; who
    // added them, missing or malformed, as nobody known. Neither drops the person.
    const [first, second] = added.members;
    const { history: _history, addedBy: _addedBy, ...older } = first!;
    const parsed = parseConversation({
      ...added,
      members: [older, { ...second, history: 'everything', addedBy: { id: 7 } }],
      viewer: { ...added.viewer, history: 'later' },
    });
    expect(parsed?.members).toEqual([member(ada), member(bo)]);
    expect(parsed?.viewer.history).toBe('from_start');
  });

  it('refuses an unknown kind, a missing viewer or a bad count', () => {
    expect(parseConversation({ ...groupConversation(), kind: 'channel' })).toBeUndefined();
    expect(parseConversation({ ...groupConversation(), viewer: null })).toBeUndefined();
    expect(parseConversation({ ...groupConversation(), unreadCount: -1 })).toBeUndefined();
  });
});

describe('message actions', () => {
  it('edits a message’s body, answering with the message as it is now', async () => {
    const edited = message(3, ada, { body: 'Lunch at two?', editedAt: '2027-01-01T10:10:00Z' });
    const { fetch, api } = clientAnswering(200, edited);
    expect(await editMessage(api, 'k-1', 'm-3', 'Lunch at two?')).toEqual({ ok: true, data: edited });
    expect(sent(fetch)).toMatchObject({ url: `${ORIGIN}/api/v1/conversations/k-1/messages/m-3`, method: 'PATCH', body: { body: 'Lunch at two?' } });
  });

  it('deletes a message', async () => {
    const { fetch, api } = clientAnswering(204);
    expect(await deleteMessage(api, 'k-1', 'm-3')).toEqual({ ok: true, data: undefined });
    expect(sent(fetch)).toMatchObject({ url: `${ORIGIN}/api/v1/conversations/k-1/messages/m-3`, method: 'DELETE' });
  });

  it('sets and takes back a reaction, answering with the reactions now', async () => {
    const summary = { counts: { like: 1, love: 0, celebrate: 0, thanks: 0, insightful: 0, funny: 0, sad: 0 }, total: 1, viewerReaction: 'like' };
    const set = clientAnswering(200, summary);
    expect(await setMessageReaction(set.api, 'k-1', 'm-3', 'like')).toEqual({ ok: true, data: summary });
    expect(sent(set.fetch)).toMatchObject({ url: `${ORIGIN}/api/v1/conversations/k-1/messages/m-3/reaction`, method: 'PUT', body: { type: 'like' } });
    const none = { ...summary, counts: { ...summary.counts, like: 0 }, total: 0, viewerReaction: null };
    const removed = clientAnswering(200, none);
    expect(await removeMessageReaction(removed.api, 'k-1', 'm-3')).toEqual({ ok: true, data: none });
    expect(sent(removed.fetch)).toMatchObject({ url: `${ORIGIN}/api/v1/conversations/k-1/messages/m-3/reaction`, method: 'DELETE' });
  });

  it('refuses a malformed reactions answer', async () => {
    const { api } = clientAnswering(200, { counts: {}, total: 'many' });
    expect(await setMessageReaction(api, 'k-1', 'm-3', 'like')).toMatchObject({ ok: false, error: { kind: 'invalid-response' } });
  });

  it('lists who reacted, newest first, filtered by type and paged by cursor', async () => {
    const page = { items: [{ user: ada, type: 'love', reactedAt: '2027-01-01T10:00:00Z' }, { user: 'broken', type: 'like' }], nextCursor: 'r2' };
    const { fetch, api } = clientAnswering(200, page);
    expect(await listMessageReactors(api, 'k-1', 'm-3', { type: 'love', cursor: 'r1' })).toEqual({
      ok: true,
      data: { items: [{ user: ada, type: 'love', reactedAt: '2027-01-01T10:00:00Z' }], nextCursor: 'r2' },
    });
    expect(sent(fetch).url).toBe(`${ORIGIN}/api/v1/conversations/k-1/messages/m-3/reactions?type=love&cursor=r1&limit=30`);
  });
});
