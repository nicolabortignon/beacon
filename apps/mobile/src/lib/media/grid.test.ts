import type { Attachment } from '@beacon/core';
import { describe, expect, it } from 'vitest';
import { GRID_GAP, gridLayout, imageLabel, initialGridWidth, MAX_SINGLE_HEIGHT, prefixedLabel, splitAttachments } from './grid';

const size = (width: number | null, height: number | null) => ({ width, height });
const rounded = (layout: ReturnType<typeof gridLayout>) => ({
  width: Math.round(layout.width),
  height: Math.round(layout.height),
  cells: layout.cells.map(({ index, x, y, width, height, more }) => ({ index, x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height), more })),
});

const W = 344;

describe('gridLayout', () => {
  it('has nothing to lay out without images', () => {
    expect(gridLayout([], W)).toEqual({ width: 0, height: 0, cells: [] });
  });

  it('shows one image at its own aspect ratio, full width', () => {
    expect(rounded(gridLayout([size(4032, 3024)], W))).toEqual({ width: 344, height: 258, cells: [{ index: 0, x: 0, y: 0, width: 344, height: 258, more: 0 }] });
  });

  it('keeps a tall image to 480 points high, narrower rather than cropped', () => {
    const layout = gridLayout([size(1000, 1500)], W);
    expect(layout.height).toBe(MAX_SINGLE_HEIGHT);
    expect(layout.width).toBeCloseTo(320);
    expect(layout.cells[0]!.width).toBeCloseTo(320);
  });

  it('crops only extreme shapes: panoramas to 3:1 and very tall images to 1:2', () => {
    expect(rounded(gridLayout([size(12000, 1000)], W))).toMatchObject({ width: 344, height: 115 });
    expect(rounded(gridLayout([size(500, 5000)], W))).toMatchObject({ width: 240, height: 480 });
  });

  it('assumes 4:3 when the size is unknown', () => {
    expect(rounded(gridLayout([size(null, null)], W))).toMatchObject({ width: 344, height: 258 });
  });

  it('puts two images side by side as squares', () => {
    const cell = (W - GRID_GAP) / 2;
    expect(rounded(gridLayout([size(1, 1), size(1, 1)], W))).toEqual({
      width: 344,
      height: Math.round(cell),
      cells: [
        { index: 0, x: 0, y: 0, width: 171, height: 171, more: 0 },
        { index: 1, x: 173, y: 0, width: 171, height: 171, more: 0 },
      ],
    });
  });

  it('shows three as one large image beside two stacked', () => {
    expect(rounded(gridLayout([size(1, 1), size(1, 1), size(1, 1)], W))).toEqual({
      width: 344,
      height: 229,
      cells: [
        { index: 0, x: 0, y: 0, width: 229, height: 229, more: 0 },
        { index: 1, x: 231, y: 0, width: 113, height: 113, more: 0 },
        { index: 2, x: 231, y: 115, width: 113, height: 113, more: 0 },
      ],
    });
  });

  it('shows four as a 2×2 grid', () => {
    expect(rounded(gridLayout(Array.from({ length: 4 }, () => size(1, 1)), W))).toEqual({
      width: 344,
      height: 344,
      cells: [
        { index: 0, x: 0, y: 0, width: 171, height: 171, more: 0 },
        { index: 1, x: 173, y: 0, width: 171, height: 171, more: 0 },
        { index: 2, x: 0, y: 173, width: 171, height: 171, more: 0 },
        { index: 3, x: 173, y: 173, width: 171, height: 171, more: 0 },
      ],
    });
  });

  it('shows five or more as a 2×2 grid, the last cell saying how many more there are', () => {
    for (const count of [5, 7, 10]) {
      const layout = gridLayout(Array.from({ length: count }, () => size(1, 1)), W);
      expect(layout.cells.map((cell) => cell.index)).toEqual([0, 1, 2, 3]);
      expect(layout.cells.map((cell) => cell.more)).toEqual([0, 0, 0, count - 4]);
    }
  });
});

const image = (id: string, overrides: Partial<Attachment> = {}): Attachment => ({
  id,
  kind: 'image',
  name: `${id}.jpg`,
  contentType: 'image/jpeg',
  size: 1,
  width: 10,
  height: 10,
  animated: false,
  placeholder: null,
  altText: '',
  urls: { full: `/api/v1/media/${id}/full`, large: null, thumb: null },
  ...overrides,
});

describe('imageLabel', () => {
  it('reads the description, or says which image it is', () => {
    expect(imageLabel(image('a', { altText: '  The team at the offsite ' }), 0, 3)).toBe('The team at the offsite');
    expect(imageLabel(image('a'), 1, 5)).toBe('Image 2 of 5');
  });
});

describe('prefixedLabel', () => {
  it('says a chat message’s label before its first attachment’s, when nothing else says it', () => {
    expect(prefixedLabel('Ada Lovelace, 14:05: 2 photos', 'The team at the offsite')).toBe('Ada Lovelace, 14:05: 2 photos. The team at the offsite');
    expect(prefixedLabel(null, 'Image 1 of 2')).toBe('Image 1 of 2');
    expect(prefixedLabel(undefined, 'Image 1 of 2')).toBe('Image 1 of 2');
    expect(prefixedLabel(' ', 'Image 1 of 2')).toBe('Image 1 of 2');
  });
});

describe('splitAttachments', () => {
  it('keeps images for the grid and files for the rows, each in order', () => {
    const file = image('f', { kind: 'file', contentType: 'application/pdf', width: null, height: null });
    const { images, files } = splitAttachments([image('a'), file, image('b')]);
    expect(images.map((item) => item.id)).toEqual(['a', 'b']);
    expect(files.map((item) => item.id)).toEqual(['f']);
  });
});

describe('initialGridWidth', () => {
  it('guesses the width a post card gives its images before it has been laid out, so the card doesn’t grow', () => {
    expect(initialGridWidth(390, 520, 16)).toBe(358);
    expect(initialGridWidth(1024, 520, 16)).toBe(488);
    expect(initialGridWidth(20, 520, 16)).toBe(0);
  });
});
