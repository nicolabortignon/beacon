// The signed-in app's one connection to Beacon's realtime stream (Aldebaran), against React: it
// connects once someone is signed in and the server has confirmed who, with the session's bearer
// token; closes when they sign out; starts afresh (no cursor) for a new person or server; follows the
// app into the background and back (keepConnected.ts); and routes events to the screens and stores
// (routing.ts). Reconnects back off with jitter and resume from the last message (@beacon/realtime).
// Presence (Betelgeuse): it says whether the app is in use (presenceActivity.ts) and watches whom the
// screens show (../chat/presence.ts); @beacon/realtime says both again after every reconnect.

import { createRealtimeClient } from '@beacon/realtime';
import { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { announcementsStore } from '../announcements';
import type { ApiClient } from '../api';
import { routePresence } from '../chat/presence';
import { routeChatEvents } from '../chat/routing';
import { checkSession } from '../sessionCheck';
import { OFFLINE, type LiveValue } from './context';
import { keepConnected } from './keepConnected';
import { followPresence, userActivity } from './presenceActivity';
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
 * again, once each time the app comes to the foreground.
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
    // After the server ends the stream for an ended session (4001), the session is checked once each
    // time the app is in the foreground; a fine one starts the stream again, but not in the background.
    let checkedThisForeground = false;
    let startInForeground = false;
    const checkThenStart = () => {
      if (checkedThisForeground) return;
      checkedThisForeground = true;
      // A 401 here signs the person out through the API client, which ends this connection.
      void checkSession(api).then((outcome) => {
        if (isGone || outcome.kind !== 'confirmed' || client.status !== 'signed-out') return;
        if (AppState.currentState === 'background') startInForeground = true;
        else client.start();
      });
    };
    const foreground = AppState.addEventListener('change', (next) => {
      if (next !== 'active') return;
      checkedThisForeground = false;
      if (client.status !== 'signed-out') return;
      if (startInForeground) {
        startInForeground = false;
        client.start();
      } else checkThenStart();
    });
    const stops = [
      routeLiveEvents(client, { api, readerId, announcements: liveAnnouncements }),
      // Chat (Avior): conversations, open threads and the Chat tab's count.
      routeChatEvents(client, { api, readerId }),
      // Presence (Betelgeuse): who is active of the people on screen, and whether this app is in use.
      routePresence(client, { readerId }),
      followPresence(client, AppState, userActivity),
      keepConnected(client, AppState),
      () => foreground.remove(),
      client.onStatus((status) => {
        setLive({ client, status });
        if (status === 'signed-out') checkThenStart();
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
