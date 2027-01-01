import {useEffect, useRef, useState} from 'react';

/**
 * Calls `onVisible` when the element (given through the returned ref callback) scrolls within
 * `rootMargin` of the viewport, and again each time it comes back into view. Does nothing while
 * `enabled` is false.
 */
export function useInView(
  onVisible: () => void,
  {enabled = true, rootMargin = '0px'}: {enabled?: boolean; rootMargin?: string} = {}
): (element: Element | null) => void {
  const [element, setElement] = useState<Element | null>(null);
  const callback = useRef(onVisible);
  useEffect(() => {
    callback.current = onVisible;
  });
  useEffect(() => {
    if (!element || !enabled) return;
    const observer = new IntersectionObserver(
      entries => {
        if (entries.some(entry => entry.isIntersecting)) callback.current();
      },
      {rootMargin}
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [element, enabled, rootMargin]);
  return setElement;
}
