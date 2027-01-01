// What a post card shows under its body: the image grid, then file rows, or, for a post without
// attachments, its link preview. The post card mounts this one component.

import type { Post } from '@beacon/core';
import { useTheme } from '@beacon/ui-native';
import { memo, useMemo } from 'react';
import { View } from 'react-native';
import { splitAttachments } from '@/lib/media/grid';
import { AttachmentGrid } from './AttachmentGrid';
import { FileAttachmentRow } from './FileAttachmentRow';
import { LinkPreviewCard } from './LinkPreviewCard';

export const PostMedia = memo(function PostMedia({ post }: { post: Pick<Post, 'attachments' | 'linkPreview'> }) {
  const { spacing } = useTheme();
  const { images, files } = useMemo(() => splitAttachments(post.attachments), [post.attachments]);
  // The server never gives a post with attachments a preview; this keeps it so if one slips through.
  const preview = post.attachments.length === 0 ? post.linkPreview : null;
  if (images.length === 0 && files.length === 0 && preview === null) return null;
  return (
    <View style={{ gap: spacing[200] }}>
      {images.length > 0 ? <AttachmentGrid images={images} /> : null}
      {files.map((file) => (
        <FileAttachmentRow key={file.id} file={file} />
      ))}
      {preview !== null ? <LinkPreviewCard preview={preview} /> : null}
    </View>
  );
});
