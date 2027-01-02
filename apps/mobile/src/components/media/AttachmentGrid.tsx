// A post's images, laid out as on web (lib/media/grid.ts), each opening the full-screen viewer.
// Images come from the server with the session token and show their ThumbHash while they load.
// Cells use `thumb` when it's sharp enough and `large` otherwise; animated GIFs are stills here
// (the server's `large` and `thumb` are their first frame), marked "GIF", and play in the viewer.
// A chat message's images use it too, at the thread's width and kept in memory only; there a long
// press opens the message's actions, and the first image can offer them to screen readers.

import type { Attachment } from '@beacon/core';
import { MAX_CONTENT_WIDTH, Text, useTheme } from '@beacon/ui-native';
import { Image } from 'expo-image';
import { useState } from 'react';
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
import { imagePathFor } from '@/lib/media/urls';
import { useMediaSource, useReduceMotion } from './hooks';
import { MediaIcon } from './MediaIcon';
import { MediaViewer } from './MediaViewer';

export interface AttachmentGridProps {
  images: readonly Attachment[];
  /** A set width (a chat message's attachments), in place of the width it's laid out at. */
  fixedWidth?: number;
  /** Chat images: kept in memory only, never on disk (lib/media/imageCache.ts), here and in the viewer. */
  memoryOnly?: boolean;
  /** Said before the first image's label: a chat message's label, when nothing else of it shows. */
  labelPrefix?: string | null;
  /** A long press on any image: a chat message's actions sheet. */
  onLongPress?: () => void;
  /** A chat message's actions, offered by the first image when it stands for the message (with `labelPrefix`). */
  accessibilityActions?: readonly AccessibilityActionInfo[];
  onAccessibilityAction?: (event: AccessibilityActionEvent) => void;
}

export function AttachmentGrid({
  images,
  fixedWidth,
  memoryOnly = false,
  labelPrefix = null,
  onLongPress,
  accessibilityActions,
  onAccessibilityAction,
}: AttachmentGridProps) {
  const theme = useTheme();
  const { width: windowWidth } = useWindowDimensions();
  // Measured on layout; until then, the width a post card (padding spacing-300) gives it.
  const [measuredWidth, setWidth] = useState(() => initialGridWidth(windowWidth, MAX_CONTENT_WIDTH, theme.spacing[300]));
  const [viewing, setViewing] = useState<number | null>(null);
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
            onPress={() => setViewing(cell.index)}
            onLongPress={onLongPress}
            accessibilityActions={cell.index === 0 ? accessibilityActions : undefined}
            onAccessibilityAction={cell.index === 0 ? onAccessibilityAction : undefined}
          />
        ))}
      </View>
      {viewing !== null ? <MediaViewer images={images} initialIndex={viewing} memoryOnly={memoryOnly} onClose={() => setViewing(null)} /> : null}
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
}

function GridImage({ image, cell, count, cachePolicy, labelPrefix, onPress, onLongPress, accessibilityActions, onAccessibilityAction }: GridImageProps) {
  const theme = useTheme();
  const reduceMotion = useReduceMotion();
  const source = useMediaSource(imagePathFor(image.urls, Math.max(cell.width, cell.height) * PixelRatio.get()));
  const [failed, setFailed] = useState(false);
  const label = imageLabel(image, cell.index, count);
  const spoken = prefixedLabel(
    labelPrefix,
    [label, image.animated ? 'animated GIF' : null, cell.more > 0 ? `and ${cell.more} more ${cell.more === 1 ? 'image' : 'images'}` : null]
      .filter((part) => part !== null)
      .join(', '),
  );

  return (
    <Pressable
      accessibilityRole="imagebutton"
      accessibilityLabel={spoken}
      accessibilityHint={count > 1 ? 'Opens the images full screen' : 'Opens the image full screen'}
      accessibilityActions={accessibilityActions}
      onAccessibilityAction={onAccessibilityAction}
      onPress={onPress}
      onLongPress={onLongPress}
      style={({ pressed }) => ({ position: 'absolute', left: cell.x, top: cell.y, width: cell.width, height: cell.height, opacity: pressed ? 0.85 : 1 })}
    >
      {source !== null && !failed ? (
        <Image
          source={source}
          placeholder={image.placeholder !== null ? { thumbhash: image.placeholder } : undefined}
          placeholderContentFit="cover"
          contentFit="cover"
          cachePolicy={cachePolicy}
          transition={reduceMotion ? 0 : 150}
          autoplay={false}
          recyclingKey={image.id}
          accessible={false}
          onError={() => setFailed(true)}
          style={{ width: cell.width, height: cell.height }}
        />
      ) : (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
          <MediaIcon name="photos" color={theme.colors.neutralSubduedContent} />
        </View>
      )}
      {image.animated ? (
        <View style={{ position: 'absolute', left: theme.spacing[100], bottom: theme.spacing[100], paddingHorizontal: theme.spacing[75], borderRadius: theme.cornerRadius.small, backgroundColor: 'rgba(0, 0, 0, 0.6)' }}>
          <Text variant="metaStrong" style={{ color: 'rgb(255, 255, 255)' }}>
            GIF
          </Text>
        </View>
      ) : null}
      {cell.more > 0 ? (
        <View style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0, 0, 0, 0.5)' }}>
          <Text variant="titleXl" style={{ color: 'rgb(255, 255, 255)' }}>{`+${cell.more}`}</Text>
        </View>
      ) : null}
    </Pressable>
  );
}
