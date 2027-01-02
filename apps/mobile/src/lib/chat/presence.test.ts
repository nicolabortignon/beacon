// Presence in chat (Betelgeuse) against a real @beacon/realtime client over fake sockets: who is
// active of the people the screens show, the watch set the screens make (at most 50, never the
// reader, sent at most every 2 seconds), and both across a dropped and restored stream.

import { CHAT_LIMITS } from '@beacon/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeRealtimeClient, type FakeWebSocket } from '../../test/fakeRealtime';
import { PRESENCE_WATCH_GAP_MS, createPresenceStore, createPresenceWatch, routePresence } from './presence';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2027-01-01T12:00:00Z'));
});

afterEach(() => {
  vi.useRealTimers();
});

const person = (n: number) => `0190a3c4-5e6f-7a8b-9c0d-${String(n).padStart(12, '0')}`;
const ME = person(999);

/** The client messages of `type` the app sent on `socket`, as their data. */
function sent(socket: FakeWebSocket, type: string): unknown[] {
  return socket.clientMessages.map((text) => JSON.parse(text) as { type: string; data: unknown }).filter((message) => message.type === type).map((message) => message.data);
}

describe('createPresenceStore', () => {
  it('knows who is active from a watch’s answer, and as they change', () => {
    const store = createPresenceStore();
    store.answered([
      { userId: person(1), active: true },
      { userId: person(2), active: false },
    ]);
    expect([...store.active()]).toEqual([person(1)]);
    store.changed(person(2), true);
    store.changed(person(1), false);
    expect([...store.active()]).toEqual([person(2)]);
  });

  it('takes each answer whole: nobody outside it reads as active', () => {
    const store = createPresenceStore();
    store.answered([{ userId: person(1), active: true }]);
    store.answered([{ userId: person(2), active: true }]);
    expect([...store.active()]).toEqual([person(2)]);
  });

  it('reads everyone as not active once it’s cleared: the safe way round', () => {
    const store = createPresenceStore();
    store.answered([{ userId: person(1), active: true }]);
    store.clear();
    expect(store.active().size).toBe(0);
  });

  it('gives the same set while nothing changes, and tells listeners only of changes', () => {
    const store = createPresenceStore();
    const heard = vi.fn();
    store.subscribe(heard);
    store.changed(person(1), false);
    store.clear();
    expect(heard).not.toHaveBeenCalled();
    store.changed(person(1), true);
    const before = store.active();
    store.changed(person(1), true);
    store.answered([{ userId: person(1), active: true }]);
    expect(store.active()).toBe(before);
    expect(heard).toHaveBeenCalledTimes(1);
  });
});

describe('createPresenceWatch', () => {
  it('watches everyone the screens show, the latest screen first, each person once', () => {
    const watch = createPresenceWatch();
    watch.set('chat-list', [person(1), person(2)]);
    watch.set('conversation:k-1', [person(2), person(3)]);
    expect(watch.userIds()).toEqual([person(2), person(3), person(1)]);
  });

  it('keeps a screen’s place when it changes who it shows, and lets go when it goes', () => {
    const watch = createPresenceWatch();
    watch.set('chat-list', [person(1)]);
    watch.set('conversation:k-1', [person(3)]);
    watch.set('chat-list', [person(4)]);
    expect(watch.userIds()).toEqual([person(3), person(4)]);
    watch.release('conversation:k-1');
    expect(watch.userIds()).toEqual([person(4)]);
  });

  it('tells listeners when who is watched changes', () => {
    const watch = createPresenceWatch();
    const heard = vi.fn();
    watch.subscribe(heard);
    watch.set('chat-list', [person(1)]);
    watch.set('chat-list', [person(1)]);
    watch.release('people:k-1');
    expect(heard).toHaveBeenCalledTimes(1);
  });
});

describe('routePresence', () => {
  function setup() {
    const { client, socket } = fakeRealtimeClient();
    const store = createPresenceStore();
    const watch = createPresenceWatch();
    const stop = routePresence(client, { readerId: ME, store, watch });
    return { client, socket, store, watch, stop };
  }

  it('watches who the screens show, never the reader, and takes the answer', () => {
    const { socket, store, watch } = setup();
    watch.set('conversation:k-1', [person(1), ME]);
    expect(sent(socket(), 'presence.watch')).toEqual([{ userIds: [person(1)] }]);
    socket().send('presence', { people: [{ userId: person(1), active: true }] });
    expect(store.active().has(person(1))).toBe(true);
    socket().send('presence.changed', { userId: person(1), active: false });
    expect(store.active().has(person(1))).toBe(false);
  });

  it('watches at most 50 people, the latest screen’s first', () => {
    const { socket, watch } = setup();
    watch.set('chat-list', Array.from({ length: 40 }, (_, n) => person(n)));
    vi.advanceTimersByTime(PRESENCE_WATCH_GAP_MS);
    watch.set('people:k-1', Array.from({ length: 40 }, (_, n) => person(100 + n)));
    vi.advanceTimersByTime(PRESENCE_WATCH_GAP_MS);
    const [, latest] = sent(socket(), 'presence.watch') as { userIds: string[] }[];
    expect(latest?.userIds).toHaveLength(CHAT_LIMITS.presenceWatchMax);
    expect(latest?.userIds.slice(0, 40)).toEqual(Array.from({ length: 40 }, (_, n) => person(100 + n)));
  });

  it('sends a changed watch at most every 2 seconds, with the latest set', () => {
    const { socket, watch } = setup();
    watch.set('chat-list', [person(1)]);
    watch.set('chat-list', [person(2)]);
    watch.set('chat-list', [person(3)]);
    expect(sent(socket(), 'presence.watch')).toEqual([{ userIds: [person(1)] }]);
    vi.advanceTimersByTime(PRESENCE_WATCH_GAP_MS - 1);
    expect(sent(socket(), 'presence.watch')).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(sent(socket(), 'presence.watch')).toEqual([{ userIds: [person(1)] }, { userIds: [person(3)] }]);
  });

  it('reads everyone as not active while the stream is down, and watches again once it’s back', () => {
    const { client, socket, store, watch } = setup();
    watch.set('chat-list', [person(1)]);
    socket().send('presence', { people: [{ userId: person(1), active: true }] });
    socket().serverCloses(1006);
    expect(store.active().size).toBe(0);
    expect(client.status).toBe('reconnecting');
    vi.advanceTimersByTime(1000);
    socket().ready();
    expect(sent(socket(), 'presence.watch')).toEqual([{ userIds: [person(1)] }]);
    socket().send('presence', { people: [{ userId: person(1), active: true }] });
    expect(store.active().has(person(1))).toBe(true);
  });

  it('stops listening, and forgets who was active, when it stops', () => {
    const { socket, store, watch, stop } = setup();
    watch.set('chat-list', [person(1)]);
    socket().send('presence', { people: [{ userId: person(1), active: true }] });
    stop();
    expect(store.active().size).toBe(0);
    socket().send('presence.changed', { userId: person(1), active: true });
    watch.set('chat-list', [person(2)]);
    vi.advanceTimersByTime(PRESENCE_WATCH_GAP_MS);
    expect(store.active().size).toBe(0);
    expect(sent(socket(), 'presence.watch')).toHaveLength(1);
  });
});
