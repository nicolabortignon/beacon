// Presence for screens (Betelgeuse), against React: who is active now (presence.ts's store, which the
// stream fills), and the people a screen shows, watched while it's focused (so a list under an open
// conversation lets go of its people, and the conversation's come first).

import { useIsFocused } from 'expo-router';
import { useEffect, useSyncExternalStore } from 'react';
import { presenceStore, presenceWatch, type PresenceStore, type PresenceWatch } from './presence';

/** The people active now, of those watched: the same set while nothing changes. */
export function useActivePeople(store: PresenceStore = presenceStore): ReadonlySet<string> {
  return useSyncExternalStore(store.subscribe, store.active, store.active);
}

/**
 * Watches `userIds` (the people the screen shows, in the order it shows them) as `source` while the
 * screen is focused. The reader is left out, and the set cut to 50, when it goes on the stream.
 */
export function usePresenceWatch(source: string, userIds: readonly string[], watch: PresenceWatch = presenceWatch): void {
  const focused = useIsFocused();
  const key = userIds.join(',');
  useEffect(() => {
    if (focused) watch.set(source, key === '' ? [] : key.split(','));
    else watch.release(source);
  }, [watch, source, focused, key]);
  useEffect(() => () => watch.release(source), [watch, source]);
}
