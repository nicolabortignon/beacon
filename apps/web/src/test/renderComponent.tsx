import {Provider, ToastContainer} from '@react-spectrum/s2';
import {QueryClientProvider} from '@tanstack/react-query';
import {render} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {ReactNode} from 'react';
import {createQueryClient} from '../lib/queryClient';
import {type MockApiOptions, mockApi} from './mockApi';

/**
 * Renders one component, outside the router, with what pages give it: a query client, S2's
 * Provider (British English) and the toast container. The mock Beacon server answers its
 * requests.
 */
export function renderComponent(ui: ReactNode, options: MockApiOptions = {}) {
  const api = mockApi(options);
  const queryClient = createQueryClient({maxRetries: 0});
  const user = userEvent.setup();
  const result = render(
    <QueryClientProvider client={queryClient}>
      <Provider locale="en-GB">
        {ui}
        <ToastContainer placement="bottom" />
      </Provider>
    </QueryClientProvider>
  );
  return {api, user, queryClient, ...result};
}
