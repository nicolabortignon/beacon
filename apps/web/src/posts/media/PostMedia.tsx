import type {Attachment, LinkPreview} from '@beacon/core';
import {Content, InlineAlert} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {memo, useMemo, useState} from 'react';
import {FileList} from './FileList';
import {ImageGrid} from './ImageGrid';
import {LinkPreviewCard} from './LinkPreviewCard';
import {loadedLightbox, loadLightbox} from './loadLightbox';

const section = style({display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0});

export interface PostMediaProps {
  /** In display order: images go in the grid, files in rows below it. */
  attachments: readonly Attachment[];
  /** Shown only when the post has no attachments. */
  linkPreview?: LinkPreview | null;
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
  imageSize
}: PostMediaProps) {
  const images = useMemo(() => attachments.filter(item => item.kind === 'image'), [attachments]);
  const files = useMemo(() => attachments.filter(item => item.kind === 'file'), [attachments]);
  const [viewer, setViewer] = useState(loadedLightbox);
  const [open, setOpen] = useState<number | null>(null);
  const [viewerFailed, setViewerFailed] = useState(false);
  const preview = attachments.length === 0 ? linkPreview : null;

  // The lightbox's chunk loads when the reader reaches for an image, or at the latest when they
  // open one. If it can't, the page stays as it is and says why; opening an image tries again.
  const openImage = (index: number) => {
    if (viewer) {
      setOpen(index);
      return;
    }
    loadLightbox().then(
      module => {
        setViewer(module);
        setViewerFailed(false);
        setOpen(index);
      },
      () => setViewerFailed(true)
    );
  };
  const preloadViewer = () => {
    if (!viewer) loadLightbox().catch(() => {});
  };

  if (images.length === 0 && files.length === 0 && !preview) return null;
  return (
    <div className={section}>
      {images.length > 0 && (
        <>
          <ImageGrid
            images={images}
            onOpen={openImage}
            onReach={preloadViewer}
            maxWidth={imageSize?.maxWidth}
            maxHeight={imageSize?.maxHeight}
          />
          {viewerFailed && (
            <InlineAlert variant="negative">
              <Content>
                The image viewer couldn’t load. Check your connection, then try again. If it keeps
                happening, reload the page.
              </Content>
            </InlineAlert>
          )}
          {open !== null && viewer && (
            <viewer.Lightbox
              images={images}
              index={open}
              onIndexChange={setOpen}
              onClose={() => setOpen(null)}
            />
          )}
        </>
      )}
      <FileList files={files} />
      {preview && <LinkPreviewCard preview={preview} />}
    </div>
  );
});
