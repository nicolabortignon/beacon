import {type RefObject, useEffect, useRef, useState} from 'react';

/** The part of a `useInfiniteQuery` result that `useShowMore` needs. */
interface NextPageQuery {
  fetchNextPage: () => Promise<{isError: boolean}>;
}

/** What the page the reader asked for brought: where its items start in the list, or a failure. */
interface Arrival {
  firstNew: number;
  failed: boolean;
}

/** Finds the element for `key` in `list`: by default, the row React Aria marks with `data-key`. */
export type RowFinder = (list: HTMLElement, key: string) => HTMLElement | null | undefined;

const rowByKey: RowFinder = (list, key) =>
  [...list.querySelectorAll<HTMLElement>('[role="row"]')].find(
    element => element.dataset.key === key
  );

/**
 * "Show more", under a list shown a page at a time: Discover in Groups, the people directory, and
 * Saved (whose items are posts: `findRow` finds their articles instead of rows).
 *
 * Those lists are as tall as their rows, and the window scrolls, with the version at the bottom of
 * the page. So they load more when the reader asks, not as the end of the list comes near: the
 * version can always be reached, and nothing loads on its own. (S2's ListView can load more as it
 * scrolls, through `onLoadMore`, but only while it scrolls by itself. As tall as its rows, its end
 * always counts as in view, so it would load every page, one after another.)
 *
 * `showMore` is for the "Show more" button, and for "Try again" after a page failed. `controls`
 * goes on the element around them, and `list` is an element around the list, whose rows React Aria
 * marks with their `data-key`. Once the page arrives, if focus is still on those controls, or went
 * with them (the button goes with the last page), it moves to the first new row: keyboard and
 * screen reader users carry on where the new items start. If the page couldn't be loaded, focus
 * moves to "Try again". If the reader has moved on meanwhile, focus stays where they put it.
 */
export function useShowMore(
  query: NextPageQuery,
  items: readonly {id: string}[],
  list: RefObject<HTMLElement | null>,
  findRow: RowFinder = rowByKey
) {
  const controls = useRef<HTMLDivElement>(null);
  const latestItems = useRef(items);
  const [arrival, setArrival] = useState<Arrival | null>(null);
  useEffect(() => {
    latestItems.current = items;
  });
  useEffect(() => {
    if (!arrival) return;
    const isFocusOnControls = () => {
      const active = document.activeElement;
      return !active || active === document.body || Boolean(controls.current?.contains(active));
    };
    if (!isFocusOnControls()) return;
    if (arrival.failed) {
      controls.current?.querySelector<HTMLElement>('button')?.focus();
      return;
    }
    const first = latestItems.current[arrival.firstNew];
    if (first) focusRow(list, first.id, isFocusOnControls, findRow);
  }, [arrival, list, findRow]);

  function showMore() {
    const firstNew = items.length;
    void query.fetchNextPage().then(({isError}) => setArrival({firstNew, failed: isError}));
  }

  return {showMore, controls};
}

/**
 * Focuses the row for `key` in `list`. The list only draws the rows in view, and may draw rows just
 * added a moment later, so this waits a few frames for it, for as long as `isStillWanted()`.
 */
function focusRow(
  list: RefObject<HTMLElement | null>,
  key: string,
  isStillWanted: () => boolean,
  findRow: RowFinder,
  framesLeft = 10
) {
  if (!isStillWanted()) return;
  const row = list.current ? findRow(list.current, key) : undefined;
  if (row) row.focus();
  else if (framesLeft > 0) {
    requestAnimationFrame(() => focusRow(list, key, isStillWanted, findRow, framesLeft - 1));
  }
}
