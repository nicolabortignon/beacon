import type {RealtimeMessageMap, RealtimeMessageType} from '@beacon/realtime';
import {act} from '@testing-library/react';
import {vi} from 'vitest';

/**
 * A WebSocket that never touches the network: the tests play the server's part. test/setup.ts puts
 * it in place of the browser's before every test, so the app's realtime connection (live/) opens
 * one of these instead of reaching for a real server.
 */
export class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  readyState = FakeWebSocket.CONNECTING;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: {data: unknown}) => void) | null = null;
  onclose: ((event: {code: number; reason?: string}) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  /** The code the app closed it with, if it has. */
  closedWith: number | undefined;

  constructor(readonly url: string) {
    sockets.push(this);
  }

  close(code?: number): void {
    this.closedWith = code;
    this.readyState = FakeWebSocket.CLOSED;
  }

  /** Whether the app still holds it open (or opening). */
  get isOpen(): boolean {
    return this.readyState !== FakeWebSocket.CLOSED;
  }

  /** The handshake succeeds and the server says `ready`: the stream is live. */
  ready(id = 'cursor-ready'): void {
    act(() => {
      this.readyState = FakeWebSocket.OPEN;
      this.onopen?.({});
      this.onmessage?.({data: envelope('ready', {heartbeatSeconds: 25}, id)});
    });
  }

  /** What the app sent on it (typing and presence, Betelgeuse), oldest first, as JSON. */
  readonly clientMessages: string[] = [];

  /** The app sends a client message, as `WebSocket.send` (only while open, as the browser's). */
  send(data: string): void;
  /** The server sends a message of `type`. */
  send<K extends RealtimeMessageType>(type: K, data: RealtimeMessageMap[K], id?: string): void;
  send(typeOrData: string, data?: unknown, id?: string): void {
    if (data === undefined) {
      if (this.readyState !== FakeWebSocket.OPEN) {
        throw new Error('The app sent on a socket that isn’t open.');
      }
      this.clientMessages.push(typeOrData);
      return;
    }
    act(() => {
      this.onmessage?.({data: envelope(typeOrData, data, id ?? `cursor-${++sent}`)});
    });
  }

  /** What the app sent on it, parsed: `{type, data}` each. */
  get sentMessages(): {type: string; data: unknown}[] {
    return this.clientMessages.map(message => JSON.parse(message) as {type: string; data: unknown});
  }

  /** The server (or the network) closes it with `code`. */
  serverCloses(code: number): void {
    act(() => {
      this.readyState = FakeWebSocket.CLOSED;
      this.onclose?.({code});
    });
  }
}

let sent = 0;
const sockets: FakeWebSocket[] = [];

function envelope(type: string, data: unknown, id: string): string {
  return JSON.stringify({id, type, data, at: '2027-01-01T12:00:00Z'});
}

/** Puts the fake in place of the browser's WebSocket, forgetting earlier tests' sockets. */
export function installFakeWebSocket(): void {
  sockets.length = 0;
  vi.stubGlobal('WebSocket', FakeWebSocket);
}

/** Every socket the app has opened in this test, oldest first. */
export function openedSockets(): readonly FakeWebSocket[] {
  return sockets;
}

/** The socket the app opened last; fails the test if it hasn't opened one. */
export function latestSocket(): FakeWebSocket {
  const socket = sockets.at(-1);
  if (!socket) throw new Error('The app hasn’t opened a realtime connection.');
  return socket;
}
