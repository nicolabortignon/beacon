/**
 * A client for Beacon's realtime stream, for the web and mobile apps: it connects, resumes from
 * the last message's `id` after a disconnect, backs off with jitter, watches for a silent server,
 * and delivers typed events. It also sends the client's few messages (typing and presence,
 * Betelgeuse), remembering presence and the watch set to say again after every reconnect. It
 * never renders anything and knows nothing of the apps' caches: subscribers decide what to
 * refetch.
 */

import { backoffDelay, type BackoffOptions } from './backoff';
import {
  CLOSE_CODES,
  isKnownType,
  parseEnvelope,
  PRESENCE_WATCH_MAX,
  type Envelope,
  type RealtimeClientMessage,
  type RealtimeEventMap,
  type TypingClientMessage,
  type RealtimeEventType,
  type RealtimeMessage,
} from './events';

/** Where the stream is mounted on a Beacon server. */
export const REALTIME_PATH = '/api/v1/realtime';
/** How often the server says `heartbeat` until it says otherwise in `ready`. */
export const DEFAULT_HEARTBEAT_SECONDS = 25;
/** The close code the client uses when it gives up on a silent socket. */
export const SILENT_CLOSE_CODE = 4000;

/** A UUID, as the server reads people's IDs. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * - `idle`: not started; `connecting`: the first attempt; `open`: `ready` received, live;
 * - `reconnecting`: waiting to try again, or trying; `stopped`: `stop()` was called;
 * - `signed-out`: the session ended (close code 4001, or no bearer token): sign in, then `start()`.
 */
export type RealtimeStatus = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'stopped' | 'signed-out';

/**
 * How the client proves who it is. On the web the browser sends the session cookie itself (the
 * stream is same-origin). On mobile the session token goes in an `Authorization` header; `token` is
 * asked afresh for every connection, and `null` means signed out. Tokens never go in the URL.
 */
export type RealtimeAuth =
  | { kind: 'cookie' }
  | { kind: 'bearer'; token: () => string | null | Promise<string | null> };

/** The part of a WebSocket the client uses: the browser's and React Native's both fit. */
export interface WebSocketLike {
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code: number; reason?: string }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  close(code?: number, reason?: string): void;
  send(data: string): void;
}

/** Makes a socket for `url`, with `headers` (bearer auth) when there are any. */
export type WebSocketFactory = (url: string, headers: Record<string, string> | undefined) => WebSocketLike;

export interface RealtimeClientOptions {
  /** The Beacon server's origin, such as `https://beacon.example.com`: https becomes wss. */
  baseUrl: string;
  auth: RealtimeAuth;
  /** A cursor kept from an earlier run (see `onCursor`), to resume after it. */
  cursor?: string | null;
  /** Called with each message's `id`, for apps that keep the cursor across restarts. */
  onCursor?: (cursor: string) => void;
  /** Reconnect delays: 1 s doubling to 30 s by default, with full jitter. */
  backoff?: BackoffOptions;
  /** Makes sockets. By default the global `WebSocket`, given `{headers}` as React Native takes them. */
  createSocket?: WebSocketFactory;
  /** Random numbers in [0, 1), for the jitter. `Math.random` by default. */
  random?: () => number;
  /** Told about a subscriber that threw; the others still get the event. */
  onError?: (error: unknown) => void;
}

export type EventHandler<K extends RealtimeEventType> = (
  data: RealtimeEventMap[K],
  message: RealtimeMessage<K>,
) => void;

export interface RealtimeClient {
  readonly status: RealtimeStatus;
  /** The `id` of the last message received: where a reconnect resumes. */
  readonly cursor: string | null;
  /** Connects, unless already connected or connecting. */
  start(): void;
  /** Closes the socket and stops reconnecting, until `start()`. */
  stop(): void;
  /** Tries again now instead of waiting out the backoff (when the network comes back, say). */
  reconnectNow(): void;
  /** Calls `handler` with each event of `type`; returns a function that unsubscribes. */
  on<K extends RealtimeEventType>(type: K, handler: EventHandler<K>): () => void;
  /** Calls `handler` on `resync`: what was missed can't be replayed, so refetch what's on screen. */
  onResync(handler: () => void): () => void;
  /** Calls `handler` whenever the status changes. */
  onStatus(handler: (status: RealtimeStatus) => void): () => void;
  /**
   * Sends `typing.start` or `typing.stop` while the stream is open, after `ready`; otherwise drops
   * it. Returns whether it was sent.
   */
  send(message: TypingClientMessage): boolean;
  /**
   * Says whether this app is in use: in front and being used (`true`), or hidden, in the
   * background or idle (`false`). Remembered, and said again after every reconnect; sent only
   * when it changes.
   */
  setPresence(active: boolean): void;
  /**
   * Watches these people's presence (those on screen), each once and at most `PRESENCE_WATCH_MAX`;
   * ids that aren't UUIDs are left out, since the server ignores a list with any. `presence`
   * answers, then `presence.changed` follows. Remembered, and sent again after every reconnect;
   * sent only when the set changes.
   */
  watchPresence(userIds: readonly string[]): void;
}

/** The stream's WebSocket URL on the server at `baseUrl`, resuming after `cursor`. */
export function realtimeUrl(baseUrl: string, cursor: string | null): string {
  const url = new URL(baseUrl);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.pathname = `${url.pathname.replace(/\/+$/, '')}${REALTIME_PATH}`;
  url.search = cursor === null ? '' : `?cursor=${encodeURIComponent(cursor)}`;
  url.hash = '';
  return url.toString();
}

const defaultCreateSocket: WebSocketFactory = (url, headers) => {
  const Socket = globalThis.WebSocket as unknown as new (
    url: string,
    protocols?: string | string[],
    options?: { headers: Record<string, string> },
  ) => WebSocketLike;
  return headers ? new Socket(url, undefined, { headers }) : new Socket(url);
};

const defaultOnError = (error: unknown): void => {
  const report = (globalThis as { reportError?: (error: unknown) => void }).reportError;
  if (report) report(error);
  else console.error(error);
};

export function createRealtimeClient(options: RealtimeClientOptions): RealtimeClient {
  const createSocket = options.createSocket ?? defaultCreateSocket;
  const random = options.random ?? Math.random;
  const onError = options.onError ?? defaultOnError;
  const handlers = new Map<string, Set<(data: never, message: never) => void>>();
  const resyncHandlers = new Set<() => void>();
  const statusHandlers = new Set<(status: RealtimeStatus) => void>();

  let status: RealtimeStatus = 'idle';
  let cursor = options.cursor ?? null;
  let socket: WebSocketLike | null = null;
  /** Bumped by every connection and by stop(), so late callbacks of older ones do nothing. */
  let generation = 0;
  let attempt = 0;
  let heartbeatSeconds = DEFAULT_HEARTBEAT_SECONDS;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  /**
   * The last connection was closed for sending too much (`1008`, a client bug): the backoff keeps
   * growing through `ready` until a connection ends some other way, so a flooding client doesn't
   * come straight back.
   */
  let flooded = false;
  /** What the app last asked for, said again after every `ready`. */
  let presence = false;
  let watching: readonly string[] = [];
  /** What this connection's server has heard: every socket starts not in use, watching nobody. */
  let saidPresence = false;
  let saidWatching: readonly string[] = [];

  const setStatus = (next: RealtimeStatus): void => {
    if (next === status) return;
    status = next;
    for (const handler of [...statusHandlers]) call(() => handler(next));
  };

  const call = (run: () => void): void => {
    try {
      run();
    } catch (error) {
      onError(error);
    }
  };

  const clearTimers = (): void => {
    clearTimeout(retry);
    clearTimeout(watchdog);
    retry = undefined;
    watchdog = undefined;
  };

  /** Drops the current socket without letting its callbacks do anything more. */
  const abandon = (code: number): void => {
    const old = socket;
    socket = null;
    if (!old) return;
    old.onopen = old.onmessage = old.onclose = old.onerror = null;
    try {
      old.close(code);
    } catch {
      // Already closed.
    }
  };

  /** Hearing nothing for two heartbeats and some means the socket is dead. */
  const armWatchdog = (): void => {
    clearTimeout(watchdog);
    watchdog = setTimeout(() => {
      abandon(SILENT_CLOSE_CODE);
      scheduleReconnect();
    }, (heartbeatSeconds * 2 + 10) * 1000);
  };

  const scheduleReconnect = (): void => {
    clearTimers();
    generation += 1;
    setStatus('reconnecting');
    const delay = backoffDelay(attempt, options.backoff, random);
    attempt += 1;
    retry = setTimeout(() => void connect(), delay);
  };

  const signOut = (): void => {
    clearTimers();
    generation += 1;
    abandon(1000);
    setStatus('signed-out');
  };

  const connect = async (): Promise<void> => {
    clearTimers();
    abandon(1000);
    const mine = ++generation;
    if (status !== 'reconnecting') setStatus('connecting');
    let headers: Record<string, string> | undefined;
    if (options.auth.kind === 'bearer') {
      let token: string | null;
      try {
        token = await options.auth.token();
      } catch (error) {
        onError(error);
        token = null;
      }
      if (mine !== generation) return;
      if (token === null) {
        signOut();
        return;
      }
      headers = { Authorization: `Bearer ${token}` };
    }
    let next: WebSocketLike;
    try {
      next = createSocket(realtimeUrl(options.baseUrl, cursor), headers);
    } catch (error) {
      onError(error);
      scheduleReconnect();
      return;
    }
    socket = next;
    armWatchdog();
    next.onmessage = event => {
      if (mine === generation) receive(event.data);
    };
    next.onclose = event => {
      if (mine !== generation) return;
      socket = null;
      if (event.code === CLOSE_CODES.sessionEnded) {
        signOut();
      } else {
        flooded = event.code === CLOSE_CODES.tooManyMessages;
        scheduleReconnect();
      }
    };
    // A failed handshake or a broken connection is followed by `close`.
    next.onerror = () => {};
  };

  /** Sends `message` on the open stream; `false` when it isn't open, or the socket refused it. */
  const transmit = (message: RealtimeClientMessage): boolean => {
    if (status !== 'open' || socket === null) return false;
    try {
      socket.send(JSON.stringify(message));
      return true;
    } catch (error) {
      onError(error);
      return false;
    }
  };

  const sayPresence = (): void => {
    if (saidPresence !== presence && transmit({ type: 'presence.set', data: { active: presence } })) {
      saidPresence = presence;
    }
  };

  const sayWatching = (): void => {
    const same = saidWatching.length === watching.length && saidWatching.every((id, n) => id === watching[n]);
    if (!same && transmit({ type: 'presence.watch', data: { userIds: [...watching] } })) {
      saidWatching = watching;
    }
  };

  const receive = (data: unknown): void => {
    const envelope = parseEnvelope(data);
    if (!envelope) return;
    armWatchdog();
    cursor = envelope.id;
    if (options.onCursor) {
      const keep = options.onCursor;
      call(() => keep(envelope.id));
    }
    dispatch(envelope);
  };

  const dispatch = (envelope: Envelope): void => {
    if (!isKnownType(envelope.type)) return;
    switch (envelope.type) {
      case 'ready': {
        const seconds = envelope.data.heartbeatSeconds;
        heartbeatSeconds = typeof seconds === 'number' && seconds > 0 ? seconds : DEFAULT_HEARTBEAT_SECONDS;
        armWatchdog();
        if (!flooded) attempt = 0;
        setStatus('open');
        // A new connection: its server has heard nothing yet.
        saidPresence = false;
        saidWatching = [];
        sayPresence();
        sayWatching();
        return;
      }
      case 'heartbeat':
        return;
      case 'resync':
        for (const handler of [...resyncHandlers]) call(handler);
        return;
      default: {
        const subscribed = handlers.get(envelope.type);
        if (!subscribed) return;
        for (const handler of [...subscribed]) {
          call(() => (handler as (data: unknown, message: unknown) => void)(envelope.data, envelope));
        }
      }
    }
  };

  return {
    get status() {
      return status;
    },
    get cursor() {
      return cursor;
    },
    start() {
      if (status === 'connecting' || status === 'open' || status === 'reconnecting') return;
      attempt = 0;
      void connect();
    },
    stop() {
      clearTimers();
      generation += 1;
      abandon(1000);
      setStatus('stopped');
    },
    reconnectNow() {
      if (status !== 'reconnecting' || retry === undefined) return;
      void connect();
    },
    on(type, handler) {
      let subscribed = handlers.get(type);
      if (!subscribed) {
        subscribed = new Set();
        handlers.set(type, subscribed);
      }
      const added = handler as (data: never, message: never) => void;
      subscribed.add(added);
      return () => {
        subscribed.delete(added);
      };
    },
    onResync(handler) {
      resyncHandlers.add(handler);
      return () => {
        resyncHandlers.delete(handler);
      };
    },
    onStatus(handler) {
      statusHandlers.add(handler);
      return () => {
        statusHandlers.delete(handler);
      };
    },
    send(message) {
      return transmit(message);
    },
    setPresence(active) {
      presence = active;
      sayPresence();
    },
    watchPresence(userIds) {
      watching = [...new Set(userIds.filter(id => UUID.test(id)))].slice(0, PRESENCE_WATCH_MAX);
      sayWatching();
    },
  };
}
