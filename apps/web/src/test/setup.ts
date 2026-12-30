import {cleanup} from '@testing-library/react';
import {afterEach} from 'vitest';

// Testing Library only auto-cleans when the test runner exposes globals; Beacon's tests import
// from 'vitest' explicitly, so unmount rendered trees here.
afterEach(() => {
  cleanup();
});
