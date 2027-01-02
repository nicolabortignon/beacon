import type {AdminPerson, User} from '@beacon/core';
import {screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {formatDateTime} from '../lib/format';
import {admin, member, owner} from '../test/fixtures';
import {type MockRoutes, problem} from '../test/mockApi';
import {listed, peopleRoutes, RESET_EXPIRES_AT, RESET_URL} from '../test/peopleAdminFixtures';
import {renderApp} from '../test/renderApp';

/** Admin › People with Maya (owner), Priya (admin) and Theo (member). */
function renderPeople({user = owner, routes = {}}: {user?: User; routes?: MockRoutes} = {}) {
  const people: AdminPerson[] = [listed(owner), listed(admin), listed(member)];
  const server = peopleRoutes(people, user);
  return renderApp('/admin/people', {user, routes: {...server.routes, ...routes}});
}

type UserEvents = ReturnType<typeof renderApp>['user'];

async function openResetDialog(user: UserEvents, name = 'Theo Mensah') {
  const grid = await screen.findByRole('grid', {name: 'People'});
  const row = await within(grid).findByRole('row', {name: new RegExp(name)});
  await user.click(within(row).getByRole('button', {name: `Actions for ${name}`}));
  await user.click(await screen.findByRole('menuitem', {name: 'Create password reset link…'}));
  return screen.findByRole('dialog');
}

describe('admin: password reset links', () => {
  it('says what a reset link does before creating one', async () => {
    const {user, api} = renderPeople();

    const dialog = await openResetDialog(user);

    expect(
      within(dialog).getByRole('heading', {
        name: 'Create a password reset link for Theo Mensah?'
      })
    ).toBeDefined();
    expect(dialog.textContent).toContain(
      'The link works once, for 24 hours, and any earlier link stops working.'
    );
    expect(dialog.textContent).toContain(
      'Their current password keeps working until they use it. Using it signs them out ' +
        'everywhere.'
    );
    expect(api.calls('POST /api/v1/admin/people/:id/password-reset')).toHaveLength(0);
  });

  it('creates the link and shows it once, with when it expires, to copy', async () => {
    const {user, api} = renderPeople();
    const dialog = await openResetDialog(user);

    await user.click(within(dialog).getByRole('button', {name: 'Create link'}));

    expect(await within(dialog).findByRole('heading', {name: 'Reset link ready'})).toBeDefined();
    const [create] = api.calls('POST /api/v1/admin/people/:id/password-reset');
    expect(create?.path).toBe(`/api/v1/admin/people/${member.id}/password-reset`);
    expect(create?.headers.get('X-Beacon-Client')).toBe('web');
    const link = within(dialog).getByRole<HTMLInputElement>('textbox', {name: 'Reset link'});
    expect(link.value).toBe(RESET_URL);
    expect(link.readOnly).toBe(true);
    expect(dialog.textContent).toContain(
      `Send this link to Theo Mensah. Expires ${formatDateTime(RESET_EXPIRES_AT)}. It’s shown ` +
        'only now.'
    );

    await user.click(within(dialog).getByRole('button', {name: 'Copy link'}));
    expect(await screen.findByText('Link copied')).toBeDefined();
    expect(await navigator.clipboard.readText()).toBe(RESET_URL);

    await user.click(within(dialog).getByRole('button', {name: 'Done'}));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.calls('POST /api/v1/admin/people/:id/password-reset')).toHaveLength(1);
  });

  it('gives focus back to the actions menu once closed', async () => {
    const {user} = renderPeople();
    const dialog = await openResetDialog(user);

    await user.click(within(dialog).getByRole('button', {name: 'Cancel'}));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole('button', {name: 'Actions for Theo Mensah'})
      )
    );
  });

  it('creates nothing when cancelled', async () => {
    const {user, api} = renderPeople();
    const dialog = await openResetDialog(user);

    await user.click(within(dialog).getByRole('button', {name: 'Cancel'}));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.calls('POST /api/v1/admin/people/:id/password-reset')).toHaveLength(0);
  });

  it('says why the server refused, in the dialog, and focuses it', async () => {
    const {user} = renderPeople({
      routes: {'POST /api/v1/admin/people/:id/password-reset': () => problem(403, 'forbidden')}
    });
    const dialog = await openResetDialog(user);

    await user.click(within(dialog).getByRole('button', {name: 'Create link'}));

    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toContain('You don’t have permission to do that.');
    await waitFor(() => expect(document.activeElement).toBe(alert));
    expect(within(dialog).queryByRole('textbox', {name: 'Reset link'})).toBeNull();
  });

  it('copes without clipboard access by selecting the link', async () => {
    const {user} = renderPeople();
    const dialog = await openResetDialog(user);
    await user.click(within(dialog).getByRole('button', {name: 'Create link'}));
    const link = await within(dialog).findByRole<HTMLInputElement>('textbox', {
      name: 'Reset link'
    });
    const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', {value: undefined, configurable: true});
    try {
      await user.click(within(dialog).getByRole('button', {name: 'Copy link'}));

      expect(
        await screen.findByText('The link is selected: press Ctrl+C, or ⌘C on a Mac, to copy it.')
      ).toBeDefined();
      expect(link.selectionStart).toBe(0);
      expect(link.selectionEnd).toBe(RESET_URL.length);
    } finally {
      if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
    }
  });

  it('is offered to admins for members, but not for other admins', async () => {
    const {user} = renderPeople({user: admin});
    const grid = await screen.findByRole('grid', {name: 'People'});

    const theo = await within(grid).findByRole('row', {name: /Theo Mensah/});
    await user.click(within(theo).getByRole('button', {name: 'Actions for Theo Mensah'}));
    expect(
      await screen.findByRole('menuitem', {name: 'Create password reset link…'})
    ).toBeDefined();
    await user.keyboard('{Escape}');

    const priya = within(grid).getByRole('row', {name: /Priya/});
    await user.click(within(priya).getByRole('button', {name: /^Actions for Priya/}));
    await screen.findByRole('menuitem', {name: 'Change role…'});
    expect(screen.queryByRole('menuitem', {name: 'Create password reset link…'})).toBeNull();
  });
});
