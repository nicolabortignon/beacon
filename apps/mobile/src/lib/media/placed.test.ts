import { describe, expect, it } from 'vitest';
import { gridLayout } from './grid';
import { openImagesHint, placedImageLabel, placedImageSize } from './placed';

describe('placedImageSize', () => {
  it('is the grid’s single image: full width at the image’s own shape', () => {
    expect(placedImageSize({ width: 1600, height: 1200 }, 344, 44)).toEqual({ width: 344, height: 258 });
  });

  it('keeps a tall image to 480 points high, narrower rather than cropped, as the grid does', () => {
    const tall = { width: 1000, height: 1500 };
    const single = gridLayout([tall], 344);
    expect(placedImageSize(tall, 344, 44)).toEqual({ width: single.width, height: 480 });
  });

  it('is never smaller than a touch target', () => {
    expect(placedImageSize({ width: 12000, height: 1000 }, 60, 44)).toEqual({ width: 60, height: 44 });
    expect(placedImageSize({ width: 1, height: 1 }, 0, 48)).toEqual({ width: 48, height: 48 });
  });
});

describe('placedImageLabel', () => {
  it('reads the image’s alt text from the post, or “Image” when it has none', () => {
    expect(placedImageLabel('The new office', '', false)).toBe('The new office');
    expect(placedImageLabel('', '', false)).toBe('Image');
  });

  it('falls back to the attachment’s description, as the grid and the viewer do', () => {
    expect(placedImageLabel('', 'The lobby', false)).toBe('The lobby');
    expect(placedImageLabel(' ', ' The lobby ', false)).toBe('The lobby');
    expect(placedImageLabel('The new office', 'The lobby', false)).toBe('The new office');
  });

  it('says when it’s an animated GIF, which plays in the viewer', () => {
    expect(placedImageLabel('Confetti', '', true)).toBe('Confetti, animated GIF');
    expect(placedImageLabel('', '', true)).toBe('Image, animated GIF');
  });
});

describe('openImagesHint', () => {
  it('says the viewer opens, with several images when the post has several', () => {
    expect(openImagesHint(1)).toBe('Opens the image full screen');
    expect(openImagesHint(3)).toBe('Opens the images full screen');
  });
});
