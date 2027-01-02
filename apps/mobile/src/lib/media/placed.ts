// An image placed in a post's text (Mirfak, the plan's Decision 3): drawn where the body places it
// at the grid's single-image size, named by its alt text from the body, opening the post's viewer.
// Pure, so it can be unit-tested in Node.

import type { Attachment } from '@beacon/core';
import { gridLayout } from './grid';

type Size = Pick<Attachment, 'width' | 'height'>;

/**
 * A placed image's box in a column `width` points wide: the grid's single image (its own shape, no
 * taller than 480 points, narrower rather than cropped when it's taller), and never smaller than a
 * touch target (`minSide`) either way.
 */
export function placedImageSize(image: Size, width: number, minSide: number): { readonly width: number; readonly height: number } {
  const layout = gridLayout([image], width);
  return { width: Math.max(layout.width, minSide), height: Math.max(layout.height, minSide) };
}

/**
 * What a screen reader says for a placed image: its alt text from the post, or else the
 * attachment's description, as the grid and the viewer name it, or "Image" without either.
 */
export function placedImageLabel(alt: string, description: string, animated: boolean): string {
  const name = alt.trim() || description.trim() || 'Image';
  return animated ? `${name}, animated GIF` : name;
}

/** The hint for an image that opens the viewer, which pages through `count` images. */
export function openImagesHint(count: number): string {
  return count > 1 ? 'Opens the images full screen' : 'Opens the image full screen';
}
