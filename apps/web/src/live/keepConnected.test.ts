import {createRealtimeClient, type RealtimeClient} from '@beacon/realtime';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {latestSocket, openedSockets} from '../test/fakeWebSocket';
import {HIDDEN_PAUSE_MS, keepConnected} from './keepConnected';

let visibility: DocumentVisibilityState = 'visible';

function setVisibility(state: DocumentVisibilityState) {
  visibility = state;
  document.dispatchEvent(new Event('visibilitychange'));
}

let client: RealtimeClient;
let stop: () => void;

/**
 * Lets `ms` go by with the server saying `heartbeat` every 20 seconds on whichever socket is open,
 * as a live server does, so only the code under test closes sockets.
 */
function wait(ms: number) {
  for (let left = ms; left > 0; left -= 20_000) {
    vi.advanceTimersByTime(Math.min(left, 20_000));
    const socket = openedSockets().at(-1);
    if (socket?.isOpen && socket.readyState === 1) socket.send('heartbeat', {});
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  visibility = 'visible';
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
  client = createRealtimeClient({baseUrl: 'http://localhost:3000', auth: {kind: 'cookie'}});
});

afterEach(() => {
  stop();
  client.stop();
  vi.useRealTimers();
});

describe('keeping the connection', () => {
  it('lets it go once the tab has been hidden a while, and resumes when it’s shown', () => {
    stop = keepConnected(client);
    client.start();
    latestSocket().ready();

    setVisibility('hidden');
    wait(HIDDEN_PAUSE_MS - 20_000);
    latestSocket().send('heartbeat', {}, 'cursor-last');
    vi.advanceTimersByTime(20_000 - 1);
    expect(latestSocket().isOpen).toBe(true);
    vi.advanceTimersByTime(1);
    expect(latestSocket().closedWith).toBe(1000);
    expect(client.status).toBe('stopped');

    setVisibility('visible');
    expect(openedSockets()).toHaveLength(2);
    expect(latestSocket().url).toBe('ws://localhost:3000/api/v1/realtime?cursor=cursor-last');
  });

  it('keeps it through a short look at another tab', () => {
    stop = keepConnected(client);
    client.start();
    latestSocket().ready();

    setVisibility('hidden');
    wait(HIDDEN_PAUSE_MS / 2);
    setVisibility('visible');
    wait(HIDDEN_PAUSE_MS);

    expect(openedSockets()).toHaveLength(1);
    expect(latestSocket().isOpen).toBe(true);
  });

  it('counts a tab opened in the background as hidden', () => {
    visibility = 'hidden';
    stop = keepConnected(client);
    client.start();

    vi.advanceTimersByTime(HIDDEN_PAUSE_MS);

    expect(latestSocket().isOpen).toBe(false);
  });

  it('doesn’t start a connection that the session ended', () => {
    stop = keepConnected(client);
    client.start();
    latestSocket().serverCloses(4001);
    expect(client.status).toBe('signed-out');

    setVisibility('hidden');
    vi.advanceTimersByTime(HIDDEN_PAUSE_MS);
    setVisibility('visible');

    expect(openedSockets()).toHaveLength(1);
    expect(client.status).toBe('signed-out');
  });

  it('tries again at once when the browser is back online', () => {
    stop = keepConnected(client);
    client.start();
    latestSocket().serverCloses(1006);
    expect(client.status).toBe('reconnecting');

    window.dispatchEvent(new Event('online'));

    expect(openedSockets()).toHaveLength(2);
  });

  it('stops watching when asked', () => {
    stop = keepConnected(client);
    client.start();
    latestSocket().ready();
    stop();

    setVisibility('hidden');
    wait(HIDDEN_PAUSE_MS);

    expect(openedSockets()).toHaveLength(1);
    expect(latestSocket().isOpen).toBe(true);
  });
});
