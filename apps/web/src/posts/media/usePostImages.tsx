import {type Attachment, type Block, type ImageBlock, placedImages} from '@beacon/core';
import {Content, InlineAlert} from '@react-spectrum/s2';
import {type ReactNode, useMemo, useState} from 'react';
import {type RenderImage, renderImageAltText} from '../BeaconMarkdown';
import {loadedLightbox, loadLightbox} from './loadLightbox';
import {PlacedImage} from './PlacedImage';

/** A post's images as readers see them, and the one viewer they open in (see usePostImages). */
export interface PostImages {
  /** The image attachments the body places, in body order. */
  placed: readonly Attachment[];
  /** The post's other images: the grid below its text. */
  grid: readonly Attachment[];
  /** Opens the viewer at `index` of `[...placed, ...grid]`. */
  open: (index: number) => void;
  /** Gets the viewer ready: the pointer or focus has reached an image. */
  preload: () => void;
  /** Draws the body's image blocks: placed images where they are, anything else as alt text. */
  renderImage: RenderImage;
  /** The viewer, once opened, and a note when it couldn't load. Render it once, after the media. */
  viewer: ReactNode;
}

/**
 * A post's images as readers see them (Mirfak): those its body places drawn in its text, at their
 * large size, and the rest in the grid below, with one viewer for all of them, in that order. Each
 * image is placed once, at its first image block; a block whose attachment isn't one of the post's
 * images (an old post holding the syntax) reads as its alt text, as it did before.
 *
 * The viewer's chunk loads when the reader reaches for an image, or at the latest when they open
 * one. If it can't, the page stays as it is and says why; opening an image tries again.
 */
export function usePostImages(
  blocks: readonly Block[],
  attachments: readonly Attachment[]
): PostImages {
  const {placed, grid} = useMemo(() => placedImages(blocks, attachments), [blocks, attachments]);
  // Each placed image's first block, and its place in the viewer.
  const firstBlocks = useMemo(() => firstPlacements(blocks, placed), [blocks, placed]);
  // The viewer names a placed image as the text does: by the block's alt text, when it has one.
  const all = useMemo(() => {
    const alts = new Map<string, string>();
    for (const [block] of firstBlocks) alts.set(block.attachmentId, block.alt);
    const named = placed.map(image => {
      const alt = alts.get(image.id) ?? '';
      return alt === '' || alt === image.altText ? image : {...image, altText: alt};
    });
    return [...named, ...grid];
  }, [placed, grid, firstBlocks]);
  const [viewer, setViewer] = useState(loadedLightbox);
  const [openIndex, setOpenIndex] = useState<number | null>(null);
  const [viewerFailed, setViewerFailed] = useState(false);

  const open = (index: number) => {
    if (viewer) {
      setOpenIndex(index);
      return;
    }
    loadLightbox().then(
      module => {
        setViewer(module);
        setViewerFailed(false);
        setOpenIndex(index);
      },
      () => setViewerFailed(true)
    );
  };
  const preload = () => {
    if (!viewer) loadLightbox().catch(() => {});
  };

  const renderImage: RenderImage = (block, key) => {
    const index = firstBlocks.get(block);
    const image = index === undefined ? undefined : placed[index];
    if (index === undefined || image === undefined) return renderImageAltText(block, key);
    return (
      <PlacedImage
        key={key}
        image={image}
        alt={block.alt}
        onOpen={() => open(index)}
        onReach={preload}
      />
    );
  };

  const element = (
    <>
      {viewerFailed && (
        <InlineAlert variant="negative">
          <Content>
            The image viewer couldn’t load. Check your connection, then try again. If it keeps
            happening, reload the page.
          </Content>
        </InlineAlert>
      )}
      {openIndex !== null && viewer && (
        <viewer.Lightbox
          images={all}
          index={openIndex}
          onIndexChange={setOpenIndex}
          onClose={() => setOpenIndex(null)}
        />
      )}
    </>
  );

  return {
    placed,
    grid,
    open,
    preload,
    renderImage,
    viewer: element
  };
}

/** The first image block of each placed image, wherever it is, with the image's index in `placed`. */
function firstPlacements(
  blocks: readonly Block[],
  placed: readonly Attachment[]
): ReadonlyMap<ImageBlock, number> {
  const indexOf = new Map(placed.map((image, index) => [image.id, index]));
  const firsts = new Map<ImageBlock, number>();
  const seen = new Set<string>();
  const visit = (block: Block): void => {
    if (block.type === 'quote') block.children.forEach(visit);
    else if (block.type === 'list') for (const item of block.items) item.forEach(visit);
    else if (block.type === 'image') {
      const index = indexOf.get(block.attachmentId);
      if (index === undefined || seen.has(block.attachmentId)) return;
      seen.add(block.attachmentId);
      firsts.set(block, index);
    }
  };
  blocks.forEach(visit);
  return firsts;
}
