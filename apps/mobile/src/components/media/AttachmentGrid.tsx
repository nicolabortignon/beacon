// A post's images, laid out as on web (lib/media/grid.ts), each opening the full-screen viewer,
// which the post card holds (one for the images in its text and the grid: usePostImages). Images
// come from the server with the session token and show their ThumbHash while they load (MediaImage).
// Cells use `thumb` when it's sharp enough and `large` otherwise; animated GIFs are stills here
// (the server's `large` and `thumb` are their first frame), marked "GIF", and play in the viewer.

import type { Attachment } from '@beacon/core';
import { MAX_CONTENT_WIDTH, Text, useTheme } from '@beacon/ui-native';
import { useState } from 'react';
import { PixelRatio, Pressable, View, useWindowDimensions, type LayoutChangeEvent } from 'react-native';
import { gridLayout, imageLabel, initialGridWidth, type GridCell } from '@/lib/media/grid';
import { openImagesHint } from '@/lib/media/placed';
import { imagePathFor } from '@/lib/media/urls';
import { MediaImage } from './MediaImage';

export interface AttachmentGridProps {
  images: readonly Attachment[];
  /** An image was pressed: open the viewer on `images[index]`. */
  onOpen: (index: number) => void;
}

export function AttachmentGrid({ images, onOpen }: AttachmentGridProps) {
  const theme = useTheme();
  const { width: windowWidth } = useWindowDimensions();
  // Measured on layout; until then, the width a post card (padding spacing-300) gives it.
  const [width, setWidth] = useState(() => initialGridWidth(windowWidth, MAX_CONTENT_WIDTH, theme.spacing[300]));
  const layout = gridLayout(images, width);

  const onLayout = (event: LayoutChangeEvent) => {
    const measured = Math.round(event.nativeEvent.layout.width);
    if (measured !== width) setWidth(measured);
  };

  if (images.length === 0) return null;
  return (
    <View onLayout={onLayout} style={{ alignSelf: 'stretch' }}>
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
          <GridImage key={images[cell.index]!.id} image={images[cell.index]!} cell={cell} count={images.length} onPress={() => onOpen(cell.index)} />
        ))}
      </View>
    </View>
  );
}

function GridImage({ image, cell, count, onPress }: { image: Attachment; cell: GridCell; count: number; onPress: () => void }) {
  const label = imageLabel(image, cell.index, count);
  const spoken = [label, image.animated ? 'animated GIF' : null, cell.more > 0 ? `and ${cell.more} more ${cell.more === 1 ? 'image' : 'images'}` : null]
    .filter((part) => part !== null)
    .join(', ');

  return (
    <Pressable
      accessibilityRole="imagebutton"
      accessibilityLabel={spoken}
      accessibilityHint={openImagesHint(count)}
      onPress={onPress}
      style={({ pressed }) => ({ position: 'absolute', left: cell.x, top: cell.y, width: cell.width, height: cell.height, opacity: pressed ? 0.85 : 1 })}
    >
      <MediaImage image={image} path={imagePathFor(image.urls, Math.max(cell.width, cell.height) * PixelRatio.get())} width={cell.width} height={cell.height} />
      {cell.more > 0 ? (
        <View style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0, 0, 0, 0.5)' }}>
          <Text variant="titleXl" style={{ color: 'rgb(255, 255, 255)' }}>{`+${cell.more}`}</Text>
        </View>
      ) : null}
    </Pressable>
  );
}
