// The full-screen image viewer's arithmetic: where the person is, double taps and where a double tap
// zooms to. Pure, so it can be unit-tested in Node.

/** How far a double tap zooms in. */
export const DOUBLE_TAP_ZOOM = 2.5;
/** Pinch zoom stops here. */
export const MAX_ZOOM = 4;
const DOUBLE_TAP_MS = 300;
const DOUBLE_TAP_DISTANCE = 40;

/** "Image 2 of 5": announced as the person moves between images. */
export function positionLabel(index: number, count: number): string {
  return `Image ${index + 1} of ${count}`;
}

/** The nearest image to `index` (a page position while swiping can be fractional). */
export function clampIndex(index: number, count: number): number {
  return Math.min(Math.max(0, Math.round(index)), Math.max(0, count - 1));
}

export interface Tap {
  /** Milliseconds. */
  readonly time: number;
  readonly x: number;
  readonly y: number;
}

/** True when `current` completes a double tap begun by `previous`: soon after it and close by. */
export function isDoubleTap(previous: Tap | null, current: Tap): boolean {
  if (previous === null) return false;
  return current.time - previous.time <= DOUBLE_TAP_MS && Math.hypot(current.x - previous.x, current.y - previous.y) <= DOUBLE_TAP_DISTANCE;
}

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * The part of a `width` × `height` page to zoom into for a double tap at (`x`, `y`): 2.5 times
 * closer, centred on the tap, moved inside the page near its edges.
 */
export function zoomRectAt(x: number, y: number, width: number, height: number, zoom = DOUBLE_TAP_ZOOM): Rect {
  const w = width / zoom;
  const h = height / zoom;
  const left = Math.min(Math.max(0, x - w / 2), width - w);
  const top = Math.min(Math.max(0, y - h / 2), height - h);
  return { x: left, y: top, width: w, height: h };
}
