// Whether the app is in use (Betelgeuse), against a real @beacon/realtime client over fake sockets,
// a stand-in for React Native's AppState that each test moves, and fake timers and clock: in use in
// the foreground until 5 minutes pass without a touch or a keystroke, not in use in the background.

import { CHAT_LIMITS } from '@beacon/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeRealtimeClient } from '../../test/fakeRealtime';
import type { AppStateLike } from './keepConnected';
import { createUserActivity, followPresence } from './presenceActivity';

function fakeAppState(initial = 'active') {
  const listeners = new Set<(next: string) => void>();
  const appState: AppStateLike & { currentState: string; move(next: string): void } = {
    currentState: initial,
    addEventListener: (_type, listener) => {
      listeners.add(listener);
      return { remove: () => listeners.delete(listener) };
    },
    move(next) {
      this.currentState = next;
      for (const listener of [...listeners]) listener(next);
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

function setup(initial = 'active') {
  const { client, socket } = fakeRealtimeClient();
  const appState = fakeAppState(initial);
  const activity = createUserActivity();
  const stop = followPresence(client, appState, activity);
  /** What the app said of itself on the stream, in order. */
  const said = () =>
    socket()
      .clientMessages.map((text) => JSON.parse(text) as { type: string; data: { active: boolean } })
      .filter((message) => message.type === 'presence.set')
      .map((message) => message.data.active);
  /** Time passes, the server saying `heartbeat` every 30 seconds as it does, so the socket stays. */
  const elapse = (ms: number) => {
    for (let left = ms; left > 0; left -= 30_000) {
      vi.advanceTimersByTime(Math.min(30_000, left));
      socket().send('heartbeat', {});
    }
  };
  return { client, socket, appState, activity, stop, said, elapse };
}

describe('followPresence', () => {
  it('says the app is in use when it starts in the foreground', () => {
    const { said } = setup();
    expect(said()).toEqual([true]);
  });

  it('says nothing when it starts in the background', () => {
    const { said } = setup('background');
    expect(said()).toEqual([]);
  });

  it('is not in use in the background, and in use again in the foreground', () => {
    const { appState, said } = setup();
    appState.move('background');
    appState.move('active');
    expect(said()).toEqual([true, false, true]);
  });

  it('changes nothing behind the app switcher or a system alert', () => {
    const { appState, said } = setup();
    appState.move('inactive');
    appState.move('active');
    expect(said()).toEqual([true]);
  });

  it('is not in use after 5 minutes without input, and in use again at the next touch', () => {
    const { activity, said, elapse } = setup();
    elapse(CHAT_LIMITS.presenceIdleMs - 1);
    expect(said()).toEqual([true]);
    elapse(1);
    expect(said()).toEqual([true, false]);
    activity.note();
    expect(said()).toEqual([true, false, true]);
  });

  it('counts 5 minutes from the last input', () => {
    const { activity, said, elapse } = setup();
    elapse(4 * 60_000);
    activity.note();
    elapse(4 * 60_000);
    expect(said()).toEqual([true]);
    elapse(60_000);
    expect(said()).toEqual([true, false]);
  });

  it('starts the 5 minutes again when the app comes back to the foreground', () => {
    const { appState, said, elapse } = setup();
    elapse(4 * 60_000);
    appState.move('background');
    elapse(10 * 60_000);
    appState.move('active');
    elapse(4 * 60_000);
    expect(said()).toEqual([true, false, true]);
  });

  it('takes no notice of input in the background', () => {
    const { appState, activity, said } = setup();
    appState.move('background');
    activity.note();
    expect(said()).toEqual([true, false]);
  });

  it('says it again after a reconnect, as @beacon/realtime remembers it', () => {
    const { socket, said } = setup();
    socket().serverCloses(1006);
    vi.advanceTimersByTime(1000);
    socket().ready();
    expect(said()).toEqual([true]);
  });

  it('stops following the app, and its input, when it stops', () => {
    const { appState, activity, stop, said, elapse } = setup();
    stop();
    elapse(CHAT_LIMITS.presenceIdleMs);
    appState.move('background');
    activity.note();
    expect(said()).toEqual([true]);
  });
});

describe('createUserActivity', () => {
  it('tells each listener of input until it unsubscribes', () => {
    const activity = createUserActivity();
    const heard = vi.fn();
    const stop = activity.subscribe(heard);
    activity.note();
    stop();
    activity.note();
    expect(heard).toHaveBeenCalledTimes(1);
  });
});
