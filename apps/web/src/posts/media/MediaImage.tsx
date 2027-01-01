import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useMemo, useState} from 'react';
import {isLocalSource, placeholderUrl} from './media';

const frame = style<{fit: 'cover' | 'contain'}>({
  display: 'block',
  position: 'relative',
  width: 'full',
  height: 'full',
  overflow: 'hidden',
  backgroundSize: {fit: {cover: 'cover', contain: 'contain'}},
  backgroundPosition: 'center',
  backgroundRepeat: 'no-repeat'
});

const picture = style<{fit: 'cover' | 'contain'}>({
  display: 'block',
  width: 'full',
  height: 'full',
  objectFit: {fit: {cover: 'cover', contain: 'contain'}}
});

export interface MediaImageProps {
  src: string;
  /** Other sizes of the image, for the browser to choose from by `sizes` (see media.ts). */
  srcSet?: string;
  sizes?: string;
  /** '' when something around the image names it (a button, or a link's text). */
  alt: string;
  /** The size of the image as it will load, so the page keeps its place for it. */
  width?: number;
  height?: number;
  /** The image's ThumbHash (base64), shown blurred until the image has loaded. */
  placeholder?: string | null;
  /** Fill the frame, cropping (`cover`), or fit inside it (`contain`). */
  fit?: 'cover' | 'contain';
  loading?: 'lazy' | 'eager';
}

/**
 * One of Beacon's images (its own server's, so the session cookie goes along), filling its frame,
 * over its blurred placeholder until it has loaded. An address on another origin isn't loaded.
 */
export function MediaImage({
  src,
  srcSet,
  sizes,
  alt,
  width,
  height,
  placeholder,
  fit = 'cover',
  loading = 'lazy'
}: MediaImageProps) {
  const blurred = useMemo(() => placeholderUrl(placeholder), [placeholder]);
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null);
  const showPlaceholder = blurred !== null && loadedSrc !== src;
  return (
    <span
      className={frame({fit})}
      style={showPlaceholder ? {backgroundImage: `url("${blurred}")`} : undefined}>
      <img
        srcSet={srcSet}
        sizes={srcSet ? sizes : undefined}
        src={isLocalSource(src) ? src : undefined}
        alt={alt}
        width={width}
        height={height}
        loading={loading}
        decoding="async"
        draggable={false}
        className={picture({fit})}
        onLoad={() => setLoadedSrc(src)}
      />
    </span>
  );
}
