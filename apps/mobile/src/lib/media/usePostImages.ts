// A post's images as its card shows them (Mirfak): the images its body places are drawn where it
// places them (components/media/PlacedImage.tsx), the rest in the grid below, and one viewer serves
// both, paging through the placed images in body order, then the grid's (`placedImages` from
// @beacon/core, which web uses too, so both agree on the order). A post without image blocks has
// every image in the grid, as before.

import { placedImages, type Attachment, type Block } from '@beacon/core';
import { useCallback, useMemo, useState } from 'react';

export interface PostImages {
  /** The grid's images: the post's images its body doesn't place, in display order. */
  readonly grid: readonly Attachment[];
  /** What the viewer pages through: the placed images in body order, then the grid's. */
  readonly viewerImages: readonly Attachment[];
  /** The post's image an image block places, or undefined when it isn't one (its alt text shows instead). */
  readonly placedImage: (attachmentId: string) => Attachment | undefined;
  /** The image the viewer is open on, in `viewerImages`, or null while it's closed. */
  readonly viewerIndex: number | null;
  /** Opens the viewer on an image the body places. */
  readonly openPlaced: (attachmentId: string) => void;
  /** Opens the viewer on the grid's image at `index`. */
  readonly openGrid: (index: number) => void;
  readonly closeViewer: () => void;
}

/**
 * Keep `blocks` and `attachments` stable (memoised): `placedImage`, `openPlaced` and `viewerImages`
 * stay the same until they change, so the body doesn't redraw as the viewer opens and closes.
 */
export function usePostImages(blocks: readonly Block[], attachments: readonly Attachment[]): PostImages {
  const { placed, grid } = useMemo(() => placedImages(blocks, attachments), [blocks, attachments]);
  const viewerImages = useMemo(() => [...placed, ...grid], [placed, grid]);
  const placedById = useMemo(() => new Map(placed.map((image) => [image.id, image])), [placed]);
  const placedImage = useCallback((attachmentId: string) => placedById.get(attachmentId), [placedById]);

  // The open image by ID: if the post changes meanwhile and it's gone, the viewer closes.
  const [openId, setOpenId] = useState<string | null>(null);
  const openPlaced = useCallback(
    (attachmentId: string) => {
      if (placedById.has(attachmentId)) setOpenId(attachmentId);
    },
    [placedById],
  );
  const openGrid = useCallback(
    (index: number) => {
      const image = grid[index];
      if (image !== undefined) setOpenId(image.id);
    },
    [grid],
  );
  const closeViewer = useCallback(() => setOpenId(null), []);

  const found = openId === null ? -1 : viewerImages.findIndex((image) => image.id === openId);
  // Forgotten too, so it doesn't open again should the image come back.
  if (openId !== null && found === -1) setOpenId(null);
  return { grid, viewerImages, placedImage, viewerIndex: found === -1 ? null : found, openPlaced, openGrid, closeViewer };
}
