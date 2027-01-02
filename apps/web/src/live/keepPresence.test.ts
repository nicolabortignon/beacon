import {CHAT_LIMITS} from '@beacon/core';
import {createRealtimeClient, type RealtimeClient} from '@beacon/realtime';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {latestSocket} from '../test/fakeWebSocket';
import {keepPresence} from './keepPresence';

let visibility: DocumentVisibilityState = 'visible';

function setVisibility(state: DocumentVisibilityState) {
  visibility = state;
  document.dispatchEvent(new Event('visibilitychange'));
}

let client: RealtimeClient;
let stop: () => void = () => {};

/** What the tab said about being in use on the current socket, oldest first. */
const said = () =>
  latestSocket()
    .sentMessages.filter(message => message.type === 'presence.set')
    .map(message => (message.data as {active: boolean}).active);

/** Lets `ms` go by with the server saying `heartbeat` on the way, so the socket stays up. */
function wait(ms: number) {
  for (let left = ms; left > 0; left -= 20_000) {
    vi.advanceTimersByTime(Math.min(left, 20_000));
    latestSocket().send('heartbeat', {});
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

function start() {
  stop = keepPresence(client);
  client.start();
  latestSocket().ready();
}

describe('saying whether the tab is in use', () => {
  it('is in use while the tab is shown, and not while it’s hidden', () => {
    start();
    expect(said()).toEqual([true]);

    setVisibility('hidden');
    expect(said()).toEqual([true, false]);

    setVisibility('visible');
    expect(said()).toEqual([true, false, true]);
  });

  it('starts not in use in a tab opened in the background', () => {
    visibility = 'hidden';
    start();
    // A fresh socket is not in use already: nothing to say.
    expect(said()).toEqual([]);
  });

  it('stops being in use after five minutes without input, and is in use again on the next', () => {
    start();
    wait(CHAT_LIMITS.presenceIdleMs - 60_000);
    document.dispatchEvent(new KeyboardEvent('keydown', {key: 'a'}));
    wait(CHAT_LIMITS.presenceIdleMs - 1);
    expect(said()).toEqual([true]);

    wait(1);
    expect(said()).toEqual([true, false]);

    window.dispatchEvent(new Event('pointermove'));
    expect(said()).toEqual([true, false, true]);
  });

  it('counts pointer, touch and wheel input as use', () => {
    start();
    for (const type of ['pointerdown', 'wheel', 'touchstart']) {
      wait(CHAT_LIMITS.presenceIdleMs);
      expect(said().at(-1)).toBe(false);
      window.dispatchEvent(new Event(type));
      expect(said().at(-1)).toBe(true);
    }
  });

  it('stops watching the tab when stopped', () => {
    start();
    stop();
    setVisibility('hidden');
    expect(said()).toEqual([true]);
  });
});
