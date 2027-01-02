// Typing in chat (Betelgeuse): who is typing where, each for 6 seconds after their last signal, and
// whether the reader shows as typing, so `typing.stop` only follows a `typing.start` that went.

import { CHAT_LIMITS } from '@beacon/core';
import type { RealtimeClientMessage } from '@beacon/realtime';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTypingSender, createTypingStore, typingNames } from './typing';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2027-01-01T12:00:00Z'));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('createTypingStore', () => {
  it('shows who is typing in each conversation, first to start first', () => {
    const store = createTypingStore();
    store.started('k-1', 'u-ada');
    store.started('k-1', 'u-bo');
    store.started('k-2', 'u-cy');
    expect(store.typists('k-1')).toEqual(['u-ada', 'u-bo']);
    expect(store.typists('k-2')).toEqual(['u-cy']);
    expect(store.typists('k-3')).toEqual([]);
  });

  it('keeps someone for 6 seconds after their last signal, then lets them go', () => {
    const store = createTypingStore();
    store.started('k-1', 'u-ada');
    vi.advanceTimersByTime(4000);
    store.started('k-1', 'u-ada');
    store.started('k-1', 'u-bo');
    vi.advanceTimersByTime(5999);
    expect(store.typists('k-1')).toEqual(['u-ada', 'u-bo']);
    vi.advanceTimersByTime(1);
    expect(store.typists('k-1')).toEqual([]);
  });

  it('lets each go at their own time, keeping the order of the others', () => {
    const store = createTypingStore();
    store.started('k-1', 'u-ada');
    vi.advanceTimersByTime(2000);
    store.started('k-1', 'u-bo');
    vi.advanceTimersByTime(4000);
    expect(store.typists('k-1')).toEqual(['u-bo']);
    vi.advanceTimersByTime(2000);
    expect(store.typists('k-1')).toEqual([]);
  });

  it('lets someone go when they stop, or their message arrives (the same call)', () => {
    const store = createTypingStore();
    store.started('k-1', 'u-ada');
    store.started('k-1', 'u-bo');
    store.stopped('k-1', 'u-ada');
    expect(store.typists('k-1')).toEqual(['u-bo']);
    store.stopped('k-1', 'u-cy');
    store.stopped('k-9', 'u-bo');
    expect(store.typists('k-1')).toEqual(['u-bo']);
  });

  it('forgets everyone at once when the stream drops: what was missed can’t be known', () => {
    const store = createTypingStore();
    store.started('k-1', 'u-ada');
    store.started('k-2', 'u-bo');
    store.clear();
    expect(store.typists('k-1')).toEqual([]);
    expect(store.typists('k-2')).toEqual([]);
    // Nothing left to expire.
    expect(vi.getTimerCount()).toBe(0);
  });

  it('gives the same list while nothing changes, and tells listeners only of changes', () => {
    const store = createTypingStore();
    const heard = vi.fn();
    const stop = store.subscribe(heard);
    store.started('k-1', 'u-ada');
    const first = store.typists('k-1');
    store.started('k-1', 'u-ada');
    expect(store.typists('k-1')).toBe(first);
    expect(heard).toHaveBeenCalledTimes(1);
    store.stopped('k-1', 'u-bo');
    store.clear();
    store.clear();
    expect(heard).toHaveBeenCalledTimes(2);
    stop();
    store.started('k-1', 'u-ada');
    expect(heard).toHaveBeenCalledTimes(2);
  });
});

describe('createTypingSender', () => {
  function setup(open = true) {
    const sent: RealtimeClientMessage[] = [];
    let isOpen = open;
    const sender = createTypingSender((message) => {
      if (!isOpen) return false;
      sent.push(message);
      return true;
    });
    return { sender, sent, setOpen: (next: boolean) => (isOpen = next) };
  }

  it('says the reader is typing, and that they stopped', () => {
    const { sender, sent } = setup();
    sender.start('k-1');
    sender.stop('k-1');
    expect(sent).toEqual([
      { type: 'typing.start', data: { conversationId: 'k-1' } },
      { type: 'typing.stop', data: { conversationId: 'k-1' } },
    ]);
  });

  it('says nothing of a stop without a start: leaving a conversation nobody typed in tells nobody', () => {
    const { sender, sent } = setup();
    sender.stop('k-1');
    sender.stopAll();
    sender.start('k-1');
    sender.stop('k-1');
    sender.stop('k-1');
    expect(sent.filter((message) => message.type === 'typing.stop')).toHaveLength(1);
  });

  it('sends nothing while the stream isn’t live, and so has nothing to stop', () => {
    const { sender, sent, setOpen } = setup(false);
    sender.start('k-1');
    setOpen(true);
    sender.stop('k-1');
    expect(sent).toEqual([]);
  });

  it('leaves out a stop once the others have stopped showing the reader as typing', () => {
    const { sender, sent } = setup();
    sender.start('k-1');
    vi.advanceTimersByTime(CHAT_LIMITS.typingTimeoutMs);
    sender.stop('k-1');
    expect(sent.map((message) => message.type)).toEqual(['typing.start']);
  });

  it('stops everywhere the reader shows as typing (leaving, or the app going to the background)', () => {
    const { sender, sent } = setup();
    sender.start('k-1');
    sender.start('k-2');
    sent.length = 0;
    sender.stopAll();
    expect(sent).toEqual([
      { type: 'typing.stop', data: { conversationId: 'k-1' } },
      { type: 'typing.stop', data: { conversationId: 'k-2' } },
    ]);
  });

  it('forgets what it said on a new connection: its server shows the reader typing nowhere', () => {
    const { sender, sent } = setup();
    sender.start('k-1');
    sender.reset();
    sender.stop('k-1');
    expect(sent.map((message) => message.type)).toEqual(['typing.start']);
  });
});

describe('typingNames', () => {
  const known = new Map([
    ['u-ada', 'Ada Lovelace'],
    ['u-bo', 'Bo Diddley'],
  ]);
  const nameOf = (id: string) => known.get(id);

  it('names the people typing, in the order they started', () => {
    expect(typingNames(['u-bo', 'u-ada'], nameOf)).toEqual(['Bo Diddley', 'Ada Lovelace']);
    expect(typingNames([], nameOf)).toEqual([]);
  });

  it('leaves out someone whose name isn’t known yet, while one or two type', () => {
    expect(typingNames(['u-ada', 'u-zed'], nameOf)).toEqual(['Ada Lovelace']);
    expect(typingNames(['u-zed'], nameOf)).toEqual([]);
  });

  it('counts everyone once three or more type, named or not ("Several people are typing…")', () => {
    expect(typingNames(['u-ada', 'u-zed', 'u-yan'], nameOf)).toHaveLength(3);
  });
});
