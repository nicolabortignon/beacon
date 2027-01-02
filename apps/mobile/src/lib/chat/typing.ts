// Typing in chat (Betelgeuse). Receiving: who is typing in each conversation, as the realtime stream
// says (`typing.started`, `typing.stopped`, routing.ts), each shown for CHAT_LIMITS.typingTimeoutMs
// after their last signal, until they stop or their message arrives, and forgotten whenever the
// stream drops. Sending: whether the reader shows as typing in a conversation, so `typing.stop` only
// follows a `typing.start` that went (leaving a conversation nobody typed in tells nobody anything).
// Neither is ever stored. Pure apart from timers and the clock, so it can be unit-tested in Node.

import { CHAT_LIMITS } from '@beacon/core';
import type { RealtimeClientMessage } from '@beacon/realtime';

const NOBODY: readonly string[] = [];

export interface TypingStore {
  /** `typing.started`: they're typing there, for the next 6 seconds unless they say more. */
  started(conversationId: string, userId: string): void;
  /** `typing.stopped`, or a message from them there: they're no longer typing. */
  stopped(conversationId: string, userId: string): void;
  /** The stream dropped: a `typing.stopped` may have been missed, so nobody shows as typing. */
  clear(): void;
  /** Who is typing there (never the reader: the server doesn't say), first to start first. The same list while it doesn't change. */
  typists(conversationId: string): readonly string[];
  /** Called after every change; returns the function that unsubscribes. */
  subscribe(listener: () => void): () => void;
}

export interface TypingTimings {
  /** How long someone shows as typing after their last signal. */
  readonly timeoutMs?: number;
  readonly now?: () => number;
}

export function createTypingStore({ timeoutMs = CHAT_LIMITS.typingTimeoutMs, now = Date.now }: TypingTimings = {}): TypingStore {
  // When each typist stops showing, by conversation; a Map keeps the order they started in.
  const until = new Map<string, Map<string, number>>();
  const lists = new Map<string, readonly string[]>();
  const listeners = new Set<() => void>();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const notify = () => {
    for (const listener of [...listeners]) listener();
  };

  const relist = (conversationId: string) => {
    const typists = until.get(conversationId);
    if (typists === undefined || typists.size === 0) {
      until.delete(conversationId);
      lists.delete(conversationId);
    } else lists.set(conversationId, [...typists.keys()]);
  };

  /** One timer, for whoever stops showing first. */
  const schedule = () => {
    clearTimeout(timer);
    timer = undefined;
    let next = Infinity;
    for (const typists of until.values()) for (const at of typists.values()) next = Math.min(next, at);
    if (next === Infinity) return;
    timer = setTimeout(expire, Math.max(0, next - now()));
  };

  const expire = () => {
    const at = now();
    let changed = false;
    for (const [conversationId, typists] of [...until]) {
      let gone = false;
      for (const [userId, end] of [...typists]) {
        if (end > at) continue;
        typists.delete(userId);
        gone = true;
      }
      if (gone) {
        relist(conversationId);
        changed = true;
      }
    }
    schedule();
    if (changed) notify();
  };

  return {
    started(conversationId, userId) {
      let typists = until.get(conversationId);
      if (typists === undefined) {
        typists = new Map();
        until.set(conversationId, typists);
      }
      const isNew = !typists.has(userId);
      typists.set(userId, now() + timeoutMs);
      schedule();
      if (!isNew) return;
      relist(conversationId);
      notify();
    },
    stopped(conversationId, userId) {
      const typists = until.get(conversationId);
      if (typists === undefined || !typists.delete(userId)) return;
      relist(conversationId);
      schedule();
      notify();
    },
    clear() {
      if (until.size === 0) return;
      until.clear();
      lists.clear();
      schedule();
      notify();
    },
    typists: (conversationId) => lists.get(conversationId) ?? NOBODY,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** The app's one store, fed by the chat routing. */
export const typingStore: TypingStore = createTypingStore();

export interface TypingSender {
  /** The reader is writing in `conversationId` (the composer's `onTyping`, at most every 3 seconds). */
  start(conversationId: string): void;
  /** They stopped there (emptied, sent, left): `typing.stop`, if a start went and still shows. */
  stop(conversationId: string): void;
  /** They stopped everywhere: the screen left, or the app went to the background. */
  stopAll(): void;
  /** A new connection: its server shows the reader typing nowhere, so there's nothing to stop. */
  reset(): void;
}

/**
 * The reader's typing, as `send` puts it on the stream (the client's `send`, which drops a message
 * while the stream isn't live and says so). A stop goes only after a start that went, and only while
 * the others still show the reader as typing (the server forwards no other); a start that couldn't
 * go leaves nothing to stop.
 */
export function createTypingSender(
  send: (message: RealtimeClientMessage) => boolean,
  { timeoutMs = CHAT_LIMITS.typingTimeoutMs, now = Date.now }: TypingTimings = {},
): TypingSender {
  // When the last start went, by conversation.
  const started = new Map<string, number>();
  const stop = (conversationId: string) => {
    const at = started.get(conversationId);
    if (at === undefined) return;
    started.delete(conversationId);
    if (now() - at < timeoutMs) send({ type: 'typing.stop', data: { conversationId } });
  };
  return {
    start(conversationId) {
      if (send({ type: 'typing.start', data: { conversationId } })) started.set(conversationId, now());
    },
    stop,
    stopAll() {
      for (const conversationId of [...started.keys()]) stop(conversationId);
    },
    reset() {
      started.clear();
    },
  };
}

/**
 * The names the thread's typing line shows (`typingText`): the typists' names, in the order they
 * started. Someone whose name isn't known yet is left out while one or two type (the app looks it
 * up); from three on everyone counts, so the line says "Several people are typing…".
 */
export function typingNames(typists: readonly string[], nameOf: (userId: string) => string | undefined): readonly string[] {
  if (typists.length >= 3) return typists.map((userId) => nameOf(userId) ?? '');
  return typists.flatMap((userId) => {
    const name = nameOf(userId);
    return name === undefined ? [] : [name];
  });
}
