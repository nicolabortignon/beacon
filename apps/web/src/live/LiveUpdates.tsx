import {createRealtimeClient} from '@beacon/realtime';
import {useQueryClient} from '@tanstack/react-query';
import {type ReactNode, useEffect, useState} from 'react';
import {routeChatEvents} from '../chat/liveChat';
import {sessionQuery, useCurrentUser} from '../lib/session';
import {LiveContext, type LiveValue} from './context';
import {keepConnected} from './keepConnected';
import {routeLiveEvents} from './routing';

const OFFLINE: LiveValue = {client: null, status: 'idle'};

/**
 * The signed-in tab's one connection to Beacon's realtime stream, for the app frame: it connects
 * when someone is signed in and closes when they sign out (the frame goes), resumes from where it
 * was after a disconnect, backing off with jitter, and pauses while the tab has been hidden a long
 * time. A new person signed in means a new connection, from the start. Events keep the query
 * cache up to date (live/routing.ts, and chat/liveChat.ts for chat); components below can listen
 * too, with `useLiveEvent`, and slow their own checks down while it's live, with
 * `useLivePollInterval`.
 *
 * The stream is on the page's own server (same origin, with the session cookie), so nothing goes
 * to anyone else. It shows nothing: while it isn't live, the checks every minute carry on as
 * before.
 */
export function LiveUpdates({children}: {children: ReactNode}) {
  const queryClient = useQueryClient();
  const readerId = useCurrentUser()?.id;
  const [live, setLive] = useState<LiveValue>(OFFLINE);

  useEffect(() => {
    if (readerId === undefined) return;
    const client = createRealtimeClient({
      baseUrl: window.location.origin,
      auth: {kind: 'cookie'}
    });
    let isGone = false;
    let hasRetried = false;
    const stops = [
      routeLiveEvents(client, queryClient, {readerId}),
      routeChatEvents(client, queryClient, {readerId}),
      keepConnected(client),
      client.onStatus(status => {
        setLive({client, status});
        if (status !== 'signed-out') return;
        // The server closed the stream because the session ended: checking the session finds
        // that out, and signs the reader out here too (see watchForSignOut in lib/session.ts).
        // If the session is fine after all, the stream starts again, once.
        void queryClient.fetchQuery({...sessionQuery, staleTime: 0}).then(
          () => {
            if (isGone || hasRetried) return;
            hasRetried = true;
            client.start();
          },
          () => {}
        );
      })
    ];
    setLive({client, status: client.status});
    client.start();
    return () => {
      isGone = true;
      for (const stop of stops) stop();
      client.stop();
      setLive(OFFLINE);
    };
  }, [queryClient, readerId]);

  return <LiveContext.Provider value={live}>{children}</LiveContext.Provider>;
}
