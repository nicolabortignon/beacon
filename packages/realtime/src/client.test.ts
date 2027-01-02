import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backoffDelay } from './backoff';
import { createRealtimeClient, type RealtimeClientOptions, type RealtimeStatus, type WebSocketLike } from './client';
import { PRESENCE_WATCH_MAX } from './events';

/** A socket the tests drive by hand. */
class FakeSocket implements WebSocketLike {
  readyState = 0;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number; reason?: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  closedWith: number | undefined;

  constructor(
    readonly url: string,
    readonly headers: Record<string, string> | undefined,
  ) {}

  close(code?: number): void {
    this.closedWith = code;
    this.readyState = 3;
  }

  open(): void {
    this.readyState = 1;
    this.onopen?.({});
  }

  /** What the client sent, parsed, oldest first. */
  readonly sent: unknown[] = [];

  /**
   * The client sends a message, as browsers' `WebSocket.send` does: it throws while connecting,
   * and discards it silently once closing or closed.
   */
  send(data: string): void {
    if (this.readyState === 0) throw new Error('InvalidStateError: still connecting');
    if (this.readyState === 1) this.sent.push(JSON.parse(data));
  }

  /** The server says a message of `type`. */
  say(type: string, data: unknown = {}, id = `cursor-${type}`): void {
    this.onmessage?.({ data: JSON.stringify({ id, type, data, at: '2027-01-01T00:00:00Z' }) });
  }

  raw(data: unknown): void {
    this.onmessage?.({ data });
  }

  serverCloses(code: number): void {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

let sockets: FakeSocket[];

function client(options: Partial<RealtimeClientOptions> = {}) {
  return createRealtimeClient({
    baseUrl: 'https://beacon.example.com',
    auth: { kind: 'cookie' },
    createSocket: (url, headers) => {
      const socket = new FakeSocket(url, headers);
      sockets.push(socket);
      return socket;
    },
    random: () => 0.5,
    ...options,
  });
}

/** The newest socket, once the client has made it (bearer tokens are awaited first). */
async function latest(): Promise<FakeSocket> {
  await vi.advanceTimersByTimeAsync(0);
  const socket = sockets.at(-1);
  if (!socket) throw new Error('no socket yet');
  return socket;
}

/** Opens the newest socket and says `ready`. */
async function ready(heartbeatSeconds = 25, id = 'cursor-ready'): Promise<FakeSocket> {
  const socket = await latest();
  socket.open();
  socket.say('ready', { heartbeatSeconds }, id);
  return socket;
}

beforeEach(() => {
  sockets = [];
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('connecting', () => {
  it('opens the stream over wss for an https server, with the cookie doing the auth', async () => {
    const realtime = client();
    const statuses: RealtimeStatus[] = [];
    realtime.onStatus(status => statuses.push(status));

    realtime.start();
    await ready();

    expect(sockets).toHaveLength(1);
    expect(sockets[0]?.url).toBe('wss://beacon.example.com/api/v1/realtime');
    expect(sockets[0]?.headers).toBeUndefined();
    expect(statuses).toEqual(['connecting', 'open']);
    expect(realtime.status).toBe('open');
  });

  it('uses ws for plain http servers and keeps a path prefix', async () => {
    const realtime = client({ baseUrl: 'http://nas.local:8091/' });

    realtime.start();

    expect((await latest()).url).toBe('ws://nas.local:8091/api/v1/realtime');
  });

  it('sends a fresh bearer token in a header on every connection, never in the URL', async () => {
    const tokens = ['first', 'second'];
    const realtime = client({ auth: { kind: 'bearer', token: async () => tokens.shift() ?? null } });

    realtime.start();
    (await ready()).serverCloses(1001);
    await vi.advanceTimersByTimeAsync(backoffDelay(0, {}, () => 0.5));
    const second = await latest();

    expect(sockets[0]?.headers).toEqual({ Authorization: 'Bearer first' });
    expect(second.headers).toEqual({ Authorization: 'Bearer second' });
    expect(second.url).not.toContain('second');
  });

  it('is signed out when there is no token to send', async () => {
    const realtime = client({ auth: { kind: 'bearer', token: () => null } });

    realtime.start();
    await vi.advanceTimersByTimeAsync(0);

    expect(sockets).toHaveLength(0);
    expect(realtime.status).toBe('signed-out');
  });

  it('starts once, however often start is called', async () => {
    const realtime = client();

    realtime.start();
    realtime.start();
    await latest();

    expect(sockets).toHaveLength(1);
  });
});

describe('events', () => {
  it('delivers typed events to their subscribers until they unsubscribe', async () => {
    const realtime = client();
    const created = vi.fn();
    const deleted = vi.fn();
    const unsubscribe = realtime.on('post.created', created);
    realtime.on('post.deleted', deleted);
    realtime.start();
    const socket = await ready();

    socket.say('post.created', { postId: 'p1', groupId: 'g1', authorId: 'u1' }, 'c1');
    unsubscribe();
    socket.say('post.created', { postId: 'p2', groupId: 'g1', authorId: 'u1' }, 'c2');

    expect(created).toHaveBeenCalledTimes(1);
    expect(created.mock.calls[0]?.[0]).toEqual({ postId: 'p1', groupId: 'g1', authorId: 'u1' });
    expect(created.mock.calls[0]?.[1]).toMatchObject({ id: 'c1', type: 'post.created' });
    expect(deleted).not.toHaveBeenCalled();
  });

  it('tells subscribers to refetch on resync', async () => {
    const realtime = client();
    const resync = vi.fn();
    realtime.onResync(resync);
    realtime.start();
    const socket = await latest();
    socket.open();

    socket.say('resync');
    socket.say('ready', { heartbeatSeconds: 25 });

    expect(resync).toHaveBeenCalledTimes(1);
  });

  it('ignores malformed frames and unknown types, but unknown types still move the cursor', async () => {
    const realtime = client();
    const seen = vi.fn();
    realtime.on('seen.changed', seen);
    realtime.start();
    const socket = await ready();

    socket.raw('not json');
    socket.raw(JSON.stringify({ type: 'seen.changed', data: {} }));
    socket.raw(new Uint8Array([1, 2]));
    socket.say('chat.message', { text: 'from a newer server' }, 'c-newer');

    expect(seen).not.toHaveBeenCalled();
    expect(realtime.cursor).toBe('c-newer');
  });

  it('keeps delivering when a subscriber throws', async () => {
    const errors: unknown[] = [];
    const realtime = client({ onError: error => errors.push(error) });
    const after = vi.fn();
    realtime.on('post.updated', () => {
      throw new Error('boom');
    });
    realtime.on('post.updated', after);
    realtime.start();

    (await ready()).say('post.updated', { postId: 'p', groupId: 'g' });

    expect(after).toHaveBeenCalledTimes(1);
    expect(errors).toHaveLength(1);
  });
});

describe('resuming', () => {
  it('remembers the id of every message and reconnects after it', async () => {
    const kept: string[] = [];
    const realtime = client({ cursor: 'kept from before', onCursor: cursor => kept.push(cursor) });
    realtime.start();
    const first = await latest();
    first.open();
    first.say('ready', { heartbeatSeconds: 25 }, 'c0');
    first.say('heartbeat', {}, 'c1');
    first.say('post.deleted', { postId: 'p', groupId: 'g' }, 'c/2+');

    first.serverCloses(1006);
    await vi.advanceTimersByTimeAsync(backoffDelay(0, {}, () => 0.5));

    expect(first.url).toBe('wss://beacon.example.com/api/v1/realtime?cursor=kept%20from%20before');
    expect(kept).toEqual(['c0', 'c1', 'c/2+']);
    expect(realtime.cursor).toBe('c/2+');
    expect((await latest()).url).toBe('wss://beacon.example.com/api/v1/realtime?cursor=c%2F2%2B');
  });
});

describe('reconnecting', () => {
  it('backs off with jitter, doubling up to the cap, and starts over after ready', async () => {
    const realtime = client({ backoff: { initialMs: 1_000, maxMs: 4_000 } });
    const statuses: RealtimeStatus[] = [];
    realtime.onStatus(status => statuses.push(status));
    realtime.start();

    const waits: number[] = [];
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const count = sockets.length;
      (await latest()).serverCloses(1006);
      let waited = 0;
      while (sockets.length === count) {
        await vi.advanceTimersByTimeAsync(100);
        waited += 100;
      }
      waits.push(waited);
    }
    await ready();
    const count = sockets.length;
    (await latest()).serverCloses(1001);
    await vi.advanceTimersByTimeAsync(500);

    // Half (random 0.5) of 1, 2, 4 and then 4 seconds (the cap), rounded up to the 100 ms steps.
    expect(waits).toEqual([500, 1_000, 2_000, 2_000]);
    expect(sockets.length).toBe(count + 1);
    expect(statuses).toEqual(['connecting', 'reconnecting', 'open', 'reconnecting']);
  });

  it('keeps backing off after being closed for sending too much, even once ready', async () => {
    const realtime = client();
    realtime.start();
    await ready();
    const delay = (attempt: number) => backoffDelay(attempt, {}, () => 0.5);

    for (let attempt = 0; attempt < 4; attempt += 1) {
      (await latest()).serverCloses(1008);
      const before = sockets.length;
      await vi.advanceTimersByTimeAsync(delay(attempt) - 1);
      expect(sockets, `attempt ${attempt}`).toHaveLength(before);
      await vi.advanceTimersByTimeAsync(1);
      await ready();
    }

    // A connection that ends some other way waits out the grown delay once, then starts over.
    (await latest()).serverCloses(1006);
    await vi.advanceTimersByTimeAsync(delay(4));
    await ready();
    (await latest()).serverCloses(1006);
    const before = sockets.length;
    await vi.advanceTimersByTimeAsync(delay(0));
    expect(sockets).toHaveLength(before + 1);
  });

  it('stops for good when the session has ended', async () => {
    const realtime = client();
    realtime.start();

    (await ready()).serverCloses(4001);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(realtime.status).toBe('signed-out');
    expect(sockets).toHaveLength(1);
  });

  it('reconnects when the server goes quiet for two heartbeats and some', async () => {
    const realtime = client();
    realtime.start();
    const socket = await ready(25);

    await vi.advanceTimersByTimeAsync(50_000);
    socket.say('heartbeat');
    await vi.advanceTimersByTimeAsync(59_000);
    expect(sockets).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_000 + backoffDelay(0, {}, () => 0.5));

    expect(socket.closedWith).toBe(4000);
    expect(sockets).toHaveLength(2);
    expect(realtime.status).toBe('reconnecting');
  });

  it('gives up on a handshake that never says ready', async () => {
    const realtime = client();
    realtime.start();
    (await latest()).open();

    await vi.advanceTimersByTimeAsync(60_000 + backoffDelay(0, {}, () => 0.5));

    expect(sockets).toHaveLength(2);
  });

  it('reconnects at once when asked, without waiting out the backoff', async () => {
    const realtime = client({ backoff: { initialMs: 20_000, maxMs: 30_000 } });
    realtime.start();
    (await ready()).serverCloses(1006);

    realtime.reconnectNow();
    await latest();

    expect(sockets).toHaveLength(2);
  });

  it('stays stopped once stopped, closing the socket and any pending reconnect', async () => {
    const realtime = client();
    realtime.start();
    const socket = await ready();

    realtime.stop();
    socket.serverCloses(1000);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(socket.closedWith).toBe(1000);
    expect(sockets).toHaveLength(1);
    expect(realtime.status).toBe('stopped');
  });

  it('ignores what an old socket says after a new one has taken over', async () => {
    const realtime = client();
    const created = vi.fn();
    realtime.on('post.created', created);
    realtime.start();
    const old = await ready(25);
    await vi.advanceTimersByTimeAsync(60_000 + backoffDelay(0, {}, () => 0.5));
    await ready(25);

    old.say('post.created', { postId: 'p', groupId: 'g', authorId: 'u' });
    old.serverCloses(1006);

    expect(created).not.toHaveBeenCalled();
    expect(realtime.status).toBe('open');
  });
});

describe('client messages', () => {
  const typing = { type: 'typing.start', data: { conversationId: 'k' } } as const;
  /** A person's ID: a UUID, as the server takes them. */
  const person = (n: number) => `0190a0b0-0000-7000-8000-${String(n).padStart(12, '0')}`;

  it('sends while open, and drops messages before ready or once closed', async () => {
    const realtime = client();
    expect(realtime.send(typing)).toBe(false);
    realtime.start();
    const socket = await latest();
    socket.open();
    expect(realtime.send(typing)).toBe(false);
    socket.say('ready', { heartbeatSeconds: 25 });

    expect(realtime.send(typing)).toBe(true);
    expect(realtime.send({ type: 'typing.stop', data: { conversationId: 'k' } })).toBe(true);
    expect(socket.sent).toEqual([typing, { type: 'typing.stop', data: { conversationId: 'k' } }]);

    socket.serverCloses(1006);
    expect(realtime.send(typing)).toBe(false);
    expect(socket.sent).toHaveLength(2);
  });

  it('reports a socket that fails to send, and says it was not sent', async () => {
    const onError = vi.fn();
    const realtime = client({ onError });
    realtime.start();
    const socket = await ready();
    socket.readyState = 0;

    expect(realtime.send(typing)).toBe(false);
    expect(onError).toHaveBeenCalledOnce();
  });

  it('lets a closing socket discard what it is given, as browsers do', async () => {
    const onError = vi.fn();
    const realtime = client({ onError });
    realtime.start();
    const socket = await ready();
    socket.readyState = 2;

    realtime.send(typing);

    expect(socket.sent).toEqual([]);
    expect(onError).not.toHaveBeenCalled();
  });

  it('sends only typing itself; presence goes through the calls that remember it', async () => {
    const realtime = client();
    realtime.start();
    const socket = await ready();

    // @ts-expect-error presence.set would leave setPresence out of step with the server
    realtime.send({ type: 'presence.set', data: { active: true } });
    // @ts-expect-error presence.watch would leave watchPresence out of step with the server
    realtime.send({ type: 'presence.watch', data: { userIds: [] } });

    expect(socket.sent).toHaveLength(2);
  });

  it('remembers presence and says it again after every ready, only when it changes', async () => {
    const realtime = client();
    realtime.setPresence(true);
    realtime.start();
    const first = await ready();
    expect(first.sent).toEqual([{ type: 'presence.set', data: { active: true } }]);

    realtime.setPresence(true);
    realtime.setPresence(false);
    realtime.setPresence(false);
    expect(first.sent).toHaveLength(2);
    expect(first.sent[1]).toEqual({ type: 'presence.set', data: { active: false } });

    // Not in use is where every socket starts: a new connection hears nothing of it.
    first.serverCloses(1006);
    await vi.advanceTimersByTimeAsync(backoffDelay(0, {}, () => 0.5));
    const second = await ready();
    expect(second.sent).toEqual([]);
    realtime.setPresence(true);
    second.serverCloses(1006);
    await vi.advanceTimersByTimeAsync(backoffDelay(0, {}, () => 0.5));
    const third = await ready();
    expect(third.sent).toEqual([{ type: 'presence.set', data: { active: true } }]);
  });

  it('watches at most fifty people, each once, and watches them again after every ready', async () => {
    const realtime = client();
    const many = Array.from({ length: 60 }, (_, n) => person(n));
    realtime.watchPresence([person(0), ...many]);
    realtime.start();
    const first = await ready();

    expect(PRESENCE_WATCH_MAX).toBe(50);
    expect(first.sent).toEqual([{ type: 'presence.watch', data: { userIds: many.slice(0, 50) } }]);
    realtime.watchPresence(many.slice(0, 50));
    expect(first.sent).toHaveLength(1);
    realtime.watchPresence([person(7)]);
    expect(first.sent[1]).toEqual({ type: 'presence.watch', data: { userIds: [person(7)] } });

    first.serverCloses(1006);
    await vi.advanceTimersByTimeAsync(backoffDelay(0, {}, () => 0.5));
    const second = await ready();
    expect(second.sent).toEqual([{ type: 'presence.watch', data: { userIds: [person(7)] } }]);

    // Watching nobody is sent only to undo a watch on this connection.
    realtime.watchPresence([]);
    expect(second.sent[1]).toEqual({ type: 'presence.watch', data: { userIds: [] } });
    second.serverCloses(1006);
    await vi.advanceTimersByTimeAsync(backoffDelay(0, {}, () => 0.5));
    const third = await ready();
    expect(third.sent).toEqual([]);
  });

  it('leaves out ids that are not UUIDs, which would make the server ignore the whole list', async () => {
    const realtime = client();
    realtime.start();
    const socket = await ready();

    realtime.watchPresence(['nope', person(1), '', `${person(2)} `, person(3).toUpperCase()]);

    expect(socket.sent).toEqual([
      { type: 'presence.watch', data: { userIds: [person(1), person(3).toUpperCase()] } },
    ]);
  });

  it('says presence before watching after a reconnect', async () => {
    const realtime = client();
    realtime.watchPresence([person(1)]);
    realtime.setPresence(true);
    realtime.start();

    const socket = await ready();

    expect(socket.sent.map(message => (message as { type: string }).type)).toEqual(['presence.set', 'presence.watch']);
  });
});
