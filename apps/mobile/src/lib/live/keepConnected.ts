// The app's connection to the realtime stream across the app's life: it lets the connection go a
// short while after the app goes to the background, and takes it up again, from its cursor, when the
// app comes back. The mobile counterpart of the web app's hidden-tab pause (apps/web/src/live/
// keepConnected.ts). Pure apart from the injected client and AppState, so it can be unit-tested.

import type { RealtimeClient } from '@beacon/realtime';

/**
 * How long the app may be in the background before its connection goes. Each person may have five
 * sockets (browser tabs and a phone), so a phone in a pocket doesn't keep one; and iOS suspends apps
 * soon after they leave the screen anyway. Within the server's ten-minute resume window the stream
 * replays what was missed when the app comes back; after it, `resync` has everything on screen
 * looked at again.
 */
export const BACKGROUND_PAUSE_MS = 30_000;

/** The part of React Native's AppState this uses. */
export interface AppStateLike {
  readonly currentState?: string | null;
  addEventListener(type: 'change', listener: (next: string) => void): { remove(): void };
}

const isRunning = (client: RealtimeClient) => client.status === 'connecting' || client.status === 'open' || client.status === 'reconnecting';

/**
 * Looks after `client` as the app moves between the foreground and the background: paused after
 * BACKGROUND_PAUSE_MS in the background, resumed in the foreground. If the system kept the app
 * suspended past the pause (the timer couldn't run), the socket may be dead without knowing it, so
 * a new one starts from the cursor. A connection waiting to try again tries at once. Time behind
 * the app switcher or a system alert (`inactive`) changes nothing. Returns a function that stops
 * watching.
 */
export function keepConnected(
  client: RealtimeClient,
  appState: AppStateLike,
  { pauseMs = BACKGROUND_PAUSE_MS, now = Date.now }: { pauseMs?: number; now?: () => number } = {},
): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let paused = false;
  let backgroundSince: number | null = null;

  const toBackground = () => {
    if (backgroundSince !== null) return;
    backgroundSince = now();
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      // A connection the session ended (or that was stopped) stays as it is.
      if (!isRunning(client)) return;
      paused = true;
      client.stop();
    }, pauseMs);
  };

  const toForeground = () => {
    const since = backgroundSince;
    backgroundSince = null;
    clearTimeout(timer);
    timer = undefined;
    if (paused) {
      paused = false;
      client.start();
      return;
    }
    if (!isRunning(client)) return;
    if (since !== null && now() - since >= pauseMs) {
      client.stop();
      client.start();
      return;
    }
    if (client.status === 'reconnecting') client.reconnectNow();
  };

  const subscription = appState.addEventListener('change', (next) => {
    if (next === 'background') toBackground();
    else if (next === 'active') toForeground();
  });
  if (appState.currentState === 'background') toBackground();

  return () => {
    clearTimeout(timer);
    subscription.remove();
  };
}
