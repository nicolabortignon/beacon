import type {CreateInviteRequest, Invite, User} from '@beacon/core';
import {screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {admin, member, owner, pendingInvite, summaryOf} from '../test/fixtures';
import {json, noContent, problem, type MockRoutes} from '../test/mockApi';
import {renderApp} from '../test/renderApp';

const INVITE_URL = 'https://beacon.northwind.example/invite/9f8e7d6c';

/** A server holding pending invites: creating adds one, revoking removes it. */
function renderAdmin(user: User = owner, routes: MockRoutes = {}) {
  let invites: Invite[] = [pendingInvite];
  return renderApp('/admin/people', {
    user,
    routes: {
      'GET /api/v1/invites': () => json({items: invites}),
      'POST /api/v1/invites': ({body}) => {
        const request = body as CreateInviteRequest;
        const invite: Invite = {
          id: '0190a5d2-0000-7000-a000-000000000099',
          email: request.email,
          orgRole: request.orgRole ?? 'member',
          invitedBy: summaryOf(user),
          createdAt: '2026-12-30T12:00:00Z',
          expiresAt: '2027-01-06T12:00:00Z'
        };
        invites = [...invites, invite];
        return json({invite, inviteUrl: INVITE_URL}, {status: 201});
      },
      'DELETE /api/v1/invites/:id': ({params}) => {
        invites = invites.filter(invite => invite.id !== params.id);
        return noContent();
      },
      ...routes
    }
  });
}

type UserEvents = ReturnType<typeof renderApp>['user'];

async function invite(user: UserEvents, email: string) {
  await user.type(await screen.findByRole('textbox', {name: 'Email address'}), email);
  await user.click(screen.getByRole('button', {name: 'Create invite link'}));
}

describe('admin: manage people', () => {
  it('lets an owner invite an admin, and returns a link to copy', async () => {
    const {user, api} = renderAdmin(owner);
    expect(await screen.findByRole('heading', {level: 1, name: 'Manage people'})).toBeDefined();

    await user.click(screen.getByRole('button', {name: /Role/}));
    await user.click(await screen.findByRole('option', {name: 'Admin'}));
    await invite(user, 'sam.okafor@northwind.example');

    const [created] = api.calls('POST /api/v1/invites');
    expect(created?.body).toEqual({email: 'sam.okafor@northwind.example', orgRole: 'admin'});
    expect(created?.headers.get('X-Beacon-Client')).toBe('web');
    const ready = await screen.findByRole('alert');
    expect(ready.textContent).toContain('Invite link ready');
    expect(ready.textContent).toContain('Send this link to sam.okafor@northwind.example as admin.');
    const link = screen.getByRole<HTMLInputElement>('textbox', {name: 'Invite link'});
    expect(link.value).toBe(INVITE_URL);

    await user.click(screen.getByRole('button', {name: 'Copy link'}));

    expect(await screen.findByText('Invite link copied.')).toBeDefined();
    expect(await navigator.clipboard.readText()).toBe(INVITE_URL);
    const table = screen.getByRole('grid', {name: 'Pending invites'});
    expect(
      await within(table).findByRole('row', {name: /sam.okafor@northwind.example/})
    ).toBeDefined();
  });

  it('only lets admins invite members', async () => {
    const {user, api} = renderAdmin(admin);
    await screen.findByRole('heading', {level: 1, name: 'Manage people'});

    expect(screen.queryByRole('button', {name: /Role/})).toBeNull();
    expect(
      screen.getByText('They’ll join as a member. Only owners can invite admins.')
    ).toBeDefined();
    await invite(user, 'sam.okafor@northwind.example');

    await screen.findByText('Invite link ready');
    expect(api.calls('POST /api/v1/invites')[0]?.body).toEqual({
      email: 'sam.okafor@northwind.example'
    });
  });

  it('explains when the person already has an account or an invite', async () => {
    const {user} = renderAdmin(owner, {'POST /api/v1/invites': () => problem(409, 'email_taken')});

    await invite(user, 'theo@northwind.example');

    expect(
      await screen.findByText('This person already has an account or a pending invite.')
    ).toBeDefined();
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('textbox', {name: 'Email address'}))
    );
  });

  it('lists pending invites and revokes one after confirming', async () => {
    const {user, api} = renderAdmin(owner);
    const table = await screen.findByRole('grid', {name: 'Pending invites'});
    const row = await within(table).findByRole('row', {name: /sam@northwind.example/});
    expect(row.textContent).toContain('Member');
    expect(row.textContent).toContain('Maya Lindqvist');
    expect(row.textContent).toContain('5 Jan 2027');

    await user.click(
      within(row).getByRole('button', {name: 'Revoke invite for sam@northwind.example'})
    );
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByRole('heading', {name: 'Revoke this invite?'})).toBeDefined();
    await user.click(within(dialog).getByRole('button', {name: 'Revoke'}));

    expect(await screen.findByText('Invite for sam@northwind.example revoked.')).toBeDefined();
    // The row and its button are gone, so focus moves to the list's heading, not the page body.
    const heading = screen.getByRole('heading', {level: 2, name: 'Pending invites'});
    await waitFor(() => expect(document.activeElement).toBe(heading));
    const [revoke] = api.calls('DELETE /api/v1/invites/:id');
    expect(revoke?.path).toBe(`/api/v1/invites/${pendingInvite.id}`);
    expect(revoke?.headers.get('X-Beacon-Client')).toBe('web');
    expect(await screen.findByRole('heading', {name: 'No pending invites'})).toBeDefined();
  });

  it('offers to revoke an admin’s invite only to owners, as the server allows', async () => {
    const adminInvite: Invite = {
      ...pendingInvite,
      id: '0190a5d2-0000-7000-a000-000000000002',
      email: 'ada@northwind.example',
      orgRole: 'admin'
    };
    const routes = {'GET /api/v1/invites': () => json({items: [pendingInvite, adminInvite]})};
    const revokeButtons = async () => {
      const table = await screen.findByRole('grid', {name: 'Pending invites'});
      await within(table).findByRole('row', {name: /ada@northwind.example/});
      return within(table)
        .queryAllByRole('button', {name: /^Revoke invite for/})
        .map(button => button.getAttribute('aria-label'));
    };

    const {unmount} = renderAdmin(admin, routes);
    expect(await revokeButtons()).toEqual(['Revoke invite for sam@northwind.example']);
    unmount();

    renderAdmin(owner, routes);
    expect(await revokeButtons()).toEqual([
      'Revoke invite for sam@northwind.example',
      'Revoke invite for ada@northwind.example'
    ]);
  });

  it('copes without clipboard access by selecting the link', async () => {
    const {user} = renderAdmin(owner);
    await invite(user, 'sam.okafor@northwind.example');
    const link = await screen.findByRole<HTMLInputElement>('textbox', {name: 'Invite link'});
    // As over plain HTTP, where browsers don't offer the clipboard API.
    const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', {value: undefined, configurable: true});
    try {
      await user.click(screen.getByRole('button', {name: 'Copy link'}));

      expect(
        await screen.findByText('The link is selected: press Ctrl+C, or ⌘C on a Mac, to copy it.')
      ).toBeDefined();
      expect(link.selectionStart).toBe(0);
      expect(link.selectionEnd).toBe(INVITE_URL.length);
    } finally {
      if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
    }
  });

  it('leads owners on to Sample data, marking the page they’re on', async () => {
    const {user, router} = renderAdmin(owner);

    const nav = await screen.findByRole('navigation', {name: 'Admin'});
    expect(within(nav).getAllByRole('link').map(link => link.textContent)).toEqual([
      'People',
      'Announcements',
      'Audit log',
      'Sample data'
    ]);
    const people = within(nav).getByRole('link', {name: 'People'});
    const sampleData = within(nav).getByRole('link', {name: 'Sample data'});
    expect(people.getAttribute('aria-current')).toBe('page');
    expect(sampleData.getAttribute('aria-current')).toBeNull();

    await user.click(sampleData);

    expect(await screen.findByRole('heading', {level: 1, name: 'Sample data'})).toBeDefined();
    expect(router.state.location.pathname).toBe('/admin/sample-data');
    expect(sampleData.getAttribute('aria-current')).toBe('page');
    expect(people.getAttribute('aria-current')).toBeNull();
  });

  it('leaves Sample data out of admins’ navigation, as it is for owners only', async () => {
    renderAdmin(admin);

    await screen.findByRole('heading', {level: 1, name: 'Manage people'});
    const nav = screen.getByRole('navigation', {name: 'Admin'});
    expect(within(nav).getAllByRole('link').map(link => link.textContent)).toEqual([
      'People',
      'Announcements',
      'Audit log'
    ]);
    expect(screen.queryByRole('link', {name: 'Sample data'})).toBeNull();
  });

  it('tells members that Admin is not for them', async () => {
    const {api} = renderAdmin(member);

    expect(
      await screen.findByRole('heading', {level: 1, name: 'You don’t have access to Admin'})
    ).toBeDefined();
    expect(api.calls('GET /api/v1/invites')).toHaveLength(0);
  });
});
