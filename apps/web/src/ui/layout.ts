// Beacon's layout measures, in one place (Hadar, docs/plans/2027-01-02-hadar-full-width.md): the
// readable line length, a grid of like items, and the page's side padding. Page widths themselves
// (the 800px reading column, the 560px form, the side column) live only in `app/PageLayout.tsx`.
//
// - S2 gap: S2 1.9.0 has no column grid or measure (Spectrum's grid pages were placeholders,
//   playbook §2.3), so these are plain CSS for the style macro.
// - Tokens: S2's spacing scale for the page padding (16, then 32 from `md`) and breakpoints.
// - Exit: an S2 layout grid or text measure.
//
// This module is a build-time macro, like `ui/meta.ts`: the style macro only accepts values it can
// work out while building, and a macro's result is one. Import it with the macro attribute and
// spread the result into `style()`:
//
//   import {measure} from '../ui/layout' with {type: 'macro'};
//   const bio = style({font: 'body', color: 'body', ...measure()});
//
// It runs in Node while building, so it must not import anything.

/**
 * The readable measure, one for all running text: 72ch, the owner's 72 per line (2027-01-02).
 * `ch` is the width of "0", wider than an average letter, so a line holds about 80 characters of
 * Switzer.
 */
const MEASURE = '72ch';

/**
 * A readable line length for a block of running text, to spread into `style()`: at most 72ch.
 * With `within` (a CSS length, such as `'85%'`), the smaller of the two: `measure('85%')` caps a
 * chat bubble at 85% of its thread, and at the measure on a wide one.
 *
 * Text blocks only: paragraphs, descriptions, bios, excerpts. Not code, images, tables or whole
 * columns.
 */
export function measure(within?: string) {
  const maxWidth: `[${string}]` = within ? `[min(${within}, ${MEASURE})]` : `[${MEASURE}]`;
  return {maxWidth} as const;
}

/**
 * A grid of like items (cards, facts, reports) in as many columns of at least `min` px as fit, to
 * spread into `style()`. `min(100%, …)` keeps one track from widening the page where the grid is
 * narrower than `min` (at 320px, layout rule 5). The gap stays with the caller.
 */
export function autoColumns(min: number) {
  if (!Number.isFinite(min) || min <= 0) {
    throw new Error(`autoColumns needs a width in px above 0, not ${min}`);
  }
  return {
    display: 'grid',
    gridTemplateColumns: `repeat(auto-fill, minmax(min(100%, ${min / 16}rem), 1fr))`
  } as const;
}

/**
 * The page's side padding, to spread into `style()`, for the few pieces that line up with a
 * page's content edge outside `PageLayout`: the settings navigation below `lg`, the Admin tab
 * list, the chat panes.
 */
export function pageInset() {
  return {paddingX: {default: 16, md: 32}} as const;
}
