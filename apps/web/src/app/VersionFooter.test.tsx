import type {Health} from '@beacon/api';
import {QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';
import {createQueryClient} from '../lib/queryClient';
import {sessionQueryKey} from '../lib/session';
import {healthQueryKey} from '../lib/useHealth';
import {admin, member, owner, sessionFor} from '../test/fixtures';
import {VersionFooter} from './VersionFooter';

const health: Health = {
  status: 'ok',
  name: 'Beacon',
  version: '0.0.1',
  commit: '0123456789abcdef0123456789abcdef01234567',
  startedAt: '2026-12-30T12:00:00Z'
};

/** Renders the footer; `signedIn` puts a session in the cache, as the route guards do. */
function renderFooter({signedIn = false, as = owner} = {}) {
  const queryClient = createQueryClient({maxRetries: 0});
  if (signedIn) queryClient.setQueryData(sessionQueryKey, sessionFor(as));
  const result = render(
    <QueryClientProvider client={queryClient}>
      <VersionFooter />
    </QueryClientProvider>
  );
  return {queryClient, ...result};
}

function stubHealth(answer: Health = health) {
  const fetch = vi.fn(async (_request: Request) => Response.json(answer));
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

describe('VersionFooter', () => {
  it("shows the server's version and short commit from /api/health, as text when signed out", async () => {
    const fetch = stubHealth();

    renderFooter();

    expect(await screen.findByText('Beacon 0.0.1 · 0123456')).toBeDefined();
    expect(fetch.mock.calls[0]?.[0].url).toBe(`${window.location.origin}/api/health`);
    // What's new is inside the app frame, so the sign-in and setup screens don't link to it.
    expect(screen.queryByRole('link')).toBeNull();
  });

  it("links the version and commit to What's new for someone signed in", async () => {
    const fetch = stubHealth();

    renderFooter({signedIn: true});

    const link = await screen.findByRole('link', {name: "Beacon 0.0.1, build 0123456, what's new"});
    expect(link.textContent).toBe('Beacon 0.0.1 · 0123456');
    expect(link.getAttribute('href')).toBe('/changelog');
    // The session comes from the cache: the footer never asks the server about it.
    expect(fetch.mock.calls.map(([request]) => new URL(request.url).pathname)).toEqual([
      '/api/health'
    ]);
  });

  it('leaves the commit out when the server reports none', async () => {
    stubHealth({...health, commit: ''});

    const {unmount} = renderFooter();
    expect((await screen.findByText(/^Beacon 0\.0\.1/)).textContent).toBe('Beacon 0.0.1');
    unmount();

    renderFooter({signedIn: true});
    expect(await screen.findByRole('link', {name: "Beacon 0.0.1, what's new"})).toBeDefined();
  });

  it('renders nothing when the server cannot be reached', async () => {
    // The test setup makes every fetch fail, as it would with the server down.
    const {container, queryClient} = renderFooter({signedIn: true});

    await waitFor(() => expect(queryClient.getQueryState(healthQueryKey)?.status).toBe('error'));
    expect(container.textContent).toBe('');
  });

  it('renders nothing when the server answers with an error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('Bad gateway', {status: 502})));

    const {container, queryClient} = renderFooter();

    await waitFor(() => expect(queryClient.getQueryState(healthQueryKey)?.status).toBe('error'));
    expect(container.textContent).toBe('');
  });
  it('links owners and admins to the Current deployment page (Nunki)', async () => {
    stubHealth();
    for (const who of [owner, admin]) {
      const {unmount} = renderFooter({signedIn: true, as: who});
      const link = await screen.findByRole('link', {name: 'Current deployment'});
      expect(link.getAttribute('href')).toBe('/admin/deployment');
      unmount();
    }
  });

  it('offers members, and the sign-in screen, no Current deployment link', async () => {
    stubHealth();
    const {unmount} = renderFooter({signedIn: true, as: member});
    await screen.findByRole('link', {name: "Beacon 0.0.1, build 0123456, what's new"});
    expect(screen.queryByRole('link', {name: 'Current deployment'})).toBeNull();
    unmount();

    renderFooter();
    await screen.findByText('Beacon 0.0.1 · 0123456');
    expect(screen.queryByRole('link', {name: 'Current deployment'})).toBeNull();
  });
});
