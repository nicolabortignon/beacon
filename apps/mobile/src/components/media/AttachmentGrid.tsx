// A post's images, laid out as on web (lib/media/grid.ts), each opening the full-screen viewer,
// which the post card holds (one for the images in its text and the grid: usePostImages). Images
// come from the server with the session token and show their ThumbHash while they load (MediaImage).
// Cells use `thumb` when it's sharp enough and `large` otherwise; animated GIFs are stills here
// (the server's `large` and `thumb` are their first frame), marked "GIF", and play in the viewer.
// A chat message's images use it too, at the thread's width and kept in memory only; the message
// holds their viewer (components/chat/ChatAttachments.tsx). There a long press opens the message's
// actions, and the first image can offer them to screen readers.

import type { Attachment } from '@beacon/core';
import { MAX_CONTENT_WIDTH, Text, useTheme } from '@beacon/ui-native';
import { useState, type ComponentRef } from 'react';
import {
  PixelRatio,
  Pressable,
  View,
  useWindowDimensions,
  type AccessibilityActionEvent,
  type AccessibilityActionInfo,
  type LayoutChangeEvent,
} from 'react-native';
import { gridLayout, imageLabel, initialGridWidth, prefixedLabel, type GridCell } from '@/lib/media/grid';
import { imageCachePolicy, type ImageCachePolicy } from '@/lib/media/imageCache';
import { openImagesHint } from '@/lib/media/placed';
import { imagePathFor } from '@/lib/media/urls';
import { MediaImage } from './MediaImage';

export interface AttachmentGridProps {
  images: readonly Attachment[];
  /** An image was pressed: open the viewer on `images[index]`. */
  onOpen: (index: number) => void;
  /** A set width (a chat message's attachments), in place of the width it's laid out at. */
  fixedWidth?: number;
  /** Chat images: kept in memory only, never on disk (lib/media/imageCache.ts); the caller's viewer takes `memoryOnly` too. */
  memoryOnly?: boolean;
  /** Said before the first image's label: a chat message's label, when nothing else of it shows. */
  labelPrefix?: string | null;
  /** A long press on any image: a chat message's actions sheet. */
  onLongPress?: () => void;
  /** A chat message's actions, offered by the first image when it stands for the message (with `labelPrefix`). */
  accessibilityActions?: readonly AccessibilityActionInfo[];
  onAccessibilityAction?: (event: AccessibilityActionEvent) => void;
  /** The first image's element: a chat message's, when it stands for the message, for moving screen-reader focus to it. */
  firstImageRef?: (node: ComponentRef<typeof View> | null) => void;
}

export function AttachmentGrid({
  images,
  onOpen,
  fixedWidth,
  memoryOnly = false,
  labelPrefix = null,
  onLongPress,
  accessibilityActions,
  onAccessibilityAction,
  firstImageRef,
}: AttachmentGridProps) {
  const theme = useTheme();
  const { width: windowWidth } = useWindowDimensions();
  // Measured on layout; until then, the width a post card (padding spacing-300) gives it.
  const [measuredWidth, setWidth] = useState(() => initialGridWidth(windowWidth, MAX_CONTENT_WIDTH, theme.spacing[300]));
  const width = fixedWidth ?? measuredWidth;
  const layout = gridLayout(images, width);
  const cachePolicy = imageCachePolicy(memoryOnly);

  const onLayout = (event: LayoutChangeEvent) => {
    const measured = Math.round(event.nativeEvent.layout.width);
    if (measured !== measuredWidth) setWidth(measured);
  };

  if (images.length === 0) return null;
  return (
    // With a set width it takes only what the layout needs, so a narrow single image sits where its parent puts it.
    <View onLayout={fixedWidth === undefined ? onLayout : undefined} style={fixedWidth === undefined ? { alignSelf: 'stretch' } : undefined}>
      <View
        style={{
          width: layout.width,
          height: layout.height,
          borderRadius: theme.cornerRadius.medium,
          borderCurve: 'continuous',
          overflow: 'hidden',
          backgroundColor: theme.colors.gray[100],
        }}
      >
        {layout.cells.map((cell) => (
          <GridImage
            key={images[cell.index]!.id}
            image={images[cell.index]!}
            cell={cell}
            count={images.length}
            cachePolicy={cachePolicy}
            labelPrefix={cell.index === 0 ? labelPrefix : null}
            onPress={() => onOpen(cell.index)}
            onLongPress={onLongPress}
            accessibilityActions={cell.index === 0 ? accessibilityActions : undefined}
            onAccessibilityAction={cell.index === 0 ? onAccessibilityAction : undefined}
            pressableRef={cell.index === 0 ? firstImageRef : undefined}
          />
        ))}
      </View>
    </View>
  );
}

interface GridImageProps {
  image: Attachment;
  cell: GridCell;
  count: number;
  cachePolicy: ImageCachePolicy;
  labelPrefix: string | null;
  onPress: () => void;
  onLongPress?: () => void;
  accessibilityActions?: readonly AccessibilityActionInfo[];
  onAccessibilityAction?: (event: AccessibilityActionEvent) => void;
  pressableRef?: (node: ComponentRef<typeof View> | null) => void;
}

function GridImage({ image, cell, count, cachePolicy, labelPrefix, onPress, onLongPress, accessibilityActions, onAccessibilityAction, pressableRef }: GridImageProps) {
  const label = imageLabel(image, cell.index, count);
  const spoken = prefixedLabel(
    labelPrefix,
    [label, image.animated ? 'animated GIF' : null, cell.more > 0 ? `and ${cell.more} more ${cell.more === 1 ? 'image' : 'images'}` : null]
      .filter((part) => part !== null)
      .join(', '),
  );

  return (
    <Pressable
      ref={pressableRef}
      accessibilityRole="imagebutton"
      accessibilityLabel={spoken}
      accessibilityHint={openImagesHint(count)}
      accessibilityActions={accessibilityActions}
      onAccessibilityAction={onAccessibilityAction}
      onPress={onPress}
      onLongPress={onLongPress}
      style={({ pressed }) => ({ position: 'absolute', left: cell.x, top: cell.y, width: cell.width, height: cell.height, opacity: pressed ? 0.85 : 1 })}
    >
      <MediaImage
        image={image}
        path={imagePathFor(image.urls, Math.max(cell.width, cell.height) * PixelRatio.get())}
        width={cell.width}
        height={cell.height}
        cachePolicy={cachePolicy}
      />
      {cell.more > 0 ? (
        <View style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0, 0, 0, 0.5)' }}>
          <Text variant="titleXl" style={{ color: 'rgb(255, 255, 255)' }}>{`+${cell.more}`}</Text>
        </View>
      ) : null}
    </Pressable>
  );
}
