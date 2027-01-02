import {CHAT_LIMITS} from '@beacon/core';
import {createRealtimeClient, type RealtimeClient} from '@beacon/realtime';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {conversationId, messageFixture, owner} from '../test/chatFixtures';
import {latestSocket} from '../test/fakeWebSocket';
import {colleagues} from '../test/fixtures';
import {routeTyping, type TypingStore} from './typing';

const direct = conversationId(1);
const group = conversationId(2);
const people = colleagues(3);
const [ada, ben, cy] = people.map(person => person.id) as [string, string, string];

let client: RealtimeClient;
let store: TypingStore & {stop: () => void};

beforeEach(() => {
  vi.useFakeTimers();
  client = createRealtimeClient({baseUrl: 'http://localhost:3000', auth: {kind: 'cookie'}});
  store = routeTyping(client, {readerId: owner.id});
  client.start();
  latestSocket().ready();
});

afterEach(() => {
  store.stop();
  client.stop();
  vi.useRealTimers();
});

const started = (conversation: string, userId: string) =>
  latestSocket().send('typing.started', {conversationId: conversation, userId});
const stopped = (conversation: string, userId: string) =>
  latestSocket().send('typing.stopped', {conversationId: conversation, userId});

describe('who is typing', () => {
  it('shows someone from their first signal until six seconds after their last', () => {
    expect(store.typists(group)).toEqual([]);

    started(group, ada);
    expect(store.typists(group)).toEqual([ada]);

    vi.advanceTimersByTime(CHAT_LIMITS.typingTimeoutMs - 1000);
    started(group, ada);
    vi.advanceTimersByTime(CHAT_LIMITS.typingTimeoutMs - 1);
    expect(store.typists(group)).toEqual([ada]);

    vi.advanceTimersByTime(1);
    expect(store.typists(group)).toEqual([]);
  });

  it('keeps each conversation’s typists apart, in the order they started', () => {
    started(group, ben);
    started(group, ada);
    started(direct, cy);
    started(group, ben);

    expect(store.typists(group)).toEqual([ben, ada]);
    expect(store.typists(direct)).toEqual([cy]);
  });

  it('stops showing someone when they stop, or when their message arrives', () => {
    started(group, ada);
    started(group, ben);

    stopped(group, ada);
    expect(store.typists(group)).toEqual([ben]);

    // Someone else's message changes nothing; theirs ends their typing.
    latestSocket().send('message.created', {
      conversationId: group,
      message: messageFixture(7, {conversationId: group, author: people[2]!})
    });
    expect(store.typists(group)).toEqual([ben]);
    latestSocket().send('message.created', {
      conversationId: group,
      message: messageFixture(8, {conversationId: group, author: people[1]!})
    });
    expect(store.typists(group)).toEqual([]);
  });

  it('never shows the reader', () => {
    started(group, owner.id);
    expect(store.typists(group)).toEqual([]);
  });

  it('forgets everyone when the connection drops, so nobody stays typing after a reconnect', () => {
    started(group, ada);
    latestSocket().serverCloses(1011);

    expect(store.typists(group)).toEqual([]);
  });

  it('tells its listeners when someone starts or stops, not when they carry on', () => {
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);

    started(group, ada);
    expect(listener).toHaveBeenCalledTimes(1);
    const shown = store.typists(group);
    const version = store.version();

    started(group, ada);
    expect(listener).toHaveBeenCalledTimes(1);
    // The same list, so a component showing it doesn't draw it again.
    expect(store.typists(group)).toBe(shown);
    expect(store.version()).toBe(version);

    vi.advanceTimersByTime(CHAT_LIMITS.typingTimeoutMs);
    expect(listener).toHaveBeenCalledTimes(2);

    unsubscribe();
    started(group, ben);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('stops listening to the stream when stopped', () => {
    started(group, ada);
    store.stop();

    started(group, ben);
    expect(store.typists(group)).toEqual([]);
    // Nothing left waiting.
    expect(vi.getTimerCount()).toBeLessThanOrEqual(1);
  });
});
