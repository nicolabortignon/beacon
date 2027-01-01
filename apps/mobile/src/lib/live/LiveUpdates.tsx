// Live updates on mobile (Alkaid): the signed-in app's connection to Beacon's realtime stream, for
// every screen below it. See useLiveConnection.ts (the connection), routing.ts (what events change)
// and context.ts (what screens use of it).

import type { ReactNode } from 'react';
import { useSession } from '../session';
import { LiveContext } from './context';
import { useLiveConnection } from './useLiveConnection';

/**
 * Mount once, inside the session and around every screen: it connects while someone is signed in and
 * the server has confirmed who, and shows nothing. While the stream isn't live, the app's checks every
 * minute carry on as before.
 */
export function LiveUpdates({ children }: { children: ReactNode }) {
  const { api, user, signedIn } = useSession();
  const live = useLiveConnection({ api: signedIn ? api : null, readerId: signedIn ? (user?.id ?? null) : null });
  return <LiveContext.Provider value={live}>{children}</LiveContext.Provider>;
}
