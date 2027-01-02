import type {SetupStatus} from '@beacon/core';
import {act, waitFor} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {setupQueryKey} from '../lib/session';
import {renderComponent} from '../test/renderComponent';
import {DocumentTitle} from './DocumentTitle';

describe('DocumentTitle', () => {
  it('names the page, then the organisation', async () => {
    renderComponent(<DocumentTitle page="Home" />, {orgName: 'Example Ltd'});

    await waitFor(() => expect(document.title).toBe('Home · Example Ltd'));
  });

  it('names Beacon before the organisation has a name', async () => {
    const {queryClient} = renderComponent(<DocumentTitle page="Set up Beacon" />, {
      needsSetup: true
    });
    await waitFor(() => expect(queryClient.getQueryData(setupQueryKey)).toBeDefined());

    expect(document.title).toBe('Set up Beacon · Beacon');
  });

  it('follows a rename without reloading', async () => {
    const {queryClient} = renderComponent(<DocumentTitle page="Home" />, {orgName: 'Example Ltd'});
    await waitFor(() => expect(document.title).toBe('Home · Example Ltd'));

    // As the admin page does once the organisation is renamed.
    act(() => {
      queryClient.setQueryData<SetupStatus>(setupQueryKey, {
        needsSetup: false,
        orgName: 'Example Group',
        orgLogo: null
      });
    });

    await waitFor(() => expect(document.title).toBe('Home · Example Group'));
  });
});
