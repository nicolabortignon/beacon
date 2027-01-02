// A chat message's attachments (the ChatThread block's `renderAttachments` slot), drawn with what
// posts use rather than anything of chat's own: its images in the posts' grid, opening the same
// full-screen viewer with their descriptions, and its files as the posts' rows, which download with
// the session token and open the share sheet. Chat images are kept in memory only, never on disk
// (lib/media/imageCache.ts). As wide as a bubble can be, at the end of the row for the reader's own
// messages. Each image and file is its own element for screen readers, labelled with its description
// (or "Image 1 of 2"), or its type, name and size; `label` is the message's own, said before the
// first when nothing else of the message shows.

import type { Attachment } from '@beacon/core';
import { BUBBLE_MAX_WIDTH_RATIO, useTheme } from '@beacon/ui-native';
import { memo, useMemo } from 'react';
import { useWindowDimensions, View } from 'react-native';
import { AttachmentGrid } from '@/components/media/AttachmentGrid';
import { FileAttachmentRow } from '@/components/media/FileAttachmentRow';
import { chatMediaWidth } from '@/lib/chat/attachments';
import { splitAttachments } from '@/lib/media/grid';

export interface ChatAttachmentsProps {
  attachments: readonly Attachment[];
  /** The message's label, for the first attachment to say, when nothing else of the message shows. */
  label: string | null;
  isOwn: boolean;
}

export const ChatAttachments = memo(function ChatAttachments({ attachments, label, isOwn }: ChatAttachmentsProps) {
  const { spacing } = useTheme();
  const { width: windowWidth } = useWindowDimensions();
  // The thread's rows are padded by spacing-300 on each side.
  const width = chatMediaWidth(windowWidth, spacing[300], BUBBLE_MAX_WIDTH_RATIO);
  const { images, files } = useMemo(() => splitAttachments(attachments), [attachments]);
  return (
    <View style={{ width, gap: spacing[100], alignItems: isOwn ? 'flex-end' : 'flex-start' }}>
      {images.length > 0 ? <AttachmentGrid images={images} fixedWidth={width} memoryOnly labelPrefix={label} /> : null}
      {files.map((file, index) => (
        <View key={file.id} style={{ alignSelf: 'stretch' }}>
          <FileAttachmentRow file={file} labelPrefix={images.length === 0 && index === 0 ? label : null} />
        </View>
      ))}
    </View>
  );
});
