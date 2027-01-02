import {CHAT_LIMITS} from '@beacon/core';
import type {RealtimeClient} from '@beacon/realtime';

/** What counts as using the page: any of these, anywhere in it. */
const INPUT_EVENTS = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'] as const;

// Seen on the way down (capture), so a handler that stops an event can't hide it, and passive, so
// it never holds up scrolling.
const LISTENING = {capture: true, passive: true} as const;

/**
 * Tells the realtime stream whether this tab is in use (Betelgeuse's presence): in use while it's
 * shown and has had input (a key, the pointer, a touch, the wheel) within `idleMs` (5 minutes);
 * not in use while it's hidden, or after that long without input. It starts in use when shown
 * (the page was just opened or signed in to). The realtime client remembers the last word and
 * says it again after every reconnect, and sends only changes. Returns a function that stops.
 */
export function keepPresence(
  client: RealtimeClient,
  {idleMs = CHAT_LIMITS.presenceIdleMs}: {idleMs?: number} = {}
): () => void {
  let lastInput = Date.now();
  let idleTimer: ReturnType<typeof setTimeout> | undefined;

  const isShown = () => document.visibilityState === 'visible';

  /** Checks for idleness when `idleMs` has passed since the last input, not on every input. */
  const armIdleTimer = () => {
    if (idleTimer !== undefined) return;
    idleTimer = setTimeout(
      () => {
        idleTimer = undefined;
        if (!isShown()) return;
        if (Date.now() - lastInput >= idleMs) client.setPresence(false);
        else armIdleTimer();
      },
      Math.max(0, lastInput + idleMs - Date.now())
    );
  };

  const inUse = () => {
    client.setPresence(true);
    armIdleTimer();
  };

  const onInput = () => {
    lastInput = Date.now();
    if (isShown()) inUse();
  };

  const onVisibilityChange = () => {
    if (isShown()) {
      // Coming back to the tab is using it.
      lastInput = Date.now();
      inUse();
      return;
    }
    clearTimeout(idleTimer);
    idleTimer = undefined;
    client.setPresence(false);
  };

  for (const type of INPUT_EVENTS) window.addEventListener(type, onInput, LISTENING);
  document.addEventListener('visibilitychange', onVisibilityChange);
  if (isShown()) inUse();
  else client.setPresence(false);

  return () => {
    clearTimeout(idleTimer);
    idleTimer = undefined;
    for (const type of INPUT_EVENTS) window.removeEventListener(type, onInput, LISTENING);
    document.removeEventListener('visibilitychange', onVisibilityChange);
  };
}
