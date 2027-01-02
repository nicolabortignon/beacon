import {CHAT_LIMITS} from '@beacon/core';
import {createRealtimeClient, type RealtimeClient} from '@beacon/realtime';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {owner} from '../test/chatFixtures';
import {latestSocket, openedSockets} from '../test/fakeWebSocket';
import {colleagues} from '../test/fixtures';
import {type PresenceStore, routePresence, WATCH_INTERVAL_MS} from './presence';

const ids = colleagues(60).map(person => person.id);
const [ada, ben, cy] = ids as [string, string, string];

let client: RealtimeClient;
let store: PresenceStore & {stop: () => void};

beforeEach(() => {
  vi.useFakeTimers();
  client = createRealtimeClient({
    baseUrl: 'http://localhost:3000',
    auth: {kind: 'cookie'},
    random: () => 0
  });
  store = routePresence(client, {readerId: owner.id});
  client.start();
  latestSocket().ready();
});

afterEach(() => {
  store.stop();
  client.stop();
  vi.useRealTimers();
});

/** The watch sets the tab sent on the current socket, oldest first. */
const watched = () =>
  latestSocket()
    .sentMessages.filter(message => message.type === 'presence.watch')
    .map(message => (message.data as {userIds: string[]}).userIds);

describe('watching', () => {
  it('watches everyone on screen, the open conversation first, each once and never the reader', () => {
    store.watch([cy, ada, owner.id], 1);
    store.watch([ben, ada], 0);
    vi.advanceTimersByTime(0);

    expect(watched()).toEqual([[ben, ada, cy]]);
  });

  it('watches at most as many as the server takes, those first in line', () => {
    store.watch(ids.slice(10), 1);
    store.watch(ids.slice(0, 10), 0);
    vi.advanceTimersByTime(0);

    expect(watched()).toEqual([ids.slice(0, CHAT_LIMITS.presenceWatchMax)]);
  });

  it('says a new set at most every half second, gathering the changes in between', () => {
    const release = store.watch([ada], 1);
    vi.advanceTimersByTime(0);
    expect(watched()).toEqual([[ada]]);

    store.watch([ben], 0);
    release();
    store.watch([cy], 1);
    vi.advanceTimersByTime(WATCH_INTERVAL_MS - 1);
    expect(watched()).toHaveLength(1);

    vi.advanceTimersByTime(1);
    expect(watched()).toEqual([[ada], [ben, cy]]);
  });

  it('stops watching people once nothing shows them', () => {
    const release = store.watch([ada, ben], 1);
    vi.advanceTimersByTime(0);
    release();
    vi.advanceTimersByTime(WATCH_INTERVAL_MS);

    expect(watched()).toEqual([[ada, ben], []]);
  });
});

describe('presence', () => {
  it('reads the answer to a watch, then each change', () => {
    store.watch([ada, ben, cy], 1);
    vi.advanceTimersByTime(0);
    expect(store.isActive(ada)).toBe(false);

    latestSocket().send('presence', {
      people: [
        {userId: ada, active: true},
        {userId: ben, active: false},
        {userId: cy, active: true}
      ]
    });
    expect([store.isActive(ada), store.isActive(ben), store.isActive(cy)]).toEqual([
      true,
      false,
      true
    ]);

    latestSocket().send('presence.changed', {userId: ada, active: false});
    latestSocket().send('presence.changed', {userId: ben, active: true});
    expect([store.isActive(ada), store.isActive(ben), store.isActive(cy)]).toEqual([
      false,
      true,
      true
    ]);
  });

  it('takes each answer as the whole picture: people left out of it read inactive', () => {
    latestSocket().send('presence', {people: [{userId: ada, active: true}]});
    latestSocket().send('presence', {people: [{userId: ben, active: true}]});

    expect(store.isActive(ada)).toBe(false);
    expect(store.isActive(ben)).toBe(true);
  });

  it('reads nobody as active while the connection is down, and asks again after it’s back', () => {
    store.watch([ada], 1);
    vi.advanceTimersByTime(0);
    latestSocket().send('presence', {people: [{userId: ada, active: true}]});

    latestSocket().serverCloses(1011);
    expect(store.isActive(ada)).toBe(false);

    vi.advanceTimersByTime(1000);
    expect(openedSockets()).toHaveLength(2);
    latestSocket().ready();
    // The realtime client says the watch set again on the new socket.
    expect(watched()).toEqual([[ada]]);
    latestSocket().send('presence', {people: [{userId: ada, active: true}]});
    expect(store.isActive(ada)).toBe(true);
  });

  it('tells its listeners only when someone’s presence changes', () => {
    const listener = vi.fn();
    store.subscribe(listener);
    const before = store.version();

    latestSocket().send('presence', {people: [{userId: ada, active: true}]});
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.version()).not.toBe(before);

    const after = store.version();
    latestSocket().send('presence.changed', {userId: ada, active: true});
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.version()).toBe(after);
  });
});
