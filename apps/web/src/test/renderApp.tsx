import {createMemoryHistory, RouterProvider} from '@tanstack/react-router';
import {render} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {JSXElementConstructor, ReactNode} from 'react';
import {createQueryClient} from '../lib/queryClient';
import {preloadComposer} from '../composer';
import {createAppRouter, preloadPages} from '../router';
import {type MockApiOptions, mockApi} from './mockApi';

// Pages are loaded lazily. Loading them all once, before any test runs, keeps that time out of
// each test's own timeouts.
await Promise.all([preloadPages(), preloadComposer()]);

interface RenderAppOptions extends MockApiOptions {
  /** Wraps the whole app, for providers the real app mounts above the router. */
  wrapper?: JSXElementConstructor<{children: ReactNode}>;
}

/**
 * Renders the whole app (real route tree, in-memory history) at `path`, against a mock Beacon
 * server: by default setup is complete and the organisation's owner is signed in.
 */
export function renderApp(path = '/', {wrapper, ...options}: RenderAppOptions = {}) {
  const api = mockApi(options);
  // No retries in tests: failures show at once, and nothing keeps running after the test.
  const queryClient = createQueryClient({maxRetries: 0});
  const router = createAppRouter({
    queryClient,
    history: createMemoryHistory({initialEntries: [path]})
  });
  const user = userEvent.setup();
  return {api, user, router, queryClient, ...render(<RouterProvider router={router} />, {wrapper})};
}
