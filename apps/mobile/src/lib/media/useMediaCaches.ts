// Clearing people's media from the device, run by the session provider. Besides the files in
// caches.ts, expo-image keeps the images people have seen, in memory and on disk (the server marks
// media immutable), so those caches are emptied too whenever the app is signed out: signing out,
// a token the server rejected, or connecting to another server.

import { Image } from 'expo-image';
import { useEffect } from 'react';
import { deleteMediaFiles, sweepMediaFiles } from './caches';

/** Deletes every download and upload copy, and empties expo-image's caches. */
export async function clearMediaCaches(): Promise<void> {
  deleteMediaFiles();
  await Promise.allSettled([Image.clearDiskCache(), Image.clearMemoryCache()]);
}

/** Sweeps leftovers at launch, and clears everything each time `signedOut` becomes true. */
export function useMediaCaches(signedOut: boolean): void {
  useEffect(() => {
    sweepMediaFiles(Date.now());
  }, []);

  useEffect(() => {
    if (signedOut) void clearMediaCaches();
  }, [signedOut]);
}
