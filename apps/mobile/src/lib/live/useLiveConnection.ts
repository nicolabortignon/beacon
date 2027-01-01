// The signed-in app's one connection to Beacon's realtime stream (Aldebaran), against React: it
// connects once someone is signed in and the server has confirmed who, with the session's bearer
// token; closes when they sign out; starts afresh (no cursor) for a new person or server; follows the
// app into the background and back (keepConnected.ts); and routes events to the screens and stores
// (routing.ts). Reconnects back off with jitter and resume from the last message (@beacon/realtime).

import { createRealtimeClient } from '@beacon/realtime';
import { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { announcementsStore } from '../announcements';
import type { ApiClient } from '../api';
import { checkSession } from '../sessionCheck';
import { OFFLINE, type LiveValue } from './context';
import { keepConnected } from './keepConnected';
import { routeLiveEvents, type LiveAnnouncements } from './routing';

/** The session's token, as the API client sends it; null without one. Only ever sent to its server. */
export function sessionToken(api: ApiClient): string | null {
  const authorization = api.authHeaders.Authorization;
  if (authorization === undefined || !authorization.startsWith('Bearer ')) return null;
  return authorization.slice('Bearer '.length);
}

/** Home's pending announcements, for the stream's `announcement.*` events (Antares's store). */
const liveAnnouncements: LiveAnnouncements = {
  invalidate: () => announcementsStore.invalidate(),
  isAcknowledging: () => announcementsStore.snapshot().acknowledging.size > 0,
};

export interface LiveConnectionOptions {
  /** The signed-in API client; null while signed out. */
  readonly api: ApiClient | null;
  /** The signed-in person, once the server has confirmed who; null until then. */
  readonly readerId: string | null;
}

/**
 * One client for each signed-in person and server, so never more than one socket of the five each
 * person may have. The token goes in an `Authorization` header (React Native's WebSocket takes
 * headers), never in the URL. If the server ends the stream for an ended session (4001), the session
 * is checked: if it has ended, the API client signs the person out; if it's fine, the stream starts
 * again, once.
 */
export function useLiveConnection({ api, readerId }: LiveConnectionOptions): LiveValue {
  const [live, setLive] = useState<LiveValue>(OFFLINE);

  useEffect(() => {
    if (api === null || readerId === null || !api.authenticated) return;
    const client = createRealtimeClient({
      baseUrl: api.baseUrl,
      auth: { kind: 'bearer', token: () => sessionToken(api) },
    });
    let isGone = false;
    let hasRetried = false;
    const stops = [
      routeLiveEvents(client, { api, readerId, announcements: liveAnnouncements }),
      keepConnected(client, AppState),
      client.onStatus((status) => {
        setLive({ client, status });
        if (status !== 'signed-out') return;
        // A 401 here signs the person out through the API client, which ends this connection.
        void checkSession(api).then((outcome) => {
          if (isGone || hasRetried || outcome.kind !== 'confirmed') return;
          hasRetried = true;
          client.start();
        });
      }),
    ];
    setLive({ client, status: client.status });
    client.start();
    return () => {
      isGone = true;
      for (const stop of stops) stop();
      client.stop();
      setLive(OFFLINE);
    };
  }, [api, readerId]);

  return live;
}
