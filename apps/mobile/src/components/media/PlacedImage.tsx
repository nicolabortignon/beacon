// An image placed in a post's text (Mirfak): drawn where the body places it, as the grid draws a
// single image (the `large` variant, full width at its own shape, no taller than 480 points), named
// by its alt text from the body, and opening the post's viewer (lib/media/usePostImages.ts).

import type { Attachment } from '@beacon/core';
import { MAX_CONTENT_WIDTH, useTheme } from '@beacon/ui-native';
import { useState } from 'react';
import { Pressable, View, useWindowDimensions, type LayoutChangeEvent } from 'react-native';
import { initialGridWidth } from '@/lib/media/grid';
import { openImagesHint, placedImageLabel, placedImageSize } from '@/lib/media/placed';
import { largeImagePath } from '@/lib/media/urls';
import { MediaImage } from './MediaImage';

export interface PlacedImageProps {
  image: Attachment;
  /** The image block's alt text, which names it (the attachment's description, or "Image", when it's empty). */
  alt: string;
  /** How many images the viewer pages through: the hint says "images" when there are several. */
  viewerCount: number;
  onPress: () => void;
}

export function PlacedImage({ image, alt, viewerCount, onPress }: PlacedImageProps) {
  const theme = useTheme();
  const { width: windowWidth } = useWindowDimensions();
  // Measured on layout, since quotes and lists make the column narrower; until then, a post card's.
  const [width, setWidth] = useState(() => initialGridWidth(windowWidth, MAX_CONTENT_WIDTH, theme.spacing[300]));
  const size = placedImageSize(image, width, theme.minTouchTarget);

  const onLayout = (event: LayoutChangeEvent) => {
    const measured = Math.round(event.nativeEvent.layout.width);
    if (measured !== width) setWidth(measured);
  };

  return (
    <View onLayout={onLayout} style={{ alignSelf: 'stretch' }}>
      <Pressable
        accessibilityRole="imagebutton"
        accessibilityLabel={placedImageLabel(alt, image.altText, image.animated)}
        accessibilityHint={openImagesHint(viewerCount)}
        onPress={onPress}
        style={({ pressed }) => ({
          width: size.width,
          height: size.height,
          borderRadius: theme.cornerRadius.medium,
          borderCurve: 'continuous',
          overflow: 'hidden',
          backgroundColor: theme.colors.gray[100],
          opacity: pressed ? 0.85 : 1,
        })}
      >
        <MediaImage image={image} path={largeImagePath(image.urls)} width={size.width} height={size.height} />
      </Pressable>
    </View>
  );
}
