import {vi} from 'vitest';

interface Observer {
  callback: IntersectionObserverCallback;
  targets: Set<Element>;
  instance: IntersectionObserver;
}

/**
 * Replaces IntersectionObserver (which jsdom lacks) with one a test drives: `scrollIntoView`
 * reports elements as having come into view, as if the reader had scrolled to them.
 */
export function watchIntersections() {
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

  function report(matches: (target: Element) => boolean) {
    for (const observer of [...observers]) {
      const entries = [...observer.targets]
        .filter(matches)
        .map(target => ({isIntersecting: true, target}) as unknown as IntersectionObserverEntry);
      if (entries.length > 0) observer.callback(entries, observer.instance);
    }
  }

  return {
    /** Reports `element` (or anything inside it) as visible. */
    scrollIntoView(element: Element) {
      report(target => element === target || element.contains(target));
    },
    /** Reports everything being watched as visible. */
    scrollEverywhere() {
      report(() => true);
    }
  };
}
