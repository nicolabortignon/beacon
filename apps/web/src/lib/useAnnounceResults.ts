import {useEffect, useRef} from 'react';
import {announce} from '../ui/announce';

/**
 * Says how many results a filtered list found, once its filters change and the first page
 * arrives, so screen reader users know the table changed under them: `none` when nothing
 * matches, otherwise `some(count)`, with ", and more to show" while there are more pages. The
 * list a page opens with isn't announced: nothing changed under anyone.
 */
export function useAnnounceResults(
  filters: object,
  count: number | undefined,
  hasMore: boolean,
  {none, some}: {none: string; some: (count: number) => string}
) {
  const key = JSON.stringify(filters);
  const announced = useRef<string | null>(null);
  useEffect(() => {
    if (count === undefined) return;
    if (announced.current === null) {
      announced.current = key;
      return;
    }
    if (announced.current === key) return;
    announced.current = key;
    announce(count === 0 ? none : `${some(count)}${hasMore ? ', and more to show' : ''}.`);
  }, [key, count, hasMore, none, some]);
}
