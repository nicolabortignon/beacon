import type {Health} from '@beacon/api';
import {QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';
import {createQueryClient} from '../lib/queryClient';
import {healthQueryKey} from '../lib/useHealth';
import {VersionFooter} from './VersionFooter';

const health: Health = {
  status: 'ok',
  name: 'Beacon',
  version: '0.0.1',
  commit: '0123456789abcdef0123456789abcdef01234567',
  startedAt: '2026-12-30T12:00:00Z'
};

function renderFooter() {
  const queryClient = createQueryClient({maxRetries: 0});
  const result = render(
    <QueryClientProvider client={queryClient}>
      <VersionFooter />
    </QueryClientProvider>
  );
  return {queryClient, ...result};
}

describe('VersionFooter', () => {
  it("shows the server's version and short commit from /api/health", async () => {
    const fetch = vi.fn(async (_request: Request) => Response.json(health));
    vi.stubGlobal('fetch', fetch);

    renderFooter();

    expect(await screen.findByText('Beacon 0.0.1 · 0123456')).toBeDefined();
    expect(fetch.mock.calls[0]?.[0].url).toBe(`${window.location.origin}/api/health`);
  });

  it('renders nothing when the server cannot be reached', async () => {
    // The test setup makes every fetch fail, as it would with the server down.
    const {container, queryClient} = renderFooter();

    await waitFor(() => expect(queryClient.getQueryState(healthQueryKey)?.status).toBe('error'));
    expect(container.textContent).toBe('');
  });

  it('renders nothing when the server answers with an error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('Bad gateway', {status: 502})));

    const {container, queryClient} = renderFooter();

    await waitFor(() => expect(queryClient.getQueryState(healthQueryKey)?.status).toBe('error'));
    expect(container.textContent).toBe('');
  });
});
