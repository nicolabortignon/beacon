// How a post's images are laid out, as on web: one at its own aspect ratio (at most 480 points
// high), two side by side, three as one large beside two stacked, four as 2×2, and five or more as
// 2×2 with "+N" on the last cell. Pure, so it can be unit-tested in Node.

import type { Attachment } from '@beacon/core';

/** Points between cells. */
export const GRID_GAP = 2;
/** A single image is never taller than this; a taller one is shown narrower instead. */
export const MAX_SINGLE_HEIGHT = 480;
/** Shapes beyond these are cropped to fit: panoramas to 3:1, very tall images to 1:2. */
const WIDEST = 3;
const TALLEST = 1 / 2;
/** What an image of unknown size is assumed to be. */
const DEFAULT_ASPECT = 4 / 3;
/** Cells shown before the last one says how many more there are. */
const MAX_CELLS = 4;

export interface GridCell {
  /** Which image (among the post's images) the cell shows. */
  readonly index: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  /** Images beyond this cell ("+N"); 0 except on the last cell of five or more. */
  readonly more: number;
}

export interface GridLayout {
  readonly width: number;
  readonly height: number;
  readonly cells: readonly GridCell[];
}

type Size = Pick<Attachment, 'width' | 'height'>;

function aspectOf({ width, height }: Size): number {
  if (width === null || height === null || width <= 0 || height <= 0) return DEFAULT_ASPECT;
  return Math.min(WIDEST, Math.max(TALLEST, width / height));
}

const cell = (index: number, x: number, y: number, width: number, height: number, more = 0): GridCell => ({ index, x, y, width, height, more });

export function gridLayout(images: readonly Size[], width: number, gap = GRID_GAP): GridLayout {
  const count = images.length;
  if (count === 0 || width <= 0) return { width: 0, height: 0, cells: [] };

  if (count === 1) {
    const aspect = aspectOf(images[0]!);
    const height = Math.min(MAX_SINGLE_HEIGHT, width / aspect);
    const shown = Math.min(width, height * aspect);
    return { width: shown, height, cells: [cell(0, 0, 0, shown, height)] };
  }

  const half = (width - gap) / 2;
  if (count === 2) return { width, height: half, cells: [cell(0, 0, 0, half, half), cell(1, half + gap, 0, half, half)] };

  if (count === 3) {
    // The large cell is square, and so are the two beside it: 1.5 × height + gap / 2 = width.
    const height = (2 * width - gap) / 3;
    const small = (height - gap) / 2;
    const x = height + gap;
    return { width, height, cells: [cell(0, 0, 0, height, height), cell(1, x, 0, small, small), cell(2, x, small + gap, small, small)] };
  }

  const more = count - MAX_CELLS;
  return {
    width,
    height: half * 2 + gap,
    cells: [cell(0, 0, 0, half, half), cell(1, half + gap, 0, half, half), cell(2, 0, half + gap, half, half), cell(3, half + gap, half + gap, half, half, more)],
  };
}

/** What a screen reader says for an image: its description, or which image it is. */
export function imageLabel(image: Pick<Attachment, 'altText'>, index: number, count: number): string {
  const description = image.altText.trim();
  return description !== '' ? description : `Image ${index + 1} of ${count}`;
}

/**
 * An attachment's label with something said before it: a chat message's label, when nothing else of
 * the message shows ("Ada Lovelace, 14:05: 2 photos. The team at the offsite"). As it is without one.
 */
export function prefixedLabel(prefix: string | null | undefined, label: string): string {
  const before = prefix?.trim() ?? '';
  return before === '' ? label : `${before}. ${label}`;
}

/** A post's images, for the grid and the viewer, and its files, for the rows below; each in order. */
export function splitAttachments(attachments: readonly Attachment[]): { readonly images: Attachment[]; readonly files: Attachment[] } {
  return { images: attachments.filter((item) => item.kind === 'image'), files: attachments.filter((item) => item.kind !== 'image') };
}

/**
 * The grid's width before it has been laid out: the window, no wider than the content column, less
 * the post card's padding on each side. Close enough that the card doesn't grow once it's measured.
 */
export function initialGridWidth(windowWidth: number, maxContentWidth: number, cardPadding: number): number {
  return Math.max(0, Math.min(windowWidth, maxContentWidth) - 2 * cardPadding);
}
