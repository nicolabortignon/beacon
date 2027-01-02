// Whether the app is in use, for presence (Betelgeuse): `presence.set` true while it's in the
// foreground and being used, false in the background or after CHAT_LIMITS.presenceIdleMs (5 minutes)
// without a touch or a keystroke. @beacon/realtime remembers it and says it again after every
// reconnect, and sends only changes. The root view notes touches, and the chat composer typing, in
// `userActivity`. Pure apart from the injected client, AppState and timers, so it can be unit-tested.

import { CHAT_LIMITS } from '@beacon/core';
import type { RealtimeClient } from '@beacon/realtime';
import type { AppStateLike } from './keepConnected';

/** Input from the person: a touch anywhere, or typing. */
export interface UserActivity {
  note(): void;
  /** Returns the function that unsubscribes. */
  subscribe(listener: () => void): () => void;
}

export function createUserActivity(): UserActivity {
  const listeners = new Set<() => void>();
  return {
    note() {
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** The app's one: the root view and the chat composer note input here. */
export const userActivity: UserActivity = createUserActivity();

/**
 * Follows the app into the background and back, and its input, telling `client` whether it's in use.
 * Coming to the foreground counts as input. Time behind the app switcher or a system alert
 * (`inactive`) changes nothing, as for the connection (keepConnected.ts): the server's 30-second grace
 * would hide it anyway. Returns a function that stops following.
 */
export function followPresence(
  client: Pick<RealtimeClient, 'setPresence'>,
  appState: AppStateLike,
  activity: UserActivity,
  { idleMs = CHAT_LIMITS.presenceIdleMs, now = Date.now }: { idleMs?: number; now?: () => number } = {},
): () => void {
  let inForeground = appState.currentState !== 'background';
  let lastInput = now();
  let idle = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const say = () => client.setPresence(inForeground && !idle);

  // One timer, checked when it fires rather than moved at every touch.
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(checkIdle, Math.max(0, lastInput + idleMs - now()));
  };
  const checkIdle = () => {
    timer = undefined;
    if (!inForeground) return;
    if (now() - lastInput < idleMs) {
      arm();
      return;
    }
    idle = true;
    say();
  };

  const input = () => {
    if (!inForeground) return;
    lastInput = now();
    if (timer === undefined) arm();
    if (!idle) return;
    idle = false;
    say();
  };

  const subscription = appState.addEventListener('change', (next) => {
    if (next === 'background') {
      if (!inForeground) return;
      inForeground = false;
      clearTimeout(timer);
      timer = undefined;
      say();
    } else if (next === 'active') {
      const wasAway = !inForeground || idle;
      inForeground = true;
      idle = false;
      lastInput = now();
      arm();
      if (wasAway) say();
    }
  });
  const stopActivity = activity.subscribe(input);

  if (inForeground) {
    arm();
    say();
  }

  return () => {
    clearTimeout(timer);
    subscription.remove();
    stopActivity();
  };
}
