import {createMemoryHistory, RouterProvider} from '@tanstack/react-router';
import {render} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {createQueryClient} from '../lib/queryClient';
import {createAppRouter} from '../router';

/** Renders the whole app (real route tree, in-memory history) at `path`. */
export function renderApp(path = '/') {
  // No retries in tests: failures show at once, and nothing keeps running after the test.
  const queryClient = createQueryClient({maxRetries: 0});
  const router = createAppRouter({
    queryClient,
    history: createMemoryHistory({initialEntries: [path]})
  });
  const user = userEvent.setup();
  return {user, router, queryClient, ...render(<RouterProvider router={router} />)};
}
