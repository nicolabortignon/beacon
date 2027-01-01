import {createRealtimeClient} from '@beacon/realtime';
import {useQueryClient} from '@tanstack/react-query';
import {type ReactNode, useEffect, useState} from 'react';
import {sessionQueryKey, useCurrentUser} from '../lib/session';
import {LiveContext, type LiveValue} from './context';
import {keepConnected} from './keepConnected';
import {routeLiveEvents} from './routing';

const OFFLINE: LiveValue = {client: null, status: 'idle'};

/**
 * The signed-in tab's one connection to Beacon's realtime stream, for the app frame: it connects
 * when someone is signed in and closes when they sign out (the frame goes), resumes from where it
 * was after a disconnect, backing off with jitter, and pauses while the tab has been hidden a long
 * time. Events keep the query cache up to date (live/routing.ts); components below can listen too,
 * with `useLiveEvent`, and slow their own checks down while it's live, with `useLivePollInterval`.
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
    const stops = [
      routeLiveEvents(client, queryClient, {readerId}),
      keepConnected(client),
      client.onStatus(status => {
        setLive({client, status});
        // The server closed the stream because the session ended: checking the session finds
        // that out, and signs the reader out here too (see watchForSignOut in lib/session.ts).
        if (status === 'signed-out') {
          void queryClient.invalidateQueries({queryKey: sessionQueryKey});
        }
      })
    ];
    setLive({client, status: client.status});
    client.start();
    return () => {
      for (const stop of stops) stop();
      client.stop();
      setLive(OFFLINE);
    };
  }, [queryClient, readerId]);

  return <LiveContext.Provider value={live}>{children}</LiveContext.Provider>;
}
