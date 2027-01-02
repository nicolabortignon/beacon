// Where expo-image keeps the pictures it loads. Post media is the same for everyone who can see the
// post and never changes, so it's kept on disk too, as expo-image does by default. Chat attachments
// are served `private, no-cache`, only to members whose history includes their message: they're kept
// in memory only, so none is left on the device's disk once its message is deleted or the reader
// leaves (the Bellatrix plan). Pure, so it runs in Node tests.

import type { MediaRequest } from './urls';

/** expo-image's `cachePolicy`, of the two Beacon uses. */
export type ImageCachePolicy = 'disk' | 'memory';

/** Chat images in memory only; everything else on disk too (expo-image's default). */
export function imageCachePolicy(memoryOnly: boolean): ImageCachePolicy {
  return memoryOnly ? 'memory' : 'disk';
}

/**
 * What the viewer shows while an image's `full` variant loads: its `large` variant (usually loaded
 * already, in the grid), or else its ThumbHash. For a memory-only image only the ThumbHash, which is
 * drawn on the device: expo-image keeps a placeholder it loads from an address in its disk cache,
 * whatever the image's own policy.
 */
export function viewerPlaceholder(
  large: MediaRequest | null,
  thumbhash: string | null,
  memoryOnly: boolean,
): MediaRequest | { readonly thumbhash: string } | undefined {
  if (!memoryOnly && large !== null) return large;
  return thumbhash !== null ? { thumbhash } : undefined;
}
