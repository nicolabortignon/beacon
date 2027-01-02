import type {Attachment, Block, LinkPreview} from '@beacon/core';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {memo, useMemo} from 'react';
import {FileList} from './FileList';
import {ImageGrid} from './ImageGrid';
import {LinkPreviewCard} from './LinkPreviewCard';
import {type PostImages, usePostImages} from './usePostImages';

const section = style({display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0});

const NO_BLOCKS: readonly Block[] = [];

export interface PostMediaProps {
  /** In display order: images go in the grid, files in rows below it. */
  attachments: readonly Attachment[];
  /** Shown only when the post has no attachments. */
  linkPreview?: LinkPreview | null;
  /**
   * The post's images as its body places them (usePostImages): the grid shows only the ones it
   * doesn't place, and opens them in that viewer, after the placed ones; the caller renders its
   * `viewer`. Without it, every image is in the grid, with a viewer of its own.
   */
  images?: PostImages;
  /**
   * The widest its images show and the tallest one shows on its own, in pixels (ImageGrid's
   * `maxWidth` and `maxHeight`): a post's unless it sits somewhere smaller, such as a chat message.
   */
  imageSize?: {maxWidth: number; maxHeight: number};
}

/**
 * What a post carries besides its text: its images (a grid that opens the lightbox), its files
 * (rows to download) and its link preview. Nothing when it has none of them.
 */
export const PostMedia = memo(function PostMedia({
  attachments,
  linkPreview = null,
  images: shared,
  imageSize
}: PostMediaProps) {
  const own = usePostImages(NO_BLOCKS, attachments);
  const images = shared ?? own;
  const files = useMemo(() => attachments.filter(item => item.kind === 'file'), [attachments]);
  const preview = attachments.length === 0 ? linkPreview : null;
  const grid = images.grid;
  const placedCount = images.placed.length;

  if (grid.length === 0 && files.length === 0 && !preview) return shared ? null : own.viewer;
  return (
    <div className={section}>
      {grid.length > 0 && (
        <ImageGrid
          images={grid}
          onOpen={index => images.open(placedCount + index)}
          onReach={images.preload}
          maxWidth={imageSize?.maxWidth}
          maxHeight={imageSize?.maxHeight}
        />
      )}
      {!shared && own.viewer}
      <FileList files={files} />
      {preview && <LinkPreviewCard preview={preview} />}
    </div>
  );
});
