import {emptyTable} from '../ui/table';
import {hasStyle} from './styles';

/**
 * Whether an S2 table's `grid` has the height a table without rows needs for its empty state to
 * show (`tableHeight`, ui/table.ts): the style is on the box S2 sizes, the grid's parent.
 */
export function hasEmptyTableHeight(grid: HTMLElement): boolean {
  return hasStyle(grid.parentElement, emptyTable);
}
