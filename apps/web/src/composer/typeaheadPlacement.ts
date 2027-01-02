/** How close the suggestions may come to either side of the screen. */
export const VIEWPORT_MARGIN = 16;

/**
 * How far to move the suggestions sideways so they stay on screen, `margin` from each side. Lexical
 * puts them at the caret, which near the end of a line on a phone pushes a 320px list off the right
 * edge and makes the whole page scroll sideways. When the list is wider than the room, its start
 * stays in view.
 */
export function horizontalShift(
  rect: {left: number; right: number},
  viewportWidth: number,
  margin = VIEWPORT_MARGIN
): number {
  if (rect.right > viewportWidth - margin) {
    return Math.max(viewportWidth - margin - rect.right, margin - rect.left);
  }
  if (rect.left < margin) return margin - rect.left;
  return 0;
}
