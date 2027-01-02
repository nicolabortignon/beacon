import type {Attachment} from '@beacon/core';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {SingleImage} from './ImageGrid';

// S2 gap: Spectrum 2 has no image that opens a lightbox (its Image only shows one, without a
// placeholder or a press), so a placed image is the grid's single image (a React Aria Button
// around MediaImage, as ImageGrid draws a post's only image), in the flow of the text.

const block = style({display: 'flex', minWidth: 0});

export interface PlacedImageProps {
  /** One of the post's image attachments. */
  image: Attachment;
  /** The image block's alt text. */
  alt: string;
  /** Opens it in the viewer. */
  onOpen: () => void;
  /** The pointer or focus has reached it: a chance to get the viewer ready. */
  onReach?: () => void;
}

/**
 * An image a post's body places (Mirfak): where the writer put it, at its large size and its own
 * shape, no taller than 480 pixels. A button named by its alt text, or the attachment's description
 * when the block has none, as the grid and the viewer name it ("Image" without either), which
 * opens the viewer. Animated GIFs show as a still, marked "GIF", as in the grid.
 */
export function PlacedImage({image, alt, onOpen, onReach}: PlacedImageProps) {
  const description = alt.trim() || image.altText.trim();
  let name = description === '' ? 'Image' : description;
  if (image.animated) name += ', GIF';
  return (
    <div className={block} onPointerEnter={onReach} onFocus={onReach}>
      <SingleImage image={image} name={name} onOpen={onOpen} />
    </div>
  );
}
