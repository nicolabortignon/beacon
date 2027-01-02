// keepConnected against a real @beacon/realtime client over fake sockets, with a stand-in for React
// Native's AppState that each test moves, and fake timers and clock.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeRealtimeClient, openedSockets } from '../../test/fakeRealtime';
import { BACKGROUND_PAUSE_MS, keepConnected, type AppStateLike } from './keepConnected';

function fakeAppState(initial = 'active') {
  const listeners = new Set<(next: string) => void>();
  const appState: AppStateLike & { currentState: string; move(next: string): void; readonly listening: number } = {
    currentState: initial,
    addEventListener: (_type, listener) => {
      listeners.add(listener);
      return { remove: () => listeners.delete(listener) };
    },
    move(next) {
      this.currentState = next;
      for (const listener of [...listeners]) listener(next);
    },
    get listening() {
      return listeners.size;
    },
  };
  return appState;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2027-01-01T12:00:00Z'));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('keepConnected', () => {
  it('lets the connection go after 30 seconds in the background, and resumes from its cursor in the foreground', () => {
    const { client, socket } = fakeRealtimeClient();
    const appState = fakeAppState();
    keepConnected(client, appState);
    socket().send('heartbeat', {}, 'cursor-7');
    appState.move('background');
    vi.advanceTimersByTime(BACKGROUND_PAUSE_MS - 1);
    expect(socket().isOpen).toBe(true);
    vi.advanceTimersByTime(1);
    expect(socket().isOpen).toBe(false);
    expect(client.status).toBe('stopped');

    appState.move('active');
    expect(openedSockets()).toHaveLength(2);
    expect(socket().url).toBe('wss://beacon.example.com/api/v1/realtime?cursor=cursor-7');
  });

  it('keeps the connection through a short look away, or time behind the app switcher', () => {
    const { client, socket } = fakeRealtimeClient();
    const appState = fakeAppState();
    keepConnected(client, appState);
    // The server's heartbeats keep the client's own watchdog quiet meanwhile.
    appState.move('inactive');
    vi.advanceTimersByTime(BACKGROUND_PAUSE_MS);
    socket().send('heartbeat', {});
    appState.move('background');
    vi.advanceTimersByTime(BACKGROUND_PAUSE_MS / 2);
    appState.move('active');
    vi.advanceTimersByTime(BACKGROUND_PAUSE_MS);
    socket().send('heartbeat', {});
    expect(openedSockets()).toHaveLength(1);
    expect(socket().isOpen).toBe(true);
  });

  it('starts a new connection when the system kept the app suspended past the pause', () => {
    const { client, socket } = fakeRealtimeClient();
    const appState = fakeAppState();
    keepConnected(client, appState);
    socket().send('heartbeat', {}, 'cursor-3');
    appState.move('background');
    // Suspended: no timer ran, but the clock moved on, and the old socket may be dead.
    vi.setSystemTime(Date.now() + 10 * 60_000);
    appState.move('active');
    expect(openedSockets()[0]?.isOpen).toBe(false);
    expect(openedSockets()).toHaveLength(2);
    expect(socket().url).toContain('cursor=cursor-3');
  });

  it('tries again at once in the foreground instead of waiting out the backoff', () => {
    const { client, socket } = fakeRealtimeClient();
    const appState = fakeAppState();
    keepConnected(client, appState);
    appState.move('background');
    socket().serverCloses(1001);
    expect(client.status).toBe('reconnecting');
    appState.move('active');
    expect(openedSockets()).toHaveLength(2);
  });

  it('leaves a connection the session ended as it is', () => {
    const { client, socket } = fakeRealtimeClient();
    const appState = fakeAppState();
    keepConnected(client, appState);
    socket().serverCloses(4001);
    appState.move('background');
    vi.advanceTimersByTime(BACKGROUND_PAUSE_MS);
    appState.move('active');
    expect(client.status).toBe('signed-out');
    expect(openedSockets()).toHaveLength(1);
  });

  it('pauses an app launched in the background', () => {
    const { client, socket } = fakeRealtimeClient();
    keepConnected(client, fakeAppState('background'));
    vi.advanceTimersByTime(BACKGROUND_PAUSE_MS);
    expect(socket().isOpen).toBe(false);
  });

  it('stops watching when asked', () => {
    const { client, socket } = fakeRealtimeClient();
    const appState = fakeAppState();
    const stop = keepConnected(client, appState);
    appState.move('background');
    stop();
    expect(appState.listening).toBe(0);
    vi.advanceTimersByTime(BACKGROUND_PAUSE_MS);
    expect(socket().isOpen).toBe(true);
  });
});
