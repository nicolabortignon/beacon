import {CHAT_LIMITS} from '@beacon/core';
import type {RealtimeClient} from '@beacon/realtime';

/** The plan's cap on how often the tab says a new watch set. */
export const WATCH_INTERVAL_MS = 500;

/** Priorities for `watch`: the open conversation's people come before the list's. */
export const WATCH_PRIORITY = {conversation: 0, list: 1} as const;

/** Colleagues' presence, and whom the tab watches (Betelgeuse). */
export interface PresenceStore {
  /** Whether someone is active in Beacon now, as far as the tab has heard; false when unknown. */
  isActive(userId: string): boolean;
  /** A number that changes whenever anyone's presence does: a render's snapshot. */
  version(): number;
  /** Calls `listener` whenever anyone's presence changes; returns an unsubscribe. */
  subscribe(listener: () => void): () => void;
  /**
   * Adds people shown on screen to those the tab watches, lower `priority` first when there are
   * more than the server takes (`WATCH_PRIORITY`); returns a function that takes them off again.
   */
  watch(userIds: readonly string[], priority: number): () => void;
}

export interface PresenceOptions {
  /** The signed-in person, never watched: they know whether they're here. */
  readerId: string;
  /** The most people watched at once (the server's `presenceWatchMax`). */
  max?: number;
  /** The least time between two watch sets said. */
  intervalMs?: number;
}

interface Watcher {
  userIds: readonly string[];
  priority: number;
  order: number;
}

/**
 * Keeps colleagues' presence from the realtime stream, and says whom the tab watches. Every part
 * of the page showing people registers them (`watch`); the tab watches their union, the open
 * conversation's people first, each once, never the reader, at most `max` (50), and says a new set
 * at most every `intervalMs` (500 ms), gathering the changes in between. The realtime client says
 * it again after every reconnect. `presence`, the answer to each set, is taken as the whole
 * picture; `presence.changed` follows. While the connection is down nobody reads as active (the
 * safe way round), until the reconnect's answer. Returns the store, and `stop`.
 */
export function routePresence(
  client: RealtimeClient,
  {
    readerId,
    max = CHAT_LIMITS.presenceWatchMax,
    intervalMs = WATCH_INTERVAL_MS
  }: PresenceOptions
): PresenceStore & {stop: () => void} {
  let active = new Set<string>();
  let version = 0;
  const listeners = new Set<() => void>();
  const watchers = new Set<Watcher>();
  let registered = 0;
  let lastSaid = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const changed = () => {
    version += 1;
    for (const listener of [...listeners]) listener();
  };

  const watchSet = (): string[] => {
    const ordered = [...watchers].sort((a, b) => a.priority - b.priority || a.order - b.order);
    const ids = new Set<string>();
    for (const watcher of ordered) {
      for (const id of watcher.userIds) if (id !== readerId) ids.add(id);
    }
    return [...ids].slice(0, max);
  };

  const sayWatchSoon = () => {
    if (timer !== undefined) return;
    timer = setTimeout(
      () => {
        timer = undefined;
        lastSaid = Date.now();
        client.watchPresence(watchSet());
      },
      Math.max(0, lastSaid + intervalMs - Date.now())
    );
  };

  const stops = [
    client.on('presence', ({people}) => {
      const next = new Set(people.filter(person => person.active).map(person => person.userId));
      const same = next.size === active.size && [...next].every(id => active.has(id));
      active = next;
      if (!same) changed();
    }),
    client.on('presence.changed', ({userId, active: isActive}) => {
      if (active.has(userId) === isActive) return;
      active = new Set(active);
      if (isActive) active.add(userId);
      else active.delete(userId);
      changed();
    }),
    client.onStatus(status => {
      if (status === 'open' || active.size === 0) return;
      active = new Set();
      changed();
    })
  ];

  return {
    isActive: userId => active.has(userId),
    version: () => version,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    watch(userIds, priority) {
      const watcher: Watcher = {userIds: [...userIds], priority, order: registered++};
      watchers.add(watcher);
      sayWatchSoon();
      return () => {
        if (watchers.delete(watcher)) sayWatchSoon();
      };
    },
    stop() {
      for (const stop of stops) stop();
      clearTimeout(timer);
      timer = undefined;
      watchers.clear();
      listeners.clear();
    }
  };
}
