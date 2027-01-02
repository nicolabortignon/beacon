// What a post card shows under its body: the image grid, then file rows, or, for a post without
// attachments, its link preview. The grid has the images the body doesn't place (usePostImages);
// the card holds the viewer for both. The post card mounts this one component.

import type { Attachment, Post } from '@beacon/core';
import { useTheme } from '@beacon/ui-native';
import { memo, useMemo } from 'react';
import { View } from 'react-native';
import { splitAttachments } from '@/lib/media/grid';
import { AttachmentGrid } from './AttachmentGrid';
import { FileAttachmentRow } from './FileAttachmentRow';
import { LinkPreviewCard } from './LinkPreviewCard';

export interface PostMediaProps {
  post: Pick<Post, 'attachments' | 'linkPreview'>;
  /** The grid's images: the post's images its body doesn't place, in display order. */
  images: readonly Attachment[];
  /** A grid image was pressed: open the viewer on `images[index]`. */
  onOpenImage: (index: number) => void;
}

export const PostMedia = memo(function PostMedia({ post, images, onOpenImage }: PostMediaProps) {
  const { spacing } = useTheme();
  const { files } = useMemo(() => splitAttachments(post.attachments), [post.attachments]);
  // The server never gives a post with attachments a preview; this keeps it so if one slips through.
  const preview = post.attachments.length === 0 ? post.linkPreview : null;
  if (images.length === 0 && files.length === 0 && preview === null) return null;
  return (
    <View style={{ gap: spacing[200] }}>
      {images.length > 0 ? <AttachmentGrid images={images} onOpen={onOpenImage} /> : null}
      {files.map((file) => (
        <FileAttachmentRow key={file.id} file={file} />
      ))}
      {preview !== null ? <LinkPreviewCard preview={preview} /> : null}
    </View>
  );
});
