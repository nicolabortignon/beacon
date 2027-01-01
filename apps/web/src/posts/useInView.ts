import {useEffect, useRef, useState} from 'react';

export interface InViewOptions {
  enabled?: boolean;
  rootMargin?: string;
  /**
   * How much of the element must be on screen: a share of it, or, for an element taller than the
   * screen, that share of the screen. 0 (the default): any of it.
   */
  visibleFraction?: number;
  /** How long it must stay that way, in milliseconds. 0 (the default): no time at all. */
  visibleMs?: number;
}

/**
 * The ratios at which the observer reports. The small ones are for elements many screens tall,
 * which fill the screen while only a sliver of them is on it.
 */
function thresholdsFor(fraction: number): number[] {
  return [...new Set([0, 0.01, 0.02, 0.05, 0.1, 0.25, fraction, 0.75, 1])].sort((a, b) => a - b);
}

function isVisibleEnough(entry: IntersectionObserverEntry, fraction: number): boolean {
  if (!entry.isIntersecting) return false;
  if (fraction <= 0 || entry.intersectionRatio >= fraction) return true;
  const screen = entry.rootBounds?.height ?? 0;
  return screen > 0 && entry.intersectionRect.height >= fraction * screen;
}

/**
 * Calls `onVisible` when the element (given through the returned ref callback) scrolls within
 * `rootMargin` of the viewport, and again each time it comes back into view. With
 * `visibleFraction` and `visibleMs`, only once that much of it has been on screen that long. Does
 * nothing while `enabled` is false.
 */
export function useInView(
  onVisible: () => void,
  {enabled = true, rootMargin = '0px', visibleFraction = 0, visibleMs = 0}: InViewOptions = {}
): (element: Element | null) => void {
  const [element, setElement] = useState<Element | null>(null);
  const callback = useRef(onVisible);
  useEffect(() => {
    callback.current = onVisible;
  });
  useEffect(() => {
    if (!element || !enabled) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new IntersectionObserver(
      entries => {
        if (visibleFraction <= 0 && visibleMs <= 0) {
          if (entries.some(entry => entry.isIntersecting)) callback.current();
          return;
        }
        const latest = entries.at(-1);
        if (latest && isVisibleEnough(latest, visibleFraction)) {
          timer ??= setTimeout(() => {
            timer = undefined;
            callback.current();
          }, visibleMs);
        } else {
          clearTimeout(timer);
          timer = undefined;
        }
      },
      {rootMargin, threshold: visibleFraction > 0 ? thresholdsFor(visibleFraction) : 0}
    );
    observer.observe(element);
    return () => {
      observer.disconnect();
      clearTimeout(timer);
    };
  }, [element, enabled, rootMargin, visibleFraction, visibleMs]);
  return setElement;
}
