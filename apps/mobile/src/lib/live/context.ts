// What screens and hooks use of the app's connection to the realtime stream (LiveUpdates.tsx): its
// status, the interval for the checks it stands in for, and its signals (signals.ts).

import type { RealtimeClient, RealtimeStatus } from '@beacon/realtime';
import { createContext, useContext, useEffect, useRef } from 'react';
import { liveSignals, type LiveSignal, type LiveSignals } from './signals';

/**
 * How often the checks that the realtime stream stands in for (new posts, comments, unread counts,
 * pending announcements) still run while it's live: a fallback in case an event goes missing. Every
 * minute otherwise. The same as the web app's.
 */
export const LIVE_FALLBACK_POLL_MS = 5 * 60_000;

/**
 * After `resync`, what began fetching this recently isn't fetched again: coming back to the
 * foreground checks at once, and the stream, reconnecting, resyncs a moment later.
 */
export const RESYNC_FRESH_MS = 5_000;

export interface LiveValue {
  /** The signed-in app's connection to the stream; null while signed out. */
  readonly client: RealtimeClient | null;
  readonly status: RealtimeStatus;
}

export const OFFLINE: LiveValue = { client: null, status: 'idle' };

export const LiveContext = createContext<LiveValue>(OFFLINE);

/** Where the connection to the realtime stream is: `open` means live. */
export function useLiveStatus(): RealtimeStatus {
  return useContext(LiveContext).status;
}

/** Whether the realtime stream is live, so changes arrive as they happen. */
export function useIsLive(): boolean {
  return useLiveStatus() === 'open';
}

/**
 * The interval for a check the realtime stream stands in for: `ms` while it isn't live, and at least
 * LIVE_FALLBACK_POLL_MS while it is.
 */
export function useLivePollInterval(ms: number): number {
  return useIsLive() ? Math.max(ms, LIVE_FALLBACK_POLL_MS) : ms;
}

/**
 * Calls `handler` with each live signal while the component is mounted. The handler may change from
 * render to render; the latest is called.
 */
export function useLiveSignal(handler: (signal: LiveSignal) => void, signals: LiveSignals = liveSignals): void {
  const latest = useRef(handler);
  useEffect(() => {
    latest.current = handler;
  });
  useEffect(() => signals.subscribe((signal) => latest.current(signal)), [signals]);
}
