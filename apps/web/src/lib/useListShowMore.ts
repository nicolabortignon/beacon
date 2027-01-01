import {type RefObject, useEffect, useRef, useState} from 'react';

/** The part of a `useInfiniteQuery` result that `useListShowMore` needs. */
interface NextPageQuery {
  fetchNextPage: () => Promise<{isError: boolean}>;
}

/** What the page the reader asked for brought: where its items start in the list, or a failure. */
interface Arrival {
  firstNew: number;
  failed: boolean;
}

/**
 * "Show more" under a plain list (`list` is the `<ul>` or `<ol>`, one item per child), as
 * `useShowMore` is for React Aria's grids: more load when the reader asks, never as they scroll.
 *
 * `showMore` is for the button, and `controls` goes on the element around it. Once the page
 * arrives, if focus is still on those controls, or went with them (the button goes with the last
 * page), it moves to the first link or button in the first new item (or the item itself): keyboard
 * and screen reader users carry on where the new items start. If the page couldn't be loaded,
 * focus goes back to the controls' button. If the reader has moved on meanwhile, focus stays where
 * they put it.
 */
export function useListShowMore(query: NextPageQuery, list: RefObject<HTMLElement | null>) {
  const controls = useRef<HTMLDivElement>(null);
  const [arrival, setArrival] = useState<Arrival | null>(null);
  useEffect(() => {
    if (!arrival) return;
    const isFocusOnControls = () => {
      const active = document.activeElement;
      return (
        !active ||
        active === document.body ||
        !active.isConnected ||
        Boolean(controls.current?.contains(active))
      );
    };
    if (!isFocusOnControls()) return;
    if (arrival.failed) {
      controls.current?.querySelector<HTMLElement>('button')?.focus();
      return;
    }
    focusItem(list, arrival.firstNew, isFocusOnControls);
  }, [arrival, list]);

  function showMore() {
    const firstNew = list.current?.children.length ?? 0;
    void query.fetchNextPage().then(({isError}) => setArrival({firstNew, failed: isError}));
  }

  return {showMore, controls};
}

/**
 * Focuses what's focusable in item `index` of `list`, waiting a few frames for it to be drawn, for
 * as long as `isStillWanted()`.
 */
function focusItem(
  list: RefObject<HTMLElement | null>,
  index: number,
  isStillWanted: () => boolean,
  framesLeft = 10
) {
  if (!isStillWanted()) return;
  const item = list.current?.children[index];
  if (item instanceof HTMLElement) {
    const target = item.querySelector<HTMLElement>('a[href], button:not([disabled])');
    if (target) target.focus();
    else {
      item.tabIndex = -1;
      item.focus();
    }
  } else if (framesLeft > 0) {
    requestAnimationFrame(() => focusItem(list, index, isStillWanted, framesLeft - 1));
  }
}
