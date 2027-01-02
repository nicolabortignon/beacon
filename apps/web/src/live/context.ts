import type {
  EventHandler,
  RealtimeClient,
  RealtimeEventType,
  RealtimeStatus
} from '@beacon/realtime';
import {createContext, useContext, useEffect, useLayoutEffect, useRef} from 'react';
import type {PresenceStore} from '../chat/presence';
import type {TypingStore} from '../chat/typing';

/**
 * How often the checks that the realtime stream stands in for (new posts, comments, unread counts)
 * still run while it's live: a fallback in case an event goes missing. Every minute otherwise.
 */
export const LIVE_FALLBACK_POLL_MS = 5 * 60_000;

export interface LiveValue {
  /** The signed-in tab's connection to the stream; null outside the app frame. */
  client: RealtimeClient | null;
  status: RealtimeStatus;
  /** Who is typing in each conversation, from the stream (Betelgeuse); null outside the frame. */
  typing: TypingStore | null;
  /** Colleagues' presence, and whom the tab watches (Betelgeuse); null outside the frame. */
  presence: PresenceStore | null;
}

export const LiveContext = createContext<LiveValue>({
  client: null,
  status: 'idle',
  typing: null,
  presence: null
});

/** Where the connection to the realtime stream is: `open` means live. */
export function useLiveStatus(): RealtimeStatus {
  return useContext(LiveContext).status;
}

/** Whether the realtime stream is live, so changes arrive as they happen. */
export function useIsLive(): boolean {
  return useLiveStatus() === 'open';
}

/**
 * The interval for a check the realtime stream stands in for: `ms` while it isn't live, and at
 * least LIVE_FALLBACK_POLL_MS while it is. Pass the result as a query's `refetchInterval`.
 */
export function useLivePollInterval(ms: number): number {
  return useIsLive() ? Math.max(ms, LIVE_FALLBACK_POLL_MS) : ms;
}

/**
 * Calls `handler` with each realtime event of `type` while the component is mounted, e.g.
 * `useLiveEvent('announcement.published', () => refetchPending())`. The handler may change from
 * render to render; the latest is called. Events carry IDs and counts only: refetch the details.
 */
export function useLiveEvent<K extends RealtimeEventType>(type: K, handler: EventHandler<K>): void {
  const {client} = useContext(LiveContext);
  const latest = useRef(handler);
  useLayoutEffect(() => {
    latest.current = handler;
  });
  useEffect(
    () => client?.on(type, (data, message) => latest.current(data, message)),
    [client, type]
  );
}

/**
 * Calls `handler` when the stream can't replay what the tab missed while disconnected (`resync`):
 * refetch whatever the component shows that events would have changed. Feeds, posts, comments,
 * notifications and groups are refetched already (see live/routing.ts).
 */
export function useLiveResync(handler: () => void): void {
  const {client} = useContext(LiveContext);
  const latest = useRef(handler);
  useLayoutEffect(() => {
    latest.current = handler;
  });
  useEffect(() => client?.onResync(() => latest.current()), [client]);
}
