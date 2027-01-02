// @vitest-environment jsdom
// Adding people to a group chat (Bellatrix) against a stand-in server: what the screen offers once
// the conversation and its people are fetched afresh, the history choice and when it's asked, what's
// sent, the toast from the server's answer, refusals, and the conversation fetched again for the
// thread, the list and People.

import { CHAT_LIMITS, type Conversation, type ConversationMember } from '@beacon/core';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ada, bo, cy, groupConversation, me, member, message, withLastMessage } from '../../test/chatFixtures';
import { fakeServer } from '../../test/fakeServer';
import { createConversationsStore } from './conversations';
import { createChatSignals, type ChatSignal } from './signals';
import { useAddPeople } from './useAddPeople';

const admin = { ...groupConversation().viewer, canManageMembers: true };
/** Design team, which the reader runs: they, Ada and Bo, with a message in it. */
const designTeam = withLastMessage(groupConversation({ viewer: admin }), message(1));
const people: ConversationMember[] = [member(me, { role: 'admin' }), member(ada), member(bo)];
const notFound = { code: 'not_found', status: 404, title: 'Not found' };

function setup() {
  const server = fakeServer();
  const store = createConversationsStore();
  const signals = createChatSignals();
  const heard: ChatSignal[] = [];
  signals.subscribe((signal) => heard.push(signal));
  const hook = renderHook(() => useAddPeople(server.api, 'k-2', me.id, { store, signals }));
  const conversations = () => server.to('/conversations/k-2');
  const members = () => server.to('/conversations/k-2/members').filter((request) => request.method === 'GET');
  const adds = () => server.to('/conversations/k-2/members').filter((request) => request.method === 'POST');
  /** Answers the latest fetch of the conversation and its people. */
  const answer = async (conversation: Conversation = designTeam, everyone: ConversationMember[] = people) => {
    await conversations().at(-1)!.answer(200, conversation);
    await members().at(-1)!.answer(200, { items: everyone });
  };
  /** Adds, keeping what `add` resolves to. */
  const add = () => {
    let done: Promise<string | null> = Promise.resolve(null);
    act(() => {
      done = hook.result.current.add();
    });
    return done;
  };
  return { ...server, store, signals, heard, hook, conversations, members, adds, answer, add };
}

afterEach(() => {
  cleanup();
});

describe('useAddPeople', () => {
  it('fetches the conversation and its people afresh, and offers only people who aren’t in it', async () => {
    const { hook, answer } = setup();
    expect(hook.result.current.status).toBe('loading');
    await answer();
    const { current } = hook.result;
    expect(current.status).toBe('loaded');
    expect(current.title).toBe('Design team');
    expect([me, ada, bo].map((person) => current.isInIt(person.id))).toEqual([true, true, true]);
    expect(current.isInIt(cy.id)).toBe(false);
  });

  it('asks about the chat’s history, only new messages chosen to start with', async () => {
    const { hook, answer } = setup();
    await answer();
    expect(hook.result.current.canShare).toBe(true);
    expect(hook.result.current.history).toBe('new');
  });

  it('doesn’t ask about a history there isn’t, and shares nothing', async () => {
    const { hook, adds, answer, add } = setup();
    await answer(groupConversation({ viewer: admin }));
    expect(hook.result.current.canShare).toBe(false);
    act(() => hook.result.current.toggle(cy));
    const done = add();
    expect(adds()[0]!.body).toEqual({ userIds: [cy.id] });
    await adds()[0]!.answer(200, { items: [...people, member(cy, { history: 'since_joining', addedBy: me })] });
    expect(await done).toBe('Added 1 person to Design team.');
  });

  it('asks once a chat that started empty has a message: the fresh copy says so, not the list’s', async () => {
    const { hook, store, answer } = setup();
    // The list's copy still says it's empty; the screen asks the server.
    store.dispatch({ type: 'start', request: 'search', requestId: 1 });
    store.dispatch({ type: 'page', requestId: 1, page: { items: [groupConversation({ viewer: admin })], nextCursor: null } });
    expect(store.find('k-2')?.lastMessage).toBeNull();
    expect(hook.result.current.canShare).toBe(false);
    await answer(withLastMessage(groupConversation({ viewer: admin }), message(3)));
    expect(hook.result.current.canShare).toBe(true);
  });

  it('asks as soon as a message arrives while it’s open', async () => {
    const { hook, signals, answer } = setup();
    await answer(groupConversation({ viewer: admin }));
    act(() => signals.emit({ type: 'message', message: message(2, ada, { conversationId: 'k-8' }) }));
    expect(hook.result.current.canShare).toBe(false);
    act(() => signals.emit({ type: 'message', message: message(2, ada, { conversationId: 'k-2' }) }));
    expect(hook.result.current.canShare).toBe(true);
  });

  it('adds people with only new messages, and says so from the server’s answer', async () => {
    const { hook, adds, answer, add } = setup();
    await answer();
    act(() => hook.result.current.toggle(cy));
    const done = add();
    expect(hook.result.current.saving).toBe(true);
    expect(adds()[0]!.body).toEqual({ userIds: [cy.id], shareHistory: false });
    await adds()[0]!.answer(200, { items: [...people, member(cy, { history: 'since_joining', addedBy: me })] });
    expect(await done).toBe('Added 1 person to Design team.');
    expect(hook.result.current.saving).toBe(false);
  });

  it('shares the chat’s history when chosen, and words the toast from what was sent', async () => {
    const { hook, adds, answer, add } = setup();
    await answer();
    act(() => hook.result.current.toggle(cy));
    act(() => hook.result.current.setHistory('shared'));
    const done = add();
    // Changed while it's on its way, or not: the toast says what was sent.
    act(() => hook.result.current.setHistory('new'));
    expect(adds()[0]!.body).toEqual({ userIds: [cy.id], shareHistory: true });
    await adds()[0]!.answer(200, { items: [...people, member(cy, { history: 'shared', addedBy: me })] });
    expect(await done).toBe('Added 1 person to Design team. They can read the chat’s history.');
  });

  it('counts only the people added, and says how many were in it already, as the web does', async () => {
    const { hook, adds, answer, add } = setup();
    await answer();
    act(() => hook.result.current.toggle(cy));
    act(() => hook.result.current.toggle({ ...ada, displayName: 'Ada Lovelace' }));
    const done = add();
    await adds()[0]!.answer(200, { items: [...people, member(cy, { history: 'since_joining', addedBy: me })] });
    expect(await done).toBe('Added 1 person to Design team. 1 was already in it.');
  });

  it('says so when another admin added everyone chosen meanwhile', async () => {
    const { hook, adds, answer, add } = setup();
    await answer();
    act(() => hook.result.current.toggle(cy));
    const done = add();
    // Ada added Cy a moment before: the server skips them, and they keep Ada's choice.
    await adds()[0]!.answer(200, { items: [...people, member(cy, { history: 'shared', addedBy: ada })] });
    expect(await done).toBe('Everyone you chose was already in Design team.');
  });

  it('holds the choices still while the request is on its way', async () => {
    const { hook, adds, answer, add } = setup();
    await answer();
    act(() => hook.result.current.toggle(cy));
    void add();
    act(() => hook.result.current.toggle(cy));
    act(() => hook.result.current.setHistory('shared'));
    expect([...hook.result.current.chosen.keys()]).toEqual([cy.id]);
    expect(hook.result.current.history).toBe('new');
    // And a second press doesn't send again.
    void add();
    expect(adds()).toHaveLength(1);
  });

  it('fetches the conversation again once added, for the thread, the list and People', async () => {
    const { hook, store, heard, conversations, adds, answer, add } = setup();
    store.dispatch({ type: 'start', request: 'search', requestId: 1 });
    store.dispatch({ type: 'page', requestId: 1, page: { items: [designTeam], nextCursor: null } });
    await answer();
    act(() => hook.result.current.toggle(cy));
    const done = add();
    await adds()[0]!.answer(200, { items: [...people, member(cy, { history: 'since_joining', addedBy: me })] });
    await done;
    expect(conversations()).toHaveLength(2);
    const after = { ...designTeam, memberCount: 4 };
    await conversations()[1]!.answer(200, after);
    expect(heard).toContainEqual({ type: 'conversation', conversation: after });
    expect(store.find('k-2')).toEqual(after);
  });

  it('says why people couldn’t be added, and keeps them chosen', async () => {
    const { hook, adds, answer, add } = setup();
    await answer();
    act(() => hook.result.current.toggle(cy));
    const done = add();
    const reason = 'Some of these people don’t exist or their accounts are deactivated.';
    await adds()[0]!.answer(422, { code: 'validation_failed', status: 422, title: 'Invalid', errors: [{ field: 'userIds', message: reason }] });
    expect(await done).toBeNull();
    expect(hook.result.current.alert).toEqual({ title: 'No one was added', detail: reason });
    expect([...hook.result.current.chosen.keys()]).toEqual([cy.id]);

    // The same refusal again is read out again.
    const key = hook.result.current.alertKey;
    const again = add();
    expect(hook.result.current.alert).toBeNull();
    await adds()[1]!.answer(403, { code: 'forbidden', status: 403, title: 'Forbidden' });
    await again;
    expect(hook.result.current.alert?.detail).toBe('Only this group chat’s admins can add people to it.');
    expect(hook.result.current.alertKey).not.toBe(key);
  });

  it('looks again after a refusal about the chat, so what’s true now takes over from the picker', async () => {
    // No longer one of its admins: the screen says so instead of a picker that refuses every press.
    const demoted = setup();
    await demoted.answer();
    act(() => demoted.hook.result.current.toggle(cy));
    const first = demoted.add();
    await demoted.adds()[0]!.answer(403, { code: 'forbidden', status: 403, title: 'Forbidden' });
    await first;
    expect(demoted.conversations()).toHaveLength(2);
    expect(demoted.members()).toHaveLength(2);
    await demoted.answer(withLastMessage(groupConversation(), message(1)));
    expect(demoted.hook.result.current.canAdd).toBe(false);
    cleanup();

    // Removed from it meanwhile: the conversation isn't available.
    const removed = setup();
    await removed.answer();
    act(() => removed.hook.result.current.toggle(cy));
    const second = removed.add();
    await removed.adds()[0]!.answer(404, notFound);
    await second;
    await removed.conversations().at(-1)!.answer(404, notFound);
    await removed.members().at(-1)!.answer(404, notFound);
    expect(removed.hook.result.current.status).toBe('error');
    expect(removed.hook.result.current.error).toMatchObject({ code: 'not_found' });
    cleanup();

    // Filled up meanwhile: the screen says it's full.
    const filled = setup();
    await filled.answer();
    act(() => filled.hook.result.current.toggle(cy));
    const third = filled.add();
    const reason = `A group chat can have up to ${CHAT_LIMITS.maxMembers} people.`;
    await filled.adds()[0]!.answer(422, { code: 'validation_failed', status: 422, title: 'Invalid', errors: [{ field: 'userIds', message: reason }] });
    await third;
    await filled.answer({ ...designTeam, memberCount: CHAT_LIMITS.maxMembers });
    expect(filled.hook.result.current.isFull).toBe(true);
  });

  it('doesn’t look again after a refusal that says nothing about the chat', async () => {
    const { hook, conversations, adds, answer, add } = setup();
    await answer();
    act(() => hook.result.current.toggle(cy));
    const done = add();
    await adds()[0]!.answer(503, { code: null, status: 503, title: 'Unavailable' });
    await done;
    expect(conversations()).toHaveLength(1);
    expect(hook.result.current.alert).not.toBeNull();
  });

  it('makes room only for as many people as the group has left, and knows when it’s full', async () => {
    const nearlyFull = setup();
    await nearlyFull.answer({ ...designTeam, memberCount: CHAT_LIMITS.maxMembers - 1 });
    expect(nearlyFull.hook.result.current.room).toBe(1);
    act(() => nearlyFull.hook.result.current.toggle(cy));
    act(() => nearlyFull.hook.result.current.toggle({ ...cy, id: 'u-dee', displayName: 'Dee' }));
    expect([...nearlyFull.hook.result.current.chosen.keys()]).toEqual([cy.id]);
    cleanup();

    const full = setup();
    await full.answer({ ...designTeam, memberCount: CHAT_LIMITS.maxMembers });
    expect(full.hook.result.current.isFull).toBe(true);
  });

  it('lets go of someone chosen once they’re in it, added meanwhile by someone else', async () => {
    const { hook, signals, answer } = setup();
    await answer();
    act(() => hook.result.current.toggle(cy));
    act(() => hook.result.current.toggle({ ...cy, id: 'u-dee', displayName: 'Dee' }));
    act(() => signals.emit({ type: 'updated', conversationId: 'k-2' }));
    await answer({ ...designTeam, memberCount: 4 }, [...people, member(cy, { history: 'since_joining', addedBy: ada })]);
    expect([...hook.result.current.chosen.keys()]).toEqual(['u-dee']);
  });

  it('follows the conversation while it’s open: people added elsewhere aren’t offered', async () => {
    const { hook, signals, answer } = setup();
    await answer();
    act(() => signals.emit({ type: 'updated', conversationId: 'k-2' }));
    await answer({ ...designTeam, memberCount: 4 }, [...people, member(cy, { history: 'since_joining', addedBy: ada })]);
    expect(hook.result.current.isInIt(cy.id)).toBe(true);
    expect(hook.result.current.room).toBe(CHAT_LIMITS.maxMembers - 4);
  });

  it('knows at once when the reader stops being one of its admins while it’s open', async () => {
    const { hook, signals, answer } = setup();
    await answer();
    expect(hook.result.current.canAdd).toBe(true);
    act(() => signals.emit({ type: 'conversation', conversation: { ...designTeam, viewer: { ...admin, canManageMembers: false } } }));
    expect(hook.result.current.canAdd).toBe(false);
  });

  it('knows when the reader is no longer one of its admins', async () => {
    const { hook, answer } = setup();
    await answer(withLastMessage(groupConversation(), message(1)));
    expect(hook.result.current.canAdd).toBe(false);
    cleanup();

    const admins = setup();
    await admins.answer();
    expect(admins.hook.result.current.canAdd).toBe(true);
  });

  it('says why it couldn’t load, and loads again', async () => {
    const { hook, conversations, members, answer } = setup();
    await conversations()[0]!.answer(404, { code: 'not_found', status: 404, title: 'Not found' });
    await members()[0]!.answer(404, { code: 'not_found', status: 404, title: 'Not found' });
    expect(hook.result.current.status).toBe('error');
    expect(hook.result.current.error).toMatchObject({ code: 'not_found' });
    act(() => hook.result.current.reload());
    await answer();
    expect(hook.result.current.status).toBe('loaded');
  });
});
