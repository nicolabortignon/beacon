import type {AdminPerson, User} from '@beacon/core';
import {screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {admin, member, owner} from '../test/fixtures';
import {type MockRoutes, problem} from '../test/mockApi';
import {INVITE_URL, invitedPerson, listed, peopleRoutes} from '../test/peopleAdminFixtures';
import {renderApp} from '../test/renderApp';

const otherOwner: User = {
  ...owner,
  id: '0190a5d2-0000-7000-8000-000000000010',
  displayName: 'Omar Haddad',
  email: 'omar@northwind.example'
};

/** Maya (owner), Priya (admin), Theo (member), and whoever else a test adds. */
function everyone(extra: AdminPerson[] = []): AdminPerson[] {
  return [
    listed(owner, {
      lastActiveAt: new Date(Date.now() - 5 * 60_000).toISOString()
    }),
    listed(admin),
    listed(member),
    ...extra
  ];
}

function renderPeople({
  user = owner,
  people = everyone(),
  path = '/admin/people',
  routes = {},
  unreachable
}: {
  user?: User;
  people?: AdminPerson[];
  path?: string;
  routes?: MockRoutes;
  /** A route Beacon can't be reached at until `reach()` is called. */
  unreachable?: string;
} = {}) {
  const server = peopleRoutes(people, user);
  let reachable = false;
  const fallback = unreachable ? server.routes[unreachable] : undefined;
  const rendered = renderApp(path, {
    user,
    routes: {
      ...server.routes,
      ...(unreachable &&
        fallback && {
          [unreachable]: request => {
            if (!reachable) throw new TypeError('Failed to fetch');
            return fallback(request);
          }
        }),
      ...routes
    }
  });
  return {...rendered, server, reach: () => (reachable = true)};
}

const UNREACHABLE = 'Beacon couldn’t be reached. Check your connection and try again.';

const grid = () => screen.findByRole('grid', {name: 'People'});

/** The row whose name (its row header) contains `name`, taken literally. */
async function rowOf(name: string) {
  const literal = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return within(await grid()).findByRole('row', {name: new RegExp(literal)});
}

type UserEvents = ReturnType<typeof renderApp>['user'];

async function openAction(user: UserEvents, name: string, action: string) {
  const row = await rowOf(name);
  await user.click(within(row).getByRole('button', {name: `Actions for ${name}`}));
  await user.click(await screen.findByRole('menuitem', {name: action}));
}

describe('admin: people', () => {
  it('lists everyone, with their role, status and when they were last active', async () => {
    renderPeople({
      people: everyone([
        listed(
          {
            ...member,
            id: '0190a5d2-0000-7000-8000-000000000020',
            displayName: 'Gil Gone',
            email: 'gil@northwind.example'
          },
          {status: 'deactivated'}
        ),
        invitedPerson(1, {displayName: 'Dana New'}),
        invitedPerson(2, {}, false)
      ])
    });

    expect(await screen.findByRole('heading', {level: 1, name: 'People'})).toBeDefined();
    const theo = await rowOf('Theo Mensah');
    expect(theo.textContent).toContain('theo@northwind.example');
    expect(theo.textContent).toContain('Software Engineer');
    expect(theo.textContent).toContain('Engineering');
    expect(theo.textContent).toContain('Member');
    expect(theo.textContent).toContain('Active');
    expect(theo.textContent).toContain('Not known');
    expect(within(theo).getByRole('link', {name: 'Theo Mensah'}).getAttribute('href')).toBe(
      `/people/${member.id}`
    );
    expect((await rowOf('Maya Lindqvist (you)')).textContent).toContain('5 minutes ago');
    expect((await rowOf('Gil Gone')).textContent).toContain('Deactivated');
    const dana = await rowOf('Dana New');
    expect(dana.textContent).toContain('Invited');
    expect(within(dana).queryByRole('link')).toBeNull();
    const nameless = await rowOf('new2@northwind.example');
    expect(nameless.textContent).toContain('Link expired');
  });

  it('filters by what the address says, and keeps filters in the address', async () => {
    const {user, api, router} = renderPeople({
      path: '/admin/people?status=invited&role=nope',
      people: everyone([invitedPerson(1, {displayName: 'Dana New'})])
    });

    await rowOf('Dana New');
    const [first] = api.calls('GET /api/v1/admin/people');
    expect(first?.url.searchParams.get('status')).toBe('invited');
    expect(first?.url.searchParams.has('role')).toBe(false);
    expect(screen.queryByRole('row', {name: /Theo Mensah/})).toBeNull();

    await user.click(screen.getByRole('button', {name: /Role/}));
    await user.click(await screen.findByRole('option', {name: 'Member'}));
    await waitFor(() =>
      expect(router.state.location.search).toEqual({
        status: 'invited',
        role: 'member',
        q: undefined
      })
    );

    await user.click(screen.getByRole('button', {name: 'Clear filters'}));
    await waitFor(() => expect(router.state.location.search).toEqual({}));
    expect(await rowOf('Theo Mensah')).toBeDefined();
    expect(document.activeElement).toBe(screen.getByRole('searchbox', {name: 'Search people'}));
  });

  it('searches once typing stops', async () => {
    const {user, api, router} = renderPeople();
    await rowOf('Theo Mensah');

    await user.type(screen.getByRole('searchbox', {name: 'Search people'}), 'eng');

    await waitFor(() => expect(router.state.location.search).toMatchObject({q: 'eng'}));
    expect(await rowOf('Theo Mensah')).toBeDefined();
    await waitFor(() => expect(screen.queryByRole('row', {name: /Priya Raman/})).toBeNull());
    const searches = api
      .calls('GET /api/v1/admin/people')
      .map(call => call.url.searchParams.get('q'));
    expect(searches).toEqual([null, 'eng']);
  });

  it('shows more people on request', async () => {
    const many = Array.from({length: 55}, (_, index) =>
      invitedPerson(index + 100, {
        displayName: `Person ${String(index).padStart(2, '0')}`
      })
    );
    const {user} = renderPeople({people: many});
    await rowOf('Person 00');
    expect(screen.queryByRole('row', {name: /Person 54/})).toBeNull();

    await user.click(screen.getByRole('button', {name: 'Show more people'}));

    expect(await rowOf('Person 54')).toBeDefined();
    expect(screen.queryByRole('button', {name: 'Show more people'})).toBeNull();
  });

  it('says when nobody matches the filters', async () => {
    renderPeople({path: '/admin/people?q=zzz'});
    expect(
      await screen.findByRole('heading', {
        name: 'No one matches these filters'
      })
    ).toBeDefined();
  });

  it('offers to try again when the list can’t be loaded', async () => {
    renderPeople({
      routes: {'GET /api/v1/admin/people': () => problem(500, 'not_found')}
    });
    expect(await screen.findByRole('heading', {name: 'People couldn’t be loaded'})).toBeDefined();
    expect(screen.getByRole('button', {name: 'Try again'})).toBeDefined();
  });

  describe('inviting', () => {
    it('lets an owner invite an admin with a name, and returns a link to copy', async () => {
      const {user, api} = renderPeople();
      await rowOf('Theo Mensah');

      await user.click(screen.getByRole('button', {name: 'Invite people'}));
      const dialog = await screen.findByRole('dialog');
      await user.type(
        within(dialog).getByRole('textbox', {name: 'Email address'}),
        'sam@northwind.example'
      );
      await user.type(within(dialog).getByRole('textbox', {name: /^Name/}), 'Sam Okafor');
      await user.click(within(dialog).getByRole('button', {name: /Role/}));
      await user.click(await screen.findByRole('option', {name: 'Admin'}));
      await user.click(within(dialog).getByRole('button', {name: 'Create invite link'}));

      expect(
        await within(dialog).findByRole('heading', {
          name: 'Invite link ready'
        })
      ).toBeDefined();
      expect(api.calls('POST /api/v1/invites')[0]?.body).toEqual({
        email: 'sam@northwind.example',
        displayName: 'Sam Okafor',
        orgRole: 'admin'
      });
      expect(
        within(dialog).getByRole<HTMLInputElement>('textbox', {
          name: 'Invite link'
        }).value
      ).toBe(INVITE_URL);
      expect(dialog.textContent).toContain('They’ll join as an admin.');
      await user.click(within(dialog).getByRole('button', {name: 'Copy link'}));
      expect(await screen.findByText('Invite link copied')).toBeDefined();
      expect(await navigator.clipboard.readText()).toBe(INVITE_URL);

      await user.click(within(dialog).getByRole('button', {name: 'Done'}));
      expect(await rowOf('Sam Okafor')).toBeDefined();
    });

    it('only lets admins invite members', async () => {
      const {user, api} = renderPeople({user: admin});
      await rowOf('Theo Mensah');

      await user.click(screen.getByRole('button', {name: 'Invite people'}));
      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).queryByRole('button', {name: /Role/})).toBeNull();
      expect(dialog.textContent).toContain(
        'They’ll join as a member. Only owners can invite admins.'
      );
      await user.type(
        within(dialog).getByRole('textbox', {name: 'Email address'}),
        'sam@northwind.example'
      );
      await user.click(within(dialog).getByRole('button', {name: 'Create invite link'}));

      await within(dialog).findByRole('heading', {name: 'Invite link ready'});
      expect(api.calls('POST /api/v1/invites')[0]?.body).toEqual({
        email: 'sam@northwind.example'
      });
    });

    it('explains, on the field, why an address can’t be invited', async () => {
      const detail =
        'A deactivated account uses this email address. Reactivate it from Admin › People instead.';
      const {user} = renderPeople({
        routes: {
          'POST /api/v1/invites': () => problem(409, 'email_taken', {detail})
        }
      });
      await rowOf('Theo Mensah');

      await user.click(screen.getByRole('button', {name: 'Invite people'}));
      const dialog = await screen.findByRole('dialog');
      await user.type(
        within(dialog).getByRole('textbox', {name: 'Email address'}),
        'gil@northwind.example'
      );
      await user.click(within(dialog).getByRole('button', {name: 'Create invite link'}));

      expect(await within(dialog).findByText(detail)).toBeDefined();
      await waitFor(() =>
        expect(document.activeElement).toBe(
          within(dialog).getByRole('textbox', {name: 'Email address'})
        )
      );
    });

    it('copes without clipboard access by selecting the link', async () => {
      const {user} = renderPeople({
        people: everyone([invitedPerson(1, {displayName: 'Dana New'})])
      });
      await openAction(user, 'Dana New', 'Get a new link…');
      const dialog = await screen.findByRole('dialog');
      await user.click(within(dialog).getByRole('button', {name: 'Get new link'}));
      const link = await within(dialog).findByRole<HTMLInputElement>('textbox', {
        name: 'Invite link'
      });
      const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
      Object.defineProperty(navigator, 'clipboard', {
        value: undefined,
        configurable: true
      });
      try {
        await user.click(within(dialog).getByRole('button', {name: 'Copy link'}));

        expect(
          await screen.findByText('The link is selected: press Ctrl+C, or ⌘C on a Mac, to copy it.')
        ).toBeDefined();
        expect(link.selectionStart).toBe(0);
        expect(link.selectionEnd).toBe(INVITE_URL.length);
      } finally {
        if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
      }
    });
  });

  describe('roles', () => {
    it('lets an owner make someone an admin', async () => {
      const {user, api} = renderPeople();
      await openAction(user, 'Theo Mensah', 'Change role…');

      const dialog = await screen.findByRole('dialog');
      expect(
        within(dialog).getByRole('heading', {
          name: 'Change Theo Mensah’s role'
        })
      ).toBeDefined();
      const radios = within(dialog)
        .getAllByRole('radio')
        .map(radio => radio.getAttribute('value'));
      expect(radios).toEqual(['member', 'admin', 'owner']);
      await user.click(within(dialog).getByRole('radio', {name: /^Admin/}));
      await user.click(within(dialog).getByRole('button', {name: 'Change role'}));

      expect(await screen.findByText('Theo Mensah is now an admin')).toBeDefined();
      const [change] = api.calls('PUT /api/v1/admin/people/:id/role');
      expect(change?.path).toBe(`/api/v1/admin/people/${member.id}/role`);
      expect(change?.body).toEqual({orgRole: 'admin'});
      expect(change?.headers.get('X-Beacon-Client')).toBe('web');
      await waitFor(async () =>
        expect((await rowOf('Theo Mensah')).textContent).toContain('Admin')
      );
    });

    it('offers admins member and admin only, and no actions on owners', async () => {
      const {user} = renderPeople({user: admin});
      const maya = await rowOf('Maya Lindqvist');
      expect(within(maya).queryByRole('button', {name: /Actions for/})).toBeNull();

      await openAction(user, 'Theo Mensah', 'Change role…');
      const dialog = await screen.findByRole('dialog');
      expect(
        within(dialog)
          .getAllByRole('radio')
          .map(radio => radio.getAttribute('value'))
      ).toEqual(['member', 'admin']);
    });

    it('explains to the only owner how to hand on ownership', async () => {
      const {user, api} = renderPeople();

      expect(await screen.findByRole('heading', {name: 'You’re the only owner'})).toBeDefined();
      await openAction(user, 'Maya Lindqvist', 'Change role…');

      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByRole('heading', {name: 'You’re the only owner'})).toBeDefined();
      expect(dialog.textContent).toContain('first make someone else an owner');
      expect(within(dialog).queryByRole('radio')).toBeNull();
      await user.click(within(dialog).getByRole('button', {name: 'Close'}));
      expect(api.calls('PUT /api/v1/admin/people/:id/role')).toHaveLength(0);
    });

    it('lets one of several owners step down, saying what changes', async () => {
      const {user} = renderPeople({people: everyone([listed(otherOwner)])});
      await screen.findByRole('grid', {name: 'People'});
      expect(screen.queryByRole('heading', {name: 'You’re the only owner'})).toBeNull();

      await openAction(user, 'Maya Lindqvist', 'Change role…');
      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByRole('heading', {name: 'Change your role'})).toBeDefined();
      await user.click(within(dialog).getByRole('radio', {name: /^Member/}));

      expect(
        within(dialog).getByText(
          'You’ll lose access to Admin. Another owner or admin can change it back.'
        )
      ).toBeDefined();
    });

    it('shows why the server refused a change, in the dialog', async () => {
      const {user} = renderPeople({
        people: everyone([listed(otherOwner)]),
        routes: {
          'PUT /api/v1/admin/people/:id/role': () => problem(409, 'last_owner')
        }
      });

      await openAction(user, 'Omar Haddad', 'Change role…');
      const dialog = await screen.findByRole('dialog');
      await user.click(within(dialog).getByRole('radio', {name: /^Member/}));
      await user.click(within(dialog).getByRole('button', {name: 'Change role'}));

      expect(
        await within(dialog).findByText(
          'The organisation needs at least one owner. Make someone else an owner first.'
        )
      ).toBeDefined();
    });
  });

  describe('deactivating and reactivating', () => {
    it('deactivates someone after saying what it does', async () => {
      const {user, api} = renderPeople();
      await openAction(user, 'Theo Mensah', 'Deactivate…');

      const dialog = await screen.findByRole('alertdialog');
      expect(
        within(dialog).getByRole('heading', {
          name: 'Deactivate Theo Mensah?'
        })
      ).toBeDefined();
      expect(dialog.textContent).toContain('signed out on every device');
      expect(dialog.textContent).toContain('You can reactivate them at any time.');
      await user.click(within(dialog).getByRole('button', {name: 'Deactivate'}));

      expect(await screen.findByText('Theo Mensah deactivated')).toBeDefined();
      expect(api.calls('POST /api/v1/admin/people/:id/deactivate')[0]?.path).toBe(
        `/api/v1/admin/people/${member.id}/deactivate`
      );
      await waitFor(async () =>
        expect((await rowOf('Theo Mensah')).textContent).toContain('Deactivated')
      );
    });

    it('never offers to deactivate yourself', async () => {
      const {user} = renderPeople({user: admin});
      const priya = await rowOf('Priya Raman (you)');
      await user.click(within(priya).getByRole('button', {name: 'Actions for Priya Raman'}));

      const items = (await screen.findAllByRole('menuitem')).map(item => item.textContent);
      expect(items).toEqual(['Change role…']);
    });

    it('reactivates someone deactivated', async () => {
      const gone = listed(member, {
        status: 'deactivated',
        deactivatedAt: '2026-12-31T09:00:00Z'
      });
      const {user, api} = renderPeople({people: [listed(owner), gone]});
      await openAction(user, 'Theo Mensah', 'Reactivate…');

      const dialog = await screen.findByRole('alertdialog');
      expect(dialog.textContent).toContain('sign in again with their existing password');
      await user.click(within(dialog).getByRole('button', {name: 'Reactivate'}));

      expect(await screen.findByText('Theo Mensah reactivated')).toBeDefined();
      expect(api.calls('POST /api/v1/admin/people/:id/reactivate')).toHaveLength(1);
    });

    it('says when a deactivation failed', async () => {
      const {user} = renderPeople({
        routes: {
          'POST /api/v1/admin/people/:id/deactivate': () => problem(403, 'forbidden')
        }
      });
      await openAction(user, 'Theo Mensah', 'Deactivate…');
      await user.click(
        within(await screen.findByRole('alertdialog')).getByRole('button', {
          name: 'Deactivate'
        })
      );

      expect(
        await screen.findByText(
          'Theo Mensah wasn’t deactivated. You don’t have permission to do that.'
        )
      ).toBeDefined();
      // Asking again would get the same answer.
      expect(screen.queryByRole('button', {name: 'Try again'})).toBeNull();
    });

    it('offers to deactivate again when Beacon couldn’t be reached', async () => {
      const {user, api, reach} = renderPeople({
        unreachable: 'POST /api/v1/admin/people/:id/deactivate'
      });
      await openAction(user, 'Theo Mensah', 'Deactivate…');
      await user.click(
        within(await screen.findByRole('alertdialog')).getByRole('button', {
          name: 'Deactivate'
        })
      );
      expect(
        await screen.findByText(`Theo Mensah wasn’t deactivated. ${UNREACHABLE}`)
      ).toBeDefined();
      reach();
      await user.click(screen.getByRole('button', {name: 'Try again'}));

      expect(await screen.findByText('Theo Mensah deactivated')).toBeDefined();
      const path = `/api/v1/admin/people/${member.id}/deactivate`;
      expect(api.calls('POST /api/v1/admin/people/:id/deactivate').map(call => call.path)).toEqual([
        path,
        path
      ]);
    });

    it('offers to reactivate again when Beacon couldn’t be reached', async () => {
      const gone = listed(member, {
        status: 'deactivated',
        deactivatedAt: '2026-12-31T09:00:00Z'
      });
      const {user, api, reach} = renderPeople({
        people: [listed(owner), gone],
        unreachable: 'POST /api/v1/admin/people/:id/reactivate'
      });
      await openAction(user, 'Theo Mensah', 'Reactivate…');
      await user.click(
        within(await screen.findByRole('alertdialog')).getByRole('button', {
          name: 'Reactivate'
        })
      );
      expect(
        await screen.findByText(`Theo Mensah wasn’t reactivated. ${UNREACHABLE}`)
      ).toBeDefined();
      reach();
      await user.click(screen.getByRole('button', {name: 'Try again'}));

      expect(await screen.findByText('Theo Mensah reactivated')).toBeDefined();
      expect(api.calls('POST /api/v1/admin/people/:id/reactivate')).toHaveLength(2);
    });
  });

  describe('invited people', () => {
    it('gives an invited person a new link, once confirmed', async () => {
      const {user, api} = renderPeople({
        people: everyone([invitedPerson(1, {displayName: 'Dana New'}, false)])
      });
      await openAction(user, 'Dana New', 'Get a new link…');

      const dialog = await screen.findByRole('dialog');
      expect(
        within(dialog).getByRole('heading', {
          name: 'Get a new invite link for new1@northwind.example?'
        })
      ).toBeDefined();
      expect(dialog.textContent).toContain('Their current link stops working.');
      await user.click(within(dialog).getByRole('button', {name: 'Get new link'}));

      expect(
        await within(dialog).findByRole('heading', {
          name: 'New invite link ready'
        })
      ).toBeDefined();
      expect(
        within(dialog).getByRole<HTMLInputElement>('textbox', {
          name: 'Invite link'
        }).value
      ).toBe(INVITE_URL);
      expect(api.calls('POST /api/v1/admin/people/:id/invite')).toHaveLength(1);
    });

    it('revokes an invite, and moves focus to the table once the row has gone', async () => {
      const {user, api} = renderPeople({
        people: everyone([invitedPerson(1, {displayName: 'Dana New'})])
      });
      await openAction(user, 'Dana New', 'Revoke invite…');

      const dialog = await screen.findByRole('alertdialog');
      expect(
        within(dialog).getByRole('heading', {
          name: 'Revoke Dana New’s invite?'
        })
      ).toBeDefined();
      await user.click(within(dialog).getByRole('button', {name: 'Revoke'}));

      expect(await screen.findByText('Invite for new1@northwind.example revoked')).toBeDefined();
      await waitFor(() => expect(screen.queryByRole('row', {name: /Dana New/})).toBeNull());
      await waitFor(async () => expect((await grid()).contains(document.activeElement)).toBe(true));
      expect(api.calls('DELETE /api/v1/admin/people/:id/invite')).toHaveLength(1);
    });

    it('offers to revoke again when Beacon couldn’t be reached', async () => {
      const {user, api, reach} = renderPeople({
        people: everyone([invitedPerson(1, {displayName: 'Dana New'})]),
        unreachable: 'DELETE /api/v1/admin/people/:id/invite'
      });
      await openAction(user, 'Dana New', 'Revoke invite…');
      await user.click(
        within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Revoke'})
      );
      expect(await screen.findByText(`The invite wasn’t revoked. ${UNREACHABLE}`)).toBeDefined();
      reach();
      await user.click(screen.getByRole('button', {name: 'Try again'}));

      expect(await screen.findByText('Invite for new1@northwind.example revoked')).toBeDefined();
      expect(api.calls('DELETE /api/v1/admin/people/:id/invite')).toHaveLength(2);
    });

    it('offers no second try when Beacon refuses a revoke', async () => {
      const {user} = renderPeople({
        people: everyone([invitedPerson(1, {displayName: 'Dana New'})]),
        routes: {'DELETE /api/v1/admin/people/:id/invite': () => problem(403, 'forbidden')}
      });
      await openAction(user, 'Dana New', 'Revoke invite…');
      await user.click(
        within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Revoke'})
      );

      expect(
        await screen.findByText(
          'The invite wasn’t revoked. You don’t have permission to do that.'
        )
      ).toBeDefined();
      expect(screen.queryByRole('button', {name: 'Try again'})).toBeNull();
    });

    it('leaves admins’ invites and sample people alone', async () => {
      renderPeople({
        user: admin,
        people: everyone([
          invitedPerson(1, {displayName: 'Ada Admin', orgRole: 'admin'}),
          listed(
            {
              ...member,
              id: '0190a5d2-0000-7000-8000-000000000030',
              displayName: 'Sam Sample',
              email: 'sam@sample.example'
            },
            {isSample: true}
          )
        ])
      });

      const ada = await rowOf('Ada Admin');
      expect(within(ada).queryByRole('button', {name: /Actions for/})).toBeNull();
      const sam = await rowOf('Sam Sample');
      expect(sam.textContent).toContain('Sample');
      expect(within(sam).queryByRole('button', {name: /Actions for/})).toBeNull();
    });
  });

  describe('the Admin tabs', () => {
    it('lead owners on to every Admin page, marking the one they’re on', async () => {
      const {user, router} = renderPeople();

      const tabs = await screen.findByRole('tablist', {name: 'Admin'});
      expect(
        within(tabs)
          .getAllByRole('tab')
          .map(tab => tab.textContent)
      ).toEqual([
        'People',
        'Groups',
        'Announcements',
        'Reports',
        'Organisation',
        'Audit log',
        'Deployment',
        'Sample data'
      ]);
      expect(within(tabs).getByRole('tab', {name: 'People'}).getAttribute('aria-selected')).toBe(
        'true'
      );

      await user.click(within(tabs).getByRole('tab', {name: 'Sample data'}));

      expect(await screen.findByRole('heading', {level: 1, name: 'Sample data'})).toBeDefined();
      expect(router.state.location.pathname).toBe('/admin/sample-data');
      expect(
        within(screen.getByRole('tablist', {name: 'Admin'}))
          .getByRole('tab', {name: 'Sample data'})
          .getAttribute('aria-selected')
      ).toBe('true');
    });

    it('leave Sample data out for admins, as it is for owners only', async () => {
      renderPeople({user: admin});

      const tabs = await screen.findByRole('tablist', {name: 'Admin'});
      expect(
        within(tabs)
          .getAllByRole('tab')
          .map(tab => tab.textContent)
      ).toEqual([
        'People',
        'Groups',
        'Announcements',
        'Reports',
        'Organisation',
        'Audit log',
        'Deployment'
      ]);
    });

    it('tell members that Admin is not for them', async () => {
      const {api} = renderPeople({user: member});

      expect(
        await screen.findByRole('heading', {
          level: 1,
          name: 'You don’t have access to Admin'
        })
      ).toBeDefined();
      expect(screen.queryByRole('tablist', {name: 'Admin'})).toBeNull();
      expect(api.calls('GET /api/v1/admin/people')).toHaveLength(0);
    });
  });
});
