// One of a post's images from the server, filling its box: the grid's cells and the images placed in
// a post's text (PlacedImage) both draw it. It comes with the session token, shows its ThumbHash
// while it loads and the photos icon if it can't be loaded; an animated GIF is a still here, marked
// "GIF", and plays in the viewer. Decorative: the button around it names it. A chat message's
// images (in the grid) are kept in memory only (`cachePolicy`, lib/media/imageCache.ts).

import type { Attachment } from '@beacon/core';
import { Text, useTheme } from '@beacon/ui-native';
import { Image } from 'expo-image';
import { useState } from 'react';
import { View } from 'react-native';
import type { ImageCachePolicy } from '@/lib/media/imageCache';
import { useMediaSource, useReduceMotion } from './hooks';
import { MediaIcon } from './MediaIcon';

export interface MediaImageProps {
  image: Attachment;
  /** The variant to load, a media path on the server. */
  path: string;
  width: number;
  height: number;
  /** Where expo-image keeps it: on disk too (posts, the default), or in memory only (chat). */
  cachePolicy?: ImageCachePolicy;
}

export function MediaImage({ image, path, width, height, cachePolicy = 'disk' }: MediaImageProps) {
  const theme = useTheme();
  const reduceMotion = useReduceMotion();
  const source = useMediaSource(path);
  // The path that failed, so another image (or variant) in the same place gets its own try.
  const [failedPath, setFailedPath] = useState<string | null>(null);
  const failed = failedPath === path;

  return (
    <>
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
          onError={() => setFailedPath(path)}
          style={{ width, height }}
        />
      ) : (
        <View style={{ width, height, alignItems: 'center', justifyContent: 'center' }}>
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
    </>
  );
}
