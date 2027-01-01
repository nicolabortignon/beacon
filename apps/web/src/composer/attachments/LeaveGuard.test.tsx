import {Provider} from '@react-spectrum/s2';
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider
} from '@tanstack/react-router';
import {act, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {describe, expect, it, vi} from 'vitest';
import {signOutWhenReady} from '../../lib/beforeSignOut';
import {LeaveGuard, type LeaveGuardProps} from './LeaveGuard';

/** The guard on a page of its own, under a router, as the composer has it. */
async function renderGuard(props: LeaveGuardProps) {
  const rootRoute = createRootRoute({
    component: () => (
      <Provider locale="en-GB">
        <p>Writing a post</p>
        <LeaveGuard {...props} />
      </Provider>
    )
  });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({initialEntries: ['/']})
  });
  const user = userEvent.setup();
  render(<RouterProvider router={router} />);
  await screen.findByText('Writing a post');
  return {user};
}

describe('LeaveGuard', () => {
  it('signs out once told to, even when giving up what was waiting throws straight away', async () => {
    const onLeave = vi.fn((): Promise<unknown> => {
      throw new Error('The uploads were already gone.');
    });
    const {user} = await renderGuard({what: 'post', when: true, hasFailed: false, onLeave});
    const signOut = vi.fn();

    act(() => signOutWhenReady(signOut));
    const question = await screen.findByRole('alertdialog', {name: 'Sign out without posting?'});
    await user.click(within(question).getByRole('button', {name: 'Sign out'}));

    await waitFor(() => expect(signOut).toHaveBeenCalledTimes(1));
    expect(onLeave).toHaveBeenCalledTimes(1);
  });
});
