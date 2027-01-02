// A chat message's attachments (the ChatThread block's `renderAttachments` slot).
// - Spectrum gap: S2 has no image grid, lightbox or attachment row (the design's documented gaps),
//   so this builds nothing new: it composes what posts use, the app's AttachmentGrid (opening
//   MediaViewer, with the images' descriptions, which this holds as a post card holds its own) and
//   FileAttachmentRow (downloading with the session token, then the share sheet). Chat images are
//   kept in memory only, never on disk, in the grid and the viewer, which shows `large`
//   (lib/media/imageCache.ts).
// - Tokens: spacing-100 between the grid and the rows; as wide as a bubble can be (the kit's
//   BUBBLE_MAX_WIDTH_RATIO inside the thread's spacing-300 padding), at most 320pt; at the end of the
//   row for the reader's own messages.
// - Behaviour: each image and file is its own element for screen readers, after the message's,
//   labelled with its description (or "Image 1 of 2"), or its type, name and size; `label`, the
//   message's own, is said before the first when nothing else of the message shows, and then the
//   first offers the message's actions too, and is the message's element when the thread moves
//   screen-reader focus to it (`focusRef`). A long press on any of them opens the message's actions.
// - Exit: the same pieces as posts, so it follows them wherever they go.

import type { Attachment } from '@beacon/core';
import { BUBBLE_MAX_WIDTH_RATIO, useTheme } from '@beacon/ui-native';
import { memo, useMemo, useState } from 'react';
import { useWindowDimensions, View, type AccessibilityActionEvent, type AccessibilityActionInfo } from 'react-native';
import type { ChatAttachmentsContext } from '@beacon/ui-native';
import { AttachmentGrid } from '@/components/media/AttachmentGrid';
import { FileAttachmentRow } from '@/components/media/FileAttachmentRow';
import { MediaViewer } from '@/components/media/MediaViewer';
import { chatMediaWidth } from '@/lib/chat/attachments';
import { splitAttachments } from '@/lib/media/grid';

export interface ChatAttachmentsProps {
  attachments: readonly Attachment[];
  /** The message's label, for the first attachment to say, when nothing else of the message shows. */
  label: string | null;
  isOwn: boolean;
  /** Opens the message's actions sheet, from a long press on any attachment (Bellatrix). */
  onLongPress?: () => void;
  /** The message's actions, for the first attachment to offer when it carries `label`. */
  accessibilityActions?: readonly AccessibilityActionInfo[];
  onAccessibilityAction?: (event: AccessibilityActionEvent) => void;
  /** The first attachment's element, when it stands for the message (with `label`): where the thread moves focus to it. */
  focusRef?: ChatAttachmentsContext['focusRef'];
}

export const ChatAttachments = memo(function ChatAttachments({
  attachments,
  label,
  isOwn,
  onLongPress,
  accessibilityActions,
  onAccessibilityAction,
  focusRef,
}: ChatAttachmentsProps) {
  const { spacing } = useTheme();
  const { width: windowWidth } = useWindowDimensions();
  // The thread's rows are padded by spacing-300 on each side.
  const width = chatMediaWidth(windowWidth, spacing[300], BUBBLE_MAX_WIDTH_RATIO);
  const { images, files } = useMemo(() => splitAttachments(attachments), [attachments]);
  // The image the viewer is open on, or null while it's closed.
  const [viewing, setViewing] = useState<number | null>(null);
  return (
    <View style={{ width, gap: spacing[100], alignItems: isOwn ? 'flex-end' : 'flex-start' }}>
      {images.length > 0 ? (
        <AttachmentGrid
          images={images}
          onOpen={setViewing}
          fixedWidth={width}
          memoryOnly
          labelPrefix={label}
          onLongPress={onLongPress}
          accessibilityActions={accessibilityActions}
          onAccessibilityAction={onAccessibilityAction}
          firstImageRef={focusRef}
        />
      ) : null}
      {files.map((file, index) => {
        // The first attachment stands for the message when nothing else of it shows.
        const first = images.length === 0 && index === 0;
        return (
          <View key={file.id} style={{ alignSelf: 'stretch' }}>
            <FileAttachmentRow
              file={file}
              labelPrefix={first ? label : null}
              onLongPress={onLongPress}
              accessibilityActions={first ? accessibilityActions : undefined}
              onAccessibilityAction={first ? onAccessibilityAction : undefined}
              focusRef={first ? focusRef : undefined}
            />
          </View>
        );
      })}
      {viewing !== null && images.length > 0 ? <MediaViewer images={images} initialIndex={viewing} memoryOnly onClose={() => setViewing(null)} /> : null}
    </View>
  );
});
