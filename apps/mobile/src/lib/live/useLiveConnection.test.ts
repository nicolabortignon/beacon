// @vitest-environment jsdom
// The app's connection to the realtime stream, against fake sockets in place of React Native's
// WebSocket (which takes headers as its third argument) and a stand-in server for the session check.

import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installFakeWebSocket, latestSocket, openedSockets } from '../../test/fakeRealtime';
import { fakeServer } from '../../test/fakeServer';
import { createApiClient, type ApiClient } from '../api';
import { presenceStore, presenceWatch } from '../chat/presence';
import { chatSignals, type ChatSignal } from '../chat/signals';
import { typingStore } from '../chat/typing';
import { liveSignals, type LiveSignal } from './signals';
import { sessionToken, useLiveConnection } from './useLiveConnection';

const app = vi.hoisted(() => ({ state: 'active', listeners: new Set<(next: string) => void>() }));

vi.mock('react-native', () => ({
  AppState: {
    get currentState() {
      return app.state;
    },
    addEventListener: (_type: string, listener: (next: string) => void) => {
      app.listeners.add(listener);
      return { remove: () => app.listeners.delete(listener) };
    },
  },
}));

function moveApp(next: 'active' | 'background') {
  app.state = next;
  act(() => {
    for (const listener of [...app.listeners]) listener(next);
  });
}

const user = { id: 'u-1', email: 'ada@example.com', displayName: 'Ada Lovelace', jobTitle: null, department: null, orgRole: 'member', status: 'active', createdAt: '2027-01-01T09:00:00Z' };
const session = { id: 's-1', client: 'mobile', userAgent: null, ip: null, createdAt: '2027-01-01T09:00:00Z', lastSeenAt: '2027-01-01T09:00:00Z', expiresAt: '2027-02-01T09:00:00Z', current: true };

/** Lets the client ask for the token (a promise, even when there's one at hand) and open its socket. */
const settle = () => act(async () => undefined);

async function render(initial: { api: ApiClient | null; readerId: string | null }) {
  const hook = renderHook((props: { api: ApiClient | null; readerId: string | null }) => useLiveConnection(props), { initialProps: initial });
  await settle();
  return hook;
}

beforeEach(() => {
  app.state = 'active';
  installFakeWebSocket();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('useLiveConnection', () => {
  it('opens one socket to its own server with the session token, and is live once the server is ready', async () => {
    const { api } = fakeServer();
    const hook = await render({ api, readerId: 'u-1' });
    expect(openedSockets()).toHaveLength(1);
    const socket = latestSocket();
    expect(socket.url).toBe('wss://beacon.example.com/api/v1/realtime');
    expect(socket.headers).toEqual({ Authorization: 'Bearer tok' });
    expect(hook.result.current.status).toBe('connecting');
    act(() => socket.ready());
    expect(hook.result.current.status).toBe('open');
    hook.rerender({ api, readerId: 'u-1' });
    await settle();
    expect(openedSockets()).toHaveLength(1);
  });

  it('opens none while signed out, or before the person is known', async () => {
    const { api } = fakeServer();
    await render({ api: null, readerId: null });
    await render({ api, readerId: null });
    expect(openedSockets()).toEqual([]);
  });

  it('closes on signing out', async () => {
    const { api } = fakeServer();
    const hook = await render({ api, readerId: 'u-1' });
    act(() => latestSocket().ready());
    hook.rerender({ api: null, readerId: null });
    expect(latestSocket().isOpen).toBe(false);
    expect(hook.result.current).toEqual({ client: null, status: 'idle' });
  });

  it('starts afresh, without a cursor, for someone else signing in', async () => {
    const first = fakeServer();
    const hook = await render({ api: first.api, readerId: 'u-1' });
    act(() => latestSocket().ready('cursor-of-u-1'));
    act(() => latestSocket().send('heartbeat', {}, 'cursor-of-u-1-later'));
    const second = fakeServer();
    hook.rerender({ api: second.api, readerId: 'u-2' });
    await settle();
    expect(openedSockets()).toHaveLength(2);
    expect(openedSockets()[0]?.isOpen).toBe(false);
    expect(latestSocket().url).toBe('wss://beacon.example.com/api/v1/realtime');
  });

  it('routes events to the screens', async () => {
    const { api } = fakeServer();
    await render({ api, readerId: 'u-1' });
    const received: LiveSignal[] = [];
    const stop = liveSignals.subscribe((signal) => received.push(signal));
    act(() => latestSocket().ready());
    act(() => latestSocket().send('post.deleted', { postId: 'p-1', groupId: 'g-1' }));
    stop();
    expect(received).toEqual([{ type: 'post-deleted', postId: 'p-1' }]);
  });

  it('routes chat events to an open conversation', async () => {
    const { api } = fakeServer();
    await render({ api, readerId: 'u-1' });
    const received: ChatSignal[] = [];
    const stop = chatSignals.subscribe((signal) => received.push(signal));
    act(() => latestSocket().ready());
    act(() => latestSocket().send('conversation.membership.changed', { conversationId: 'k-1', role: null }));
    stop();
    expect(received).toEqual([{ type: 'removed', conversationId: 'k-1' }]);
  });

  it('says the app is in use, watches who the screens show but the reader, and takes who is active and typing (Betelgeuse)', async () => {
    const { api } = fakeServer();
    presenceWatch.set('test-screen', ['u-1', 'u-2']);
    await render({ api, readerId: 'u-1' });
    act(() => latestSocket().ready());
    expect(latestSocket().clientMessages.map((text) => JSON.parse(text))).toEqual([
      { type: 'presence.set', data: { active: true } },
      { type: 'presence.watch', data: { userIds: ['u-2'] } },
    ]);
    act(() => latestSocket().send('presence', { people: [{ userId: 'u-2', active: true }] }));
    act(() => latestSocket().send('typing.started', { conversationId: 'k-1', userId: 'u-2' }));
    expect(presenceStore.active().has('u-2')).toBe(true);
    expect(typingStore.typists('k-1')).toEqual(['u-2']);
    moveApp('background');
    expect(JSON.parse(latestSocket().clientMessages.at(-1) ?? 'null')).toEqual({ type: 'presence.set', data: { active: false } });
    presenceWatch.release('test-screen');
  });

  it('forgets who is active and typing when the stream drops, and says both again on the new socket', async () => {
    const { api } = fakeServer();
    presenceWatch.set('test-screen', ['u-2']);
    await render({ api, readerId: 'u-1' });
    act(() => latestSocket().ready());
    act(() => latestSocket().send('presence', { people: [{ userId: 'u-2', active: true }] }));
    act(() => latestSocket().send('typing.started', { conversationId: 'k-1', userId: 'u-2' }));
    act(() => latestSocket().serverCloses(1006));
    expect(presenceStore.active().size).toBe(0);
    expect(typingStore.typists('k-1')).toEqual([]);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1100));
    });
    expect(openedSockets()).toHaveLength(2);
    act(() => latestSocket().ready());
    expect(latestSocket().clientMessages.map((text) => JSON.parse(text))).toEqual([
      { type: 'presence.set', data: { active: true } },
      { type: 'presence.watch', data: { userIds: ['u-2'] } },
    ]);
    presenceWatch.release('test-screen');
  });

  it('starts once more after 4001 when the session turns out to be fine, once while in the foreground', async () => {
    const server = fakeServer();
    const hook = await render({ api: server.api, readerId: 'u-1' });
    act(() => latestSocket().ready());
    act(() => latestSocket().serverCloses(4001));
    expect(hook.result.current.status).toBe('signed-out');
    await server.to('/auth/session')[0]!.answer(200, { user, session });
    await settle();
    expect(openedSockets()).toHaveLength(2);
    act(() => latestSocket().ready());
    act(() => latestSocket().serverCloses(4001));
    // It has had its one more start in this visit to the foreground.
    await settle();
    expect(server.to('/auth/session')).toHaveLength(1);
    expect(openedSockets()).toHaveLength(2);
    expect(hook.result.current.status).toBe('signed-out');
  });

  it('checks the session again, and starts, when the app comes back to the foreground', async () => {
    const server = fakeServer();
    await render({ api: server.api, readerId: 'u-1' });
    act(() => latestSocket().ready());
    act(() => latestSocket().serverCloses(4001));
    // Beacon couldn't be reached: nothing is known, so the stream stays off for now.
    await server.to('/auth/session')[0]!.answer(503, {});
    await settle();
    expect(openedSockets()).toHaveLength(1);
    moveApp('background');
    moveApp('active');
    await server.to('/auth/session')[1]!.answer(200, { user, session });
    await settle();
    expect(openedSockets()).toHaveLength(2);
  });

  it('waits for the foreground to start again when the session is confirmed in the background', async () => {
    const server = fakeServer();
    await render({ api: server.api, readerId: 'u-1' });
    act(() => latestSocket().ready());
    act(() => latestSocket().serverCloses(4001));
    moveApp('background');
    await server.to('/auth/session')[0]!.answer(200, { user, session });
    await settle();
    expect(openedSockets()).toHaveLength(1);
    moveApp('active');
    await settle();
    expect(openedSockets()).toHaveLength(2);
    expect(server.to('/auth/session')).toHaveLength(1);
  });

  it('stays stopped after 4001 when the server no longer accepts the session', async () => {
    const server = fakeServer();
    await render({ api: server.api, readerId: 'u-1' });
    act(() => latestSocket().ready());
    act(() => latestSocket().serverCloses(4001));
    await server.to('/auth/session')[0]!.answer(401, { code: 'unauthorized' });
    await settle();
    expect(openedSockets()).toHaveLength(1);
  });
});

describe('sessionToken', () => {
  it('is the bearer token the API client sends, or null without one', () => {
    expect(sessionToken(fakeServer().api)).toBe('tok');
    expect(sessionToken(createApiClient({ baseUrl: 'https://beacon.example.com' }))).toBeNull();
  });
});
