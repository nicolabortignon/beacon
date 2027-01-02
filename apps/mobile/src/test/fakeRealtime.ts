// A realtime stream that never touches the network, for tests: the test plays the server's part.
// `FakeWebSocket` takes React Native's constructor (url, protocols, {headers}) and can stand in for
// the global `WebSocket`, or `fakeRealtimeClient()` hands one straight to @beacon/realtime. Only
// tests import this file.

import { createRealtimeClient, type RealtimeClient, type RealtimeMessageMap, type RealtimeMessageType, type WebSocketLike } from '@beacon/realtime';
import { vi } from 'vitest';

let sent = 0;
const sockets: FakeWebSocket[] = [];

export class FakeWebSocket implements WebSocketLike {
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number; reason?: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  /** The code the app closed it with, if it has. */
  closedWith: number | undefined;
  private closed = false;
  readonly headers: Readonly<Record<string, string>>;

  constructor(
    readonly url: string,
    _protocols?: string | string[],
    options?: { headers?: Record<string, string> },
  ) {
    this.headers = options?.headers ?? {};
    sockets.push(this);
  }

  close(code?: number): void {
    this.closedWith = code;
    this.closed = true;
  }

  /** Whether the app still holds it open (or opening). */
  get isOpen(): boolean {
    return !this.closed;
  }

  /** The handshake succeeds and the server says `ready`: the stream is live. */
  ready(id = 'cursor-ready'): void {
    this.onopen?.({});
    this.onmessage?.({ data: envelope('ready', { heartbeatSeconds: 25 }, id) });
  }

  /** What the app sent on it (typing and presence), oldest first. */
  readonly clientMessages: string[] = [];

  /** The app sends a client message, as `WebSocket.send`. */
  send(data: string): void;
  /** The server sends a message of `type`. */
  send<K extends RealtimeMessageType>(type: K, data: RealtimeMessageMap[K], id?: string): void;
  send(typeOrData: string, data?: unknown, id?: string): void {
    if (data === undefined) {
      this.clientMessages.push(typeOrData);
      return;
    }
    this.onmessage?.({ data: envelope(typeOrData, data, id ?? `cursor-${++sent}`) });
  }

  /** The server (or the network) closes it with `code`. */
  serverCloses(code: number): void {
    this.closed = true;
    this.onclose?.({ code });
  }
}

function envelope(type: string, data: unknown, id: string): string {
  return JSON.stringify({ id, type, data, at: '2027-01-01T12:00:00Z' });
}

/** Puts the fake in place of the global WebSocket, forgetting earlier tests' sockets. */
export function installFakeWebSocket(): void {
  sockets.length = 0;
  vi.stubGlobal('WebSocket', FakeWebSocket);
}

/** Every socket opened since the fake was installed (or the last `fakeRealtimeClient`), oldest first. */
export function openedSockets(): readonly FakeWebSocket[] {
  return sockets;
}

/** The socket opened last; fails the test if there's none. */
export function latestSocket(): FakeWebSocket {
  const socket = sockets.at(-1);
  if (socket === undefined) throw new Error('No realtime connection has been opened.');
  return socket;
}

/** A real client over fake sockets, started and live, for tests of what subscribes to it. */
export function fakeRealtimeClient(): { readonly client: RealtimeClient; readonly socket: () => FakeWebSocket } {
  sockets.length = 0;
  const client = createRealtimeClient({
    baseUrl: 'https://beacon.example.com',
    auth: { kind: 'cookie' },
    createSocket: (url, headers) => new FakeWebSocket(url, undefined, headers === undefined ? undefined : { headers }),
    random: () => 0,
  });
  client.start();
  latestSocket().ready();
  return { client, socket: latestSocket };
}
