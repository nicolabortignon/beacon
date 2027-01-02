import {orgLogo} from '@beacon/core';
import {screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {setupQueryKey} from '../lib/session';
import {renderComponent} from '../test/renderComponent';
import {AuthLayout} from './AuthLayout';

const LOGO = orgLogo('0190a5d2-0000-7000-8000-00000000a001');

describe('AuthLayout', () => {
  it("shows the organisation's logo at 64px beside its name, and names it in the title", async () => {
    renderComponent(<AuthLayout title="Sign in" heading="Sign in" />, {
      user: null,
      orgName: 'Example Ltd',
      orgLogo: LOGO
    });

    const card = screen.getByRole('main');
    expect(await within(card).findByText('Example Ltd')).toBeDefined();
    expect(card.querySelector('img')?.getAttribute('width')).toBe('64');
    expect(within(card).getByRole('heading', {level: 1, name: 'Sign in'})).toBeDefined();
    await waitFor(() => expect(document.title).toBe('Sign in · Example Ltd'));
  });

  it("shows Beacon's wordmark, and Beacon in the title, before there is an organisation", async () => {
    const {queryClient} = renderComponent(<AuthLayout title="Set up" heading="Set up Beacon" />, {
      user: null,
      needsSetup: true
    });
    await waitFor(() => expect(queryClient.getQueryData(setupQueryKey)).toBeDefined());

    const card = screen.getByRole('main');
    expect(within(card).getByText('Beacon')).toBeDefined();
    expect(card.querySelector('img')).toBeNull();
    expect(document.title).toBe('Set up · Beacon');
  });
});
