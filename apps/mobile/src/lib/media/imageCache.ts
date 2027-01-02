// Where expo-image keeps the pictures it loads. Post media is the same for everyone who can see the
// post and never changes, so it's kept on disk too, as expo-image does by default. Chat attachments
// are served `private, no-cache`, only to members whose history includes their message: they're kept
// in memory only, so none is left on the device's disk once its message is deleted or the reader
// leaves (the Bellatrix plan). What they hold in memory stays modest: chat's viewer shows `large`
// (up to 1,600 px, about 8 MB decoded) rather than `full` (up to 4,096 px, about 50 MB), and the
// conversation screen empties the memory cache when it closes (chatImageMemory.ts). Pure, so it runs
// in Node tests.

import type { Attachment } from '@beacon/core';
import type { AttachmentTarget } from '../attachments/state';
import type { MediaRequest } from './urls';

/** expo-image's `cachePolicy`, of the two Beacon uses. */
export type ImageCachePolicy = 'disk' | 'memory';

/** Chat images in memory only; everything else on disk too (expo-image's default). */
export function imageCachePolicy(memoryOnly: boolean): ImageCachePolicy {
  return memoryOnly ? 'memory' : 'disk';
}

/**
 * The composer's tiles. A chat message's picked photos are kept in memory only, like chat images, so
 * expo-image writes no copy of the sender's photo to its disk cache; a post's as before.
 */
export function composerTileCachePolicy(target: AttachmentTarget): ImageCachePolicy {
  return imageCachePolicy(target === 'message');
}

/**
 * What the viewer shows while an image loads: for a post image's `full`, its `large` variant (usually
 * loaded already, in the grid), or else its ThumbHash. For a memory-only image only the ThumbHash, which is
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

/**
 * The variant the viewer shows. A post image's `full`, as posts always have. A chat image's `large`
 * (the plan's "`large` in a viewer"), usually in memory already from the grid, so a 4,096 px decode
 * isn't held in the memory-only cache; `full` without a `large`, or for an animated GIF, whose
 * `large` is its first frame and wouldn't play.
 */
export function viewerImagePath(image: Pick<Attachment, 'urls' | 'animated'>, memoryOnly: boolean): string {
  if (!memoryOnly || image.animated) return image.urls.full;
  return image.urls.large ?? image.urls.full;
}
