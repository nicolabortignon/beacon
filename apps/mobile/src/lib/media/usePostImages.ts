// A post's images as its card shows them (Mirfak): the images its body places are drawn where it
// places them (components/media/PlacedImage.tsx), the rest in the grid below, and one viewer serves
// both, paging through the placed images in body order, then the grid's (`placedImages` from
// @beacon/core, which web uses too, so both agree on the order). A post without image blocks has
// every image in the grid, as before.

import { placedImages, type Attachment, type Block, type ImageBlock } from '@beacon/core';
import { useCallback, useMemo, useState } from 'react';

export interface PostImages {
  /** The grid's images: the post's images its body doesn't place, in display order. */
  readonly grid: readonly Attachment[];
  /** What the viewer pages through: the placed images in body order, then the grid's. */
  readonly viewerImages: readonly Attachment[];
  /** The post's image an image block places, or undefined when it isn't one (its alt text shows instead). */
  readonly placedImage: (attachmentId: string) => Attachment | undefined;
  /**
   * Whether `block` is where its image shows: an image is placed once, at its first block (the
   * server refuses a second; an old post may hold one, which shows its alt text), as on the web.
   */
  readonly isFirstPlacement: (block: ImageBlock) => boolean;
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
  const placedById = useMemo(() => new Map(placed.map((image) => [image.id, image])), [placed]);
  const firstBlocks = useMemo(() => firstPlacements(blocks, placedById), [blocks, placedById]);
  // The viewer names a placed image as the body does: by its block's alt text, when it has one.
  const viewerImages = useMemo(() => {
    const alts = new Map([...firstBlocks].map((block) => [block.attachmentId, block.alt]));
    const named = placed.map((image) => {
      const alt = alts.get(image.id) ?? '';
      return alt === '' || alt === image.altText ? image : { ...image, altText: alt };
    });
    return [...named, ...grid];
  }, [placed, grid, firstBlocks]);
  const placedImage = useCallback((attachmentId: string) => placedById.get(attachmentId), [placedById]);
  const isFirstPlacement = useCallback((block: ImageBlock) => firstBlocks.has(block), [firstBlocks]);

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
  return { grid, viewerImages, placedImage, isFirstPlacement, viewerIndex: found === -1 ? null : found, openPlaced, openGrid, closeViewer };
}

/** The first image block of each placed image, wherever it stands. */
function firstPlacements(blocks: readonly Block[], placed: ReadonlyMap<string, Attachment>): ReadonlySet<ImageBlock> {
  const firsts = new Set<ImageBlock>();
  const seen = new Set<string>();
  const visit = (block: Block): void => {
    if (block.type === 'quote') block.children.forEach(visit);
    else if (block.type === 'list') for (const item of block.items) item.forEach(visit);
    else if (block.type === 'image' && placed.has(block.attachmentId) && !seen.has(block.attachmentId)) {
      seen.add(block.attachmentId);
      firsts.add(block);
    }
  };
  blocks.forEach(visit);
  return firsts;
}
