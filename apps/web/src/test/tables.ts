import {emptyTable} from '../ui/table';

/**
 * Whether an S2 table's `grid` has the height a table without rows needs for its empty state to
 * show (`tableHeight`, ui/table.ts). jsdom lays nothing out, so this looks for the style's classes
 * on the box S2 sizes, the grid's parent.
 */
export function hasEmptyTableHeight(grid: HTMLElement): boolean {
  const classes = emptyTable
    .split(' ')
    .filter(name => name !== '' && !name.startsWith('-macro-static-'));
  const box = grid.parentElement;
  return box !== null && classes.length > 0 && classes.every(name => box.classList.contains(name));
}
