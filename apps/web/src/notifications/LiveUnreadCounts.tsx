import {useQuery} from '@tanstack/react-query';
import type {ReactNode} from 'react';
import {UNREAD_COUNTS_REFRESH_MS, unreadCountsQuery} from '../lib/notifications';
import {useLivePollInterval} from '../live';
import {UnreadCountsProvider, useUnreadCounts} from '../ui/unread';

/**
 * Gives the app frame the signed-in person's unread counts from the server, for the header bell,
 * the side navigation and the tab bar. They're checked every minute while the page is visible and
 * when the window regains focus, and marking read writes the counts the server answers with (see
 * lib/notifications.ts). While the realtime stream is live, a new notification has them checked at
 * once (live/routing.ts), and the regular check slows to a fallback every five minutes.
 *
 * Until the server's counts arrive (or if they can't be loaded), the counts from further up stand:
 * none, or those a test gives the whole app.
 */
export function LiveUnreadCounts({children}: {children: ReactNode}) {
  const fromAbove = useUnreadCounts();
  const refetchInterval = useLivePollInterval(UNREAD_COUNTS_REFRESH_MS);
  const {data} = useQuery({...unreadCountsQuery, refetchInterval});
  return <UnreadCountsProvider value={data ?? fromAbove}>{children}</UnreadCountsProvider>;
}
