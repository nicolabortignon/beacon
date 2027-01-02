import {CardContext, Skeleton} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import type {ReactNode} from 'react';
import type {RowFinder} from '../lib/useShowMore';
import {autoColumns} from './layout' with {type: 'macro'};

/*
 * CardGrid: a page of S2 cards in a grid, as tall as its cards from the first paint (Hadar). The
 * fallback `docs/plans/2027-01-02-hadar-full-width.md` names for CardView, used by the people
 * directory from 1024px.
 *
 * - The S2 gap: S2 1.9.0's `CardView` is always virtualised. Its `GridLayout` gives each card an
 *   estimated height, the square of its card size (270 to 370px at L, about the card's width), and
 *   draws only the cards within a window's height of its top; a card is measured once drawn, and
 *   the rest keep the estimate. It takes no estimate or layout options, and S2's `Card` is a grid
 *   item only inside `CardView` (the context for that is private). So a page of user cards, about
 *   190px each, was laid out 1,022px too tall at 1024 (510 at 1440), and shrank as the window
 *   scrolled: "Show more people" and the footer jumped. Considered: `CardView` (above); cards as
 *   tall as the estimate (mostly empty); a React Aria `GridList` dressed as cards (S2's card styles
 *   copied by hand).
 * - What it composes: a list (`ul`, named by `aria-label`) of standalone S2 cards (`UserCard` or
 *   `Card` with `href`, each an S2-styled link) in `autoColumns(270)`, the least width of S2's L
 *   card and `CardView`'s, with `CardView`'s 20px gap at L. The cards get size L and the cell's
 *   width from `CardContext`. A row's cards share its height, as in `CardView`. While the first
 *   page loads, S2 `Skeleton` placeholder cards; with nothing to show, the caller's empty state.
 * - Tokens: none of its own. The gap is on S2's spacing scale.
 * - Keyboard and screen readers: a list of links. Tab moves from card to card in reading order
 *   and Enter opens one; screen readers hear the list's name and size, then each card's name and
 *   description. (`CardView` was a grid: one tab stop, arrow keys. A page is 24 cards, then "Show
 *   more".) While loading, the list is `aria-busy` and its inert placeholders are hidden.
 * - Its exit: a `CardView` that can render unvirtualised, or takes an estimated card size.
 */

// CardView's spacing at L (its `minSpace`), across and down, without its margin at the edges:
// the cards line up with the page's content edge.
const grid = style({
  ...autoColumns(270),
  gap: 20,
  margin: 0,
  padding: 0,
  listStyleType: 'none'
});

// The card fills its cell, and the row's height (S2's card is `height: full`).
const cell = style({display: 'flex', minWidth: 0});

const CARDS = {size: 'L', styles: style({width: 'full'})} as const;

// The empty state takes the list's place, centred as S2's ListView and CardView centre theirs.
const emptyArea = style({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: 16
});

/** Placeholder cards while the first page loads: whole rows of two or three. */
const PLACEHOLDERS = 6;

export interface CardGridProps<T extends {id: string}> {
  /** The list's accessible name: "People in Engines". */
  'aria-label': string;
  items: readonly T[];
  /** One item's card: a standalone S2 `Card` or `UserCard` with `href`, and no other controls. */
  children: (item: T) => ReactNode;
  /** The first page is loading: placeholders, not the empty state. */
  isLoading: boolean;
  /** One placeholder card, drawn as S2's skeleton. */
  placeholder: ReactNode;
  /** Shown instead of the list once it has loaded with nothing in it. */
  emptyState: ReactNode;
}

/** A page of cards, as many across as fit, each a link (see the notes above). */
export function CardGrid<T extends {id: string}>({
  'aria-label': label,
  items,
  children,
  isLoading,
  placeholder,
  emptyState
}: CardGridProps<T>) {
  if (!isLoading && items.length === 0) return <div className={emptyArea}>{emptyState}</div>;
  return (
    <CardContext.Provider value={CARDS}>
      <ul aria-label={label} aria-busy={isLoading || undefined} className={grid}>
        {items.map(item => (
          <li key={item.id} data-key={item.id} className={cell}>
            {children(item)}
          </li>
        ))}
        {isLoading &&
          Array.from({length: PLACEHOLDERS}, (_, index) => (
            <li key={`placeholder-${index}`} aria-hidden="true" className={cell}>
              <Skeleton isLoading>{placeholder}</Skeleton>
            </li>
          ))}
      </ul>
    </CardContext.Provider>
  );
}

/** Finds the card for `key` in a CardGrid, for `useShowMore`: its link. */
export const cardByKey: RowFinder = (list, key) =>
  [...list.querySelectorAll<HTMLElement>('li[data-key]')]
    .find(item => item.dataset.key === key)
    ?.querySelector<HTMLElement>('a');
