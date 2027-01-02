// Presence in chat (Betelgeuse): who is active in Beacon right now, of the people the screens show.
// Screens say whom they show (the chat list's visible one-to-ones, an open one-to-one's other person,
// a group's People screen) in the watch; the stream is told (`presence.watch`, at most 50 people, at
// most every 2 seconds) and answers (`presence`, then `presence.changed`) into the store. While the
// stream isn't live nobody reads as active, the safe way round; @beacon/realtime sends the watch set
// again after every reconnect, and its answer fills the store again. Nothing here is ever stored.
// Pure apart from the injected client and timers, so it can be unit-tested in Node.

import { CHAT_LIMITS } from '@beacon/core';
import type { PersonPresence, RealtimeClient } from '@beacon/realtime';

const NOBODY: ReadonlySet<string> = new Set();

export interface PresenceStore {
  /** `presence`: the answer to the watch, everyone watched as they are now. Nobody outside it is active. */
  answered(people: readonly PersonPresence[]): void;
  /** `presence.changed`: a watched person became active, or stopped being active. */
  changed(userId: string, active: boolean): void;
  /** The stream isn't live: nothing is known, so nobody reads as active. */
  clear(): void;
  /** The people active now: the same set while nothing changes. */
  active(): ReadonlySet<string>;
  /** Called after every change; returns the function that unsubscribes. */
  subscribe(listener: () => void): () => void;
}

export function createPresenceStore(): PresenceStore {
  let active: ReadonlySet<string> = NOBODY;
  const listeners = new Set<() => void>();
  const replace = (next: ReadonlySet<string>) => {
    if (next.size === active.size && [...next].every((userId) => active.has(userId))) return;
    active = next.size === 0 ? NOBODY : next;
    for (const listener of [...listeners]) listener();
  };
  return {
    answered(people) {
      replace(new Set(people.filter((person) => person.active).map((person) => person.userId)));
    },
    changed(userId, isActive) {
      if (active.has(userId) === isActive) return;
      const next = new Set(active);
      if (isActive) next.add(userId);
      else next.delete(userId);
      replace(next);
    },
    clear() {
      replace(NOBODY);
    },
    active: () => active,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** The app's one store. */
export const presenceStore: PresenceStore = createPresenceStore();

export interface PresenceWatch {
  /**
   * Watches `userIds` for `source` (a screen, such as `chat-list` or `people:<id>`), in place of
   * whom it watched before. A source keeps its place among the others until it's released.
   */
  set(source: string, userIds: readonly string[]): void;
  /** The source no longer shows anyone. */
  release(source: string): void;
  /** Everyone watched: the latest source's people first, each person once. */
  userIds(): readonly string[];
  /** Called after every change; returns the function that unsubscribes. */
  subscribe(listener: () => void): () => void;
}

export function createPresenceWatch(): PresenceWatch {
  // A Map keeps the order sources first came in; the latest goes first.
  const sources = new Map<string, readonly string[]>();
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of [...listeners]) listener();
  };
  return {
    set(source, userIds) {
      const before = sources.get(source);
      if (before !== undefined && before.length === userIds.length && before.every((userId, n) => userId === userIds[n])) return;
      sources.set(source, [...userIds]);
      notify();
    },
    release(source) {
      if (sources.delete(source)) notify();
    },
    userIds: () => [...new Set([...sources.values()].reverse().flat())],
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** The app's one watch. */
export const presenceWatch: PresenceWatch = createPresenceWatch();

/**
 * The least time between two watch sets on the stream. The server takes 60 client messages a minute
 * and closes a socket past 120: a watch every 2 seconds while scrolling, and typing's one every 3,
 * stay under both.
 */
export const PRESENCE_WATCH_GAP_MS = 2000;

export interface PresenceRoutingOptions {
  /** The signed-in person, never watched: the app knows whether they're here. */
  readonly readerId: string;
  readonly store?: PresenceStore;
  readonly watch?: PresenceWatch;
}

/**
 * Keeps the stream's watch set in step with the screens' (at most 50 people, at once when it has been
 * quiet for 2 seconds, otherwise at the end of them) and the store with the stream's answers. Returns
 * a function that stops, forgetting who was active.
 */
export function routePresence(client: RealtimeClient, { readerId, store = presenceStore, watch = presenceWatch }: PresenceRoutingOptions): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastSent = -Infinity;
  let asked: readonly string[] = [];
  const sendWatch = () => {
    timer = undefined;
    const userIds = watch
      .userIds()
      .filter((userId) => userId !== readerId)
      .slice(0, CHAT_LIMITS.presenceWatchMax);
    // The same people (the screens moved, not whom they show) is nothing to send.
    if (userIds.length === asked.length && userIds.every((userId, n) => userId === asked[n])) return;
    asked = userIds;
    lastSent = Date.now();
    client.watchPresence(userIds);
  };
  const watchChanged = () => {
    if (timer !== undefined) return;
    const wait = lastSent + PRESENCE_WATCH_GAP_MS - Date.now();
    if (wait <= 0) sendWatch();
    else timer = setTimeout(sendWatch, wait);
  };
  const stops = [
    watch.subscribe(watchChanged),
    client.on('presence', ({ people }) => store.answered(people)),
    client.on('presence.changed', ({ userId, active }) => store.changed(userId, active)),
    client.onStatus((status) => {
      if (status !== 'open') store.clear();
    }),
  ];
  // Whom the screens already show.
  watchChanged();
  return () => {
    clearTimeout(timer);
    for (const stop of stops) stop();
    store.clear();
  };
}
