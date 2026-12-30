import {QueryClient} from '@tanstack/react-query';
import {createMemoryHistory, RouterProvider} from '@tanstack/react-router';
import {render} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {createAppRouter} from '../router';

/** Renders the whole app (real route tree, in-memory history) at `path`. */
export function renderApp(path = '/') {
  const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}});
  const router = createAppRouter({
    queryClient,
    history: createMemoryHistory({initialEntries: [path]})
  });
  const user = userEvent.setup();
  return {user, router, queryClient, ...render(<RouterProvider router={router} />)};
}
