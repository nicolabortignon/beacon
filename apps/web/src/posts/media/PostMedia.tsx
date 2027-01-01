import type {Attachment, LinkPreview} from '@beacon/core';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {memo, useMemo, useState} from 'react';
import {FileList} from './FileList';
import {ImageGrid} from './ImageGrid';
import {Lightbox} from './Lightbox';
import {LinkPreviewCard} from './LinkPreviewCard';

const section = style({display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0});

export interface PostMediaProps {
  /** In display order: images go in the grid, files in rows below it. */
  attachments: readonly Attachment[];
  /** Shown only when the post has no attachments. */
  linkPreview?: LinkPreview | null;
}

/**
 * What a post carries besides its text: its images (a grid that opens the lightbox), its files
 * (rows to download) and its link preview. Nothing when it has none of them.
 */
export const PostMedia = memo(function PostMedia({
  attachments,
  linkPreview = null
}: PostMediaProps) {
  const images = useMemo(() => attachments.filter(item => item.kind === 'image'), [attachments]);
  const files = useMemo(() => attachments.filter(item => item.kind === 'file'), [attachments]);
  const [open, setOpen] = useState<number | null>(null);
  const preview = attachments.length === 0 ? linkPreview : null;
  if (images.length === 0 && files.length === 0 && !preview) return null;
  return (
    <div className={section}>
      {images.length > 0 && (
        <>
          <ImageGrid images={images} onOpen={setOpen} />
          <Lightbox
            images={images}
            index={open}
            onIndexChange={setOpen}
            onClose={() => setOpen(null)}
          />
        </>
      )}
      <FileList files={files} />
      {preview && <LinkPreviewCard preview={preview} />}
    </div>
  );
});
