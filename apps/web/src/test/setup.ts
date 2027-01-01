import {cleanup} from '@testing-library/react';
import {afterEach, beforeEach, vi} from 'vitest';
import {closeAllToasts} from '../lib/toast';
import {resetAnnouncer} from '../ui/announce';
import {installFakeWebSocket} from './fakeWebSocket';

// Browser APIs the composer's editor (Lexical) relies on, set before any test imports it.
if (typeof window !== 'undefined') {
  // Lexical takes typing from `beforeinput` events only where InputEvent has getTargetRanges, as
  // in the browsers Beacon supports. Without it, typed text would never reach the editor.
  if (!('getTargetRanges' in InputEvent.prototype)) {
    Object.defineProperty(InputEvent.prototype, 'getTargetRanges', {
      configurable: true,
      value: () => []
    });
  }
  // jsdom has no layout. Lexical measures the caret's range to keep it in view, and places
  // suggestions next to it.
  if (!('getBoundingClientRect' in Range.prototype)) {
    Object.defineProperty(Range.prototype, 'getBoundingClientRect', {
      configurable: true,
      value: () => document.createElement('div').getBoundingClientRect()
    });
  }
  if (!('getClientRects' in Range.prototype)) {
    Object.defineProperty(Range.prototype, 'getClientRects', {
      configurable: true,
      value: () => document.createElement('div').getClientRects()
    });
  }
  // Nor scrolling: the editor's suggestions keep the highlighted one in view.
  if (!('scrollIntoView' in Element.prototype)) {
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      configurable: true,
      value: () => {}
    });
  }
}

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
  // sentinel, the composer's suggestions follow the editor's size, and the router scrolls the
  // window after navigating.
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
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  vi.stubGlobal('scrollTo', () => {});
  // Nor may the app's realtime connection (live/): jsdom's WebSocket would really connect. Tests
  // play the server through test/fakeWebSocket.ts.
  installFakeWebSocket();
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
  // So is the announcer's live region: a message from one test mustn't be heard in the next.
  resetAnnouncer();
  // And this device's theme choice (lib/themePreference.ts), in localStorage and on <html>.
  if (typeof window !== 'undefined') {
    localStorage.clear();
    delete document.documentElement.dataset.colorScheme;
  }
});
