import {vi} from 'vitest';

interface Observer {
  callback: IntersectionObserverCallback;
  targets: Set<Element>;
  instance: IntersectionObserver;
}

/**
 * Replaces IntersectionObserver with one a test drives by how much of an element is on screen,
 * for code that cares about the share (see posts/useInView.ts). intersection.ts covers the simpler
 * "has it come into view" case.
 */
export function watchVisibility() {
  const observers = new Set<Observer>();
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(callback: IntersectionObserverCallback) {
        const observer: Observer = {
          callback,
          targets: new Set(),
          instance: this as unknown as IntersectionObserver
        };
        observers.add(observer);
        Object.assign(this, {
          observe: (target: Element) => observer.targets.add(target),
          unobserve: (target: Element) => observer.targets.delete(target),
          disconnect: () => observers.delete(observer),
          takeRecords: () => []
        });
      }
    }
  );

  return {
    /**
     * Reports `element` as `ratio` of it on screen (0: off screen), the element `height` pixels
     * tall in a viewport `viewport` pixels tall.
     */
    show(element: Element, ratio = 1, {height = 400, viewport = 800} = {}) {
      for (const observer of [...observers]) {
        if (!observer.targets.has(element)) continue;
        const entry = {
          target: element,
          isIntersecting: ratio > 0,
          intersectionRatio: ratio,
          boundingClientRect: {height},
          intersectionRect: {height: height * ratio},
          rootBounds: {height: viewport},
          time: performance.now()
        } as unknown as IntersectionObserverEntry;
        observer.callback([entry], observer.instance);
      }
    },
    /** Whether anything is watching `element`. */
    isWatched(element: Element): boolean {
      return [...observers].some(observer => observer.targets.has(element));
    }
  };
}
