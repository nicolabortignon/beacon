import {screen} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {renderApp} from '../test/renderApp';

describe('useSignOut', () => {
  it('goes to sign in even when something on the page would stop a change of page', async () => {
    const {user, router} = renderApp('/groups');
    await screen.findByRole('heading', {level: 1, name: 'Groups'});
    // Whatever it is, it has no say once the session has gone.
    const unblock = router.history.block({blockerFn: () => true, enableBeforeUnload: false});

    try {
      await user.click(screen.getByRole('button', {name: 'Account'}));
      await user.click(await screen.findByRole('menuitem', {name: 'Sign out'}));

      expect(await screen.findByRole('heading', {level: 1, name: 'Sign in'})).toBeDefined();
      expect(router.state.location.pathname).toBe('/sign-in');
    } finally {
      unblock();
    }
  });
});
