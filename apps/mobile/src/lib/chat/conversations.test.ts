import type { Conversation } from '@beacon/core';
import { describe, expect, it, vi } from 'vitest';
import { ada, directConversation, groupConversation, me, message, messageId, photo, withLastMessage } from '../../test/chatFixtures';
import { initialListState } from '../pagedList';
import { conversationsReducer, createConversationsStore, isListLoaded, type ConversationsState } from './conversations';

function at(conversation: Conversation, minute: number, id = conversation.id): Conversation {
  return { ...conversation, id, lastActivityAt: `2027-01-01T09:${String(minute).padStart(2, '0')}:00Z` };
}

function loaded(items: Conversation[], nextCursor: string | null = null): ConversationsState {
  return { ...initialListState<Conversation>(), items, nextCursor, status: 'done', requestId: 1 };
}

const ids = (state: ConversationsState) => state.items.map((item) => item.id);

describe('conversationsReducer', () => {
  it('loads pages as other lists do', () => {
    let state = conversationsReducer(initialListState(), { type: 'start', request: 'search', requestId: 1 });
    expect(isListLoaded(state)).toBe(false);
    state = conversationsReducer(state, { type: 'page', requestId: 1, page: { items: [at(directConversation(), 5)], nextCursor: 'c2' } });
    expect(isListLoaded(state)).toBe(true);
    expect(ids(state)).toEqual(['k-1']);
  });

  describe('a message', () => {
    const list = () => loaded([at(groupConversation(), 9), at(directConversation(), 5)]);

    it('moves its conversation to the top with the new preview, as the server makes it', () => {
      const body = '**See** you\nat ten';
      const state = conversationsReducer(list(), { type: 'message', message: message(20, ada, { conversationId: 'k-1', body }), own: false, counts: false });
      expect(ids(state)).toEqual(['k-1', 'k-2']);
      expect(state.items[0]).toMatchObject({
        lastMessage: { id: messageId(20), author: ada, excerpt: 'See you · at ten' },
        lastActivityAt: message(20).createdAt,
        unreadCount: 0,
      });
    });

    it('counts someone else’s message as unread when the conversation isn’t on screen, up to 100', () => {
      const counted = conversationsReducer(list(), { type: 'message', message: message(20, ada, { conversationId: 'k-1' }), own: false, counts: true });
      expect(counted.items[0]!.unreadCount).toBe(1);
      const full = loaded([{ ...at(directConversation(), 5), unreadCount: 100 }]);
      expect(conversationsReducer(full, { type: 'message', message: message(21, ada, { conversationId: 'k-1' }), own: false, counts: true }).items[0]!.unreadCount).toBe(100);
    });

    it('marks the conversation read for the reader’s own message', () => {
      const unread = loaded([{ ...at(directConversation(), 5), unreadCount: 3 }]);
      const state = conversationsReducer(unread, { type: 'message', message: message(22, me, { conversationId: 'k-1' }), own: true, counts: false });
      expect(state.items[0]).toMatchObject({ unreadCount: 0, lastReadMessageId: messageId(22) });
    });

    it('changes nothing for a conversation not loaded, or a message older than its preview', () => {
      const state = list();
      expect(conversationsReducer(state, { type: 'message', message: message(20, ada, { conversationId: 'k-9' }), own: false, counts: true })).toBe(state);
      const previewed = loaded([withLastMessage(directConversation(), message(30))]);
      expect(conversationsReducer(previewed, { type: 'message', message: message(29, ada), own: false, counts: true })).toBe(previewed);
    });
  });

  it('marks a conversation read, never moving its marker back', () => {
    const state = loaded([{ ...directConversation(), unreadCount: 4, lastReadMessageId: messageId(5) }]);
    expect(conversationsReducer(state, { type: 'read', conversationId: 'k-1', upTo: messageId(9) }).items[0]).toMatchObject({
      unreadCount: 0,
      lastReadMessageId: messageId(9),
    });
    expect(conversationsReducer(state, { type: 'read', conversationId: 'k-1', upTo: messageId(2) }).items[0]).toMatchObject({
      unreadCount: 0,
      lastReadMessageId: messageId(5),
    });
  });

  describe('a conversation fetched', () => {
    it('goes where its last activity puts it, replacing the old copy', () => {
      const state = loaded([at(groupConversation(), 9), at(directConversation(), 5), at(groupConversation(), 1, 'k-3')]);
      const renamed = { ...at(groupConversation(), 9), name: 'Design' };
      expect(conversationsReducer(state, { type: 'fetched', conversation: renamed }).items[0]).toEqual(renamed);
      expect(ids(conversationsReducer(state, { type: 'fetched', conversation: at(groupConversation(), 3, 'k-4') }))).toEqual(['k-2', 'k-1', 'k-4', 'k-3']);
    });

    it('waits for its page when it sorts below everything loaded and there’s more', () => {
      const state = loaded([at(groupConversation(), 9)], 'c2');
      expect(conversationsReducer(state, { type: 'fetched', conversation: at(groupConversation(), 1, 'k-4') })).toBe(state);
      expect(ids(conversationsReducer(loaded([at(groupConversation(), 9)]), { type: 'fetched', conversation: at(groupConversation(), 1, 'k-4') }))).toEqual(['k-2', 'k-4']);
    });

    it('leaves an empty one-to-one out, as the server does', () => {
      const state = loaded([at(groupConversation(), 9)]);
      expect(conversationsReducer(state, { type: 'fetched', conversation: directConversation() })).toBe(state);
    });

    it('waits for the first page', () => {
      const state = initialListState<Conversation>();
      expect(conversationsReducer(state, { type: 'fetched', conversation: groupConversation() })).toBe(state);
    });
  });

  describe('an edited message', () => {
    const list = () => loaded([withLastMessage(groupConversation(), message(8, ada, { conversationId: 'k-2' }), 3), withLastMessage(directConversation(), message(5), 1)]);

    it('shows its new excerpt when it’s the last message, and moves nothing, the count included', () => {
      const before = list();
      const state = conversationsReducer(before, { type: 'edited', conversationId: 'k-1', messageId: messageId(5), excerpt: 'Lunch at two?' });
      expect(ids(state)).toEqual(['k-2', 'k-1']);
      expect(state.items[1]).toEqual({ ...before.items[1], lastMessage: { ...before.items[1]!.lastMessage, excerpt: 'Lunch at two?' } });
      expect(state.items[0]).toBe(before.items[0]);
    });

    it('changes nothing for an older message, a conversation not loaded, or a deleted last message', () => {
      const state = list();
      expect(conversationsReducer(state, { type: 'edited', conversationId: 'k-1', messageId: messageId(4), excerpt: 'x' })).toBe(state);
      expect(conversationsReducer(state, { type: 'edited', conversationId: 'k-9', messageId: messageId(5), excerpt: 'x' })).toBe(state);
      const removal = { deletedAt: '2027-01-01T11:00:00Z', removedByModerator: false };
      const removed = conversationsReducer(state, { type: 'removal', conversationId: 'k-1', messageId: messageId(5), removal });
      expect(conversationsReducer(removed, { type: 'edited', conversationId: 'k-1', messageId: messageId(5), excerpt: 'x' })).toBe(removed);
    });
  });

  describe('a removed message', () => {
    const list = () => loaded([withLastMessage(groupConversation(), message(8, ada, { conversationId: 'k-2' }), 3), withLastMessage(directConversation(), message(5), 1)]);
    const removal = { deletedAt: '2027-01-01T11:00:00Z', removedByModerator: true };

    it('shows its conversation’s preview as removed when it’s the last message, and moves nothing, the count included', () => {
      const before = list();
      const state = conversationsReducer(before, { type: 'removal', conversationId: 'k-1', messageId: messageId(5), removal });
      expect(ids(state)).toEqual(['k-2', 'k-1']);
      expect(state.items[1]).toEqual({ ...before.items[1], lastMessage: { ...before.items[1]!.lastMessage, excerpt: null, attachmentCount: 0, ...removal } });
      expect(state.items[1]!.unreadCount).toBe(1);
      expect(state.items[0]).toBe(before.items[0]);
    });

    it('takes a removed last message’s attachments from its preview', () => {
      const state = loaded([withLastMessage(directConversation(), message(5, ada, { body: '', attachments: [photo('m-1'), photo('m-2')] }))]);
      expect(state.items[0]!.lastMessage!.attachmentCount).toBe(2);
      const removed = conversationsReducer(state, { type: 'removal', conversationId: 'k-1', messageId: messageId(5), removal });
      expect(removed.items[0]!.lastMessage).toMatchObject({ excerpt: null, attachmentCount: 0, ...removal });
    });

    it('counts a new last message’s attachments', () => {
      const state = loaded([at(directConversation(), 5)]);
      const arrived = message(20, ada, { body: '', attachments: [photo('m-1')] });
      expect(conversationsReducer(state, { type: 'message', message: arrived, own: false, counts: false }).items[0]!.lastMessage).toMatchObject({
        excerpt: null,
        attachmentCount: 1,
      });
    });

    it('changes nothing for an older message, a conversation not loaded, or a preview already removed', () => {
      const state = list();
      expect(conversationsReducer(state, { type: 'removal', conversationId: 'k-1', messageId: messageId(4), removal })).toBe(state);
      expect(conversationsReducer(state, { type: 'removal', conversationId: 'k-9', messageId: messageId(5), removal })).toBe(state);
      const removed = conversationsReducer(state, { type: 'removal', conversationId: 'k-1', messageId: messageId(5), removal });
      expect(conversationsReducer(removed, { type: 'removal', conversationId: 'k-1', messageId: messageId(5), removal: { ...removal, deletedAt: '2027-01-01T12:00:00Z' } })).toBe(removed);
    });

    it('previews as removed when it was deleted by the time it came', () => {
      const state = loaded([at(directConversation(), 5)]);
      const tombstone = message(20, ada, { body: '', ...removal });
      expect(conversationsReducer(state, { type: 'message', message: tombstone, own: false, counts: false }).items[0]!.lastMessage).toEqual({
        id: messageId(20),
        author: ada,
        excerpt: null,
        attachmentCount: 0,
        createdAt: tombstone.createdAt,
        ...removal,
      });
    });
  });

  it('removes a conversation the reader left', () => {
    const state = loaded([groupConversation(), directConversation()]);
    expect(ids(conversationsReducer(state, { type: 'removed', conversationId: 'k-2' }))).toEqual(['k-1']);
  });

  describe('a checked first page', () => {
    it('puts new and moved conversations on top, keeping those further down that it reaches', () => {
      const state = loaded([at(groupConversation(), 9), at(directConversation(), 5), at(groupConversation(), 1, 'k-3')], 'c2');
      const page = { items: [at(directConversation(), 12), at(groupConversation(), 9)], nextCursor: 'p2' };
      const checked = conversationsReducer(state, { type: 'checked', page });
      expect(ids(checked)).toEqual(['k-1', 'k-2', 'k-3']);
      expect(checked.nextCursor).toBe('c2');
    });

    it('takes the page alone when it doesn’t reach what’s loaded, or is everything', () => {
      const state = loaded([at(groupConversation(), 1)], 'c2');
      const page = { items: [at(directConversation(), 12), at(groupConversation(), 11, 'k-3')], nextCursor: 'p2' };
      expect(conversationsReducer(state, { type: 'checked', page })).toMatchObject({ nextCursor: 'p2' });
      expect(ids(conversationsReducer(state, { type: 'checked', page }))).toEqual(['k-1', 'k-3']);
      expect(ids(conversationsReducer(state, { type: 'checked', page: { items: [at(directConversation(), 12)], nextCursor: null } }))).toEqual(['k-1']);
    });
  });
});

describe('the conversations store', () => {
  it('tells listeners about changes, finds loaded conversations, and forgets them on signing out', () => {
    const store = createConversationsStore();
    const listener = vi.fn();
    store.subscribe(listener);
    store.dispatch({ type: 'start', request: 'search', requestId: 1 });
    expect(store.dispatch({ type: 'page', requestId: 1, page: { items: [groupConversation()], nextCursor: null } })).toBe(true);
    expect(store.find('k-2')).toEqual(groupConversation());
    expect(store.dispatch({ type: 'removed', conversationId: 'k-9' })).toBe(false);
    store.clear();
    expect(store.find('k-2')).toBeUndefined();
    expect(isListLoaded(store.snapshot())).toBe(false);
    // An answer to a request made before signing out doesn't land.
    expect(store.dispatch({ type: 'page', requestId: 1, page: { items: [groupConversation()], nextCursor: null } })).toBe(false);
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it('calls its invalidation listeners', () => {
    const store = createConversationsStore();
    const listener = vi.fn();
    const stop = store.onInvalidate(listener);
    store.invalidate();
    stop();
    store.invalidate();
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
