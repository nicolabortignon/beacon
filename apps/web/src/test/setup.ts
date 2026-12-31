import {cleanup} from '@testing-library/react';
import {afterEach, beforeEach, vi} from 'vitest';
import {closeAllToasts} from '../lib/toast';

beforeEach(() => {
  // No test may reach a real server (something could be listening on localhost). Tests that need
  // API responses stub fetch themselves; vitest restores globals after each test.
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new TypeError('Network access is disabled in tests. Stub fetch in the test.');
    })
  );
  // Browser APIs that jsdom lacks: React Aria collections (e.g. S2 menus) watch a load-more
  // sentinel, and the router scrolls the window after navigating.
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    }
  );
  vi.stubGlobal('scrollTo', () => {});
  // React Aria animates shared elements, such as the selected tab's underline, and asks running
  // animations first: jsdom has none.
  if (typeof Element !== 'undefined' && !Element.prototype.getAnimations) {
    Element.prototype.getAnimations = () => [];
  }
});

// Testing Library only auto-cleans when the test runner exposes globals; Beacon's tests import
// from 'vitest' explicitly, so unmount rendered trees here.
afterEach(() => {
  cleanup();
  // S2's toast queue is global: a toast from one test mustn't show up in the next.
  closeAllToasts();
});
