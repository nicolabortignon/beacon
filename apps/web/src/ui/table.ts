/**
 * The height of an S2 `TableView` without rows (Beacon's tables have no height of their own:
 * layout rule 1, and "Show more" loads the next page).
 *
 * S2 1.9.0 draws a table's empty state and its first-load spinner inside the table, in a box its
 * layout sizes to the table's own height less 80px (`S2TableLayout`). A table with no height and no
 * rows is then as tall as its border: 2px, with the `renderEmptyState` message in the page but cut
 * off (the moderation queue, and Admin › People and Groups with a search that finds no one). So a
 * table with no rows gets a height, as S2 asks of its tables: 240px, which holds an
 * `IllustratedMessage` of a heading and three lines of text at 320px wide. It's a height, not a
 * `minHeight`: S2's grid is `height: 100%` of the box, which a minimum alone doesn't give it. The
 * style macro's sizes follow S2's touch scale (300px there) and the reader's text size.
 */
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};

export const emptyTable = style({height: 240});

/** `styles` for an S2 `TableView` showing `rowCount` rows: a height of its own when there are none. */
export function tableHeight(rowCount: number): typeof emptyTable | undefined {
  return rowCount === 0 ? emptyTable : undefined;
}
