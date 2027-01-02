import {CHAT_LIMITS} from '@beacon/core';
import type {RealtimeClient} from '@beacon/realtime';

/** Who is typing where, from the realtime stream (Betelgeuse). */
export interface TypingStore {
  /**
   * The people typing in a conversation now (user IDs, in the order they started), never the
   * reader. The same array until someone starts or stops there, so it can be a render's snapshot.
   */
  typists(conversationId: string): readonly string[];
  /** A number that changes whenever someone starts or stops typing anywhere: a render's snapshot. */
  version(): number;
  /** Calls `listener` whenever someone starts or stops typing anywhere; returns an unsubscribe. */
  subscribe(listener: () => void): () => void;
}

export interface TypingOptions {
  /** The signed-in person, never shown as typing (the server doesn't send it either). */
  readerId: string;
  /** How long someone shows as typing after their last signal. */
  timeoutMs?: number;
}

const NOBODY: readonly string[] = Object.freeze([]);

/**
 * Keeps who is typing in each conversation, as the plan's receivers do: someone shows as typing
 * from `typing.started` until `timeoutMs` (6 s) after their last one, `typing.stopped`, or their
 * message arriving (`message.created`), whichever comes first. Typing is never replayed, so when
 * the connection drops everyone is forgotten: after a reconnect only fresh signals show anyone.
 * Returns the store, and `stop` to stop listening.
 */
export function routeTyping(
  client: RealtimeClient,
  {readerId, timeoutMs = CHAT_LIMITS.typingTimeoutMs}: TypingOptions
): TypingStore & {stop: () => void} {
  // Per conversation, each typist's expiry timer, in the order they started.
  const typing = new Map<string, Map<string, ReturnType<typeof setTimeout>>>();
  const shown = new Map<string, readonly string[]>();
  const listeners = new Set<() => void>();
  let version = 0;

  const notify = () => {
    version += 1;
    for (const listener of [...listeners]) listener();
  };

  const changed = (conversationId: string) => {
    const typists = typing.get(conversationId);
    if (typists && typists.size > 0) shown.set(conversationId, [...typists.keys()]);
    else {
      typing.delete(conversationId);
      shown.delete(conversationId);
    }
    notify();
  };

  const remove = (conversationId: string, userId: string) => {
    const typists = typing.get(conversationId);
    const timer = typists?.get(userId);
    if (!typists || timer === undefined) return;
    clearTimeout(timer);
    typists.delete(userId);
    changed(conversationId);
  };

  const forgetAll = () => {
    if (typing.size === 0) return;
    for (const typists of typing.values()) for (const timer of typists.values()) clearTimeout(timer);
    typing.clear();
    shown.clear();
    notify();
  };

  const stops = [
    client.on('typing.started', ({conversationId, userId}) => {
      if (userId === readerId) return;
      let typists = typing.get(conversationId);
      if (!typists) {
        typists = new Map();
        typing.set(conversationId, typists);
      }
      const earlier = typists.get(userId);
      clearTimeout(earlier);
      typists.set(
        userId,
        setTimeout(() => remove(conversationId, userId), timeoutMs)
      );
      // Carrying on typing only moves the expiry: nothing shown changes.
      if (earlier === undefined) changed(conversationId);
    }),
    client.on('typing.stopped', ({conversationId, userId}) => remove(conversationId, userId)),
    client.on('message.created', ({conversationId, message}) =>
      remove(conversationId, message.author.id)
    ),
    client.onStatus(status => {
      if (status !== 'open') forgetAll();
    })
  ];

  return {
    typists: conversationId => shown.get(conversationId) ?? NOBODY,
    version: () => version,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    stop() {
      for (const stop of stops) stop();
      forgetAll();
      listeners.clear();
    }
  };
}
