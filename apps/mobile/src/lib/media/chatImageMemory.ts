// Chat images are kept in memory only (imageCache.ts), and that memory is emptied when the
// conversation screen that showed them closes, or at once when the reader is removed from it, so
// they can't be shown again from memory once the reader has left. expo-image can't forget only some
// images: `Image.clearMemoryCache()` empties its whole memory cache, post images included. That's
// the least-bad option: post images are on disk too, so they come back from there without a
// request, and pictures on screen keep what they're drawing. (`Image.configureCache` caps the memory
// cache, but only on iOS and for every image alike, so it isn't used.)

import type { Attachment } from '@beacon/core';
import { Image } from 'expo-image';
import { useEffect, useRef } from 'react';

/** Whether any of the thread's messages has an image (files aren't kept by expo-image). */
export function showsImages(attachments: ReadonlyMap<string, readonly Attachment[]>): boolean {
  for (const list of attachments.values()) if (list.some((attachment) => attachment.kind === 'image')) return true;
  return false;
}

function clearMemory(): void {
  void Image.clearMemoryCache().catch(() => undefined);
}

/**
 * For the conversation screen: once it has shown chat images (`showing`), empties expo-image's
 * memory cache when it closes, or as soon as `removed` (the reader is no longer in it, and the
 * thread has stopped showing its attachments).
 */
export function useChatImageMemory(showing: boolean, removed: boolean): void {
  const shown = useRef(false);

  useEffect(() => {
    if (showing) shown.current = true;
  }, [showing]);

  useEffect(() => {
    if (!removed || !shown.current) return;
    shown.current = false;
    clearMemory();
  }, [removed]);

  useEffect(
    () => () => {
      if (shown.current) clearMemory();
    },
    [],
  );
}
