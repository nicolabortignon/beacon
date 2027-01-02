import type {AdminGroup, GroupMember, User} from '@beacon/core';
import {screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {formatDateTime} from '../lib/format';
import {admin, member, owner} from '../test/fixtures';
import {
  adminGroup,
  deletedGroup,
  groupsAdminRoutes,
  hiddenGroup,
  memberOf
} from '../test/groupsAdminFixtures';
import {type MockRoutes, problem} from '../test/mockApi';
import {renderApp} from '../test/renderApp';

const company = adminGroup(1, {
  name: 'Everyone',
  isCompany: true,
  memberCount: 3,
  adminCount: 2,
  viewerRole: 'admin',
  viewer: {canAppointAdmin: false, canArchive: false, privacyOptions: [], canDelete: false}
});
const design = adminGroup(2, {
  name: 'Design',
  memberCount: 8,
  adminCount: 2,
  lastPostAt: new Date(Date.now() - 5 * 60_000).toISOString(),
  viewerRole: 'member'
});
const orphaned = adminGroup(3, {
  name: 'Book club',
  privacy: 'closed',
  memberCount: 5,
  adminCount: 0,
  isSample: true,
  archivedAt: '2027-01-01T09:00:00Z'
});
const secret = hiddenGroup(4);
/** How a hidden group's row and menu tell it apart: by when it was created, to the minute. */
const secretCreated = formatDateTime(secret.createdAt);
const secretMenu = `Actions for the secret group created ${secretCreated}`;

function renderGroups({
  user = owner,
  groups = [company, design, orphaned, secret],
  members = {},
  path = '/admin/groups',
  routes = {},
  unreachable
}: {
  user?: User;
  groups?: AdminGroup[];
  members?: Record<string, GroupMember[]>;
  path?: string;
  routes?: MockRoutes;
  /** A route Beacon can't be reached at until `reach()` is called. */
  unreachable?: string;
} = {}) {
  const server = groupsAdminRoutes(groups, members);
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

const grid = () => screen.findByRole('grid', {name: 'Groups'});

/** The row whose name (its row header) contains `name`, taken literally. */
async function rowOf(name: string) {
  const literal = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return within(await grid()).findByRole('row', {name: new RegExp(literal)});
}

type UserEvents = ReturnType<typeof renderApp>['user'];

async function openAction(user: UserEvents, row: string, menu: string, action: string) {
  await user.click(within(await rowOf(row)).getByRole('button', {name: menu}));
  await user.click(await screen.findByRole('menuitem', {name: action}));
}

describe('admin: groups', () => {
  it('lists every group with its privacy, state, members, admins and dates', async () => {
    renderGroups();

    expect(await screen.findByRole('heading', {level: 1, name: 'Groups'})).toBeDefined();
    const row = await rowOf('Design');
    expect(row.textContent).toContain('Open');
    expect(row.textContent).toContain('Active');
    expect(row.textContent).toContain('8');
    expect(row.textContent).toContain('5 minutes ago');
    expect(row.textContent).toContain('1 Dec 2026');
    expect(within(row).getByRole('link', {name: 'Design'}).getAttribute('href')).toBe(
      `/groups/${design.id}`
    );
    const everyone = await rowOf('Everyone');
    expect(everyone.textContent).toContain('Company');
    expect(within(everyone).queryByRole('button', {name: /Actions for/})).toBeNull();
    const club = await rowOf('Book club');
    expect(club.textContent).toContain('Closed');
    expect(club.textContent).toContain('Archived');
    expect(club.textContent).toContain('Sample');
    expect(club.textContent).toContain('No admin');
    expect(club.textContent).toContain('None');
  });

  it('lists secret groups the reader is not in without their name or member count', async () => {
    const sampleSecret = hiddenGroup(7, {isSample: true, createdAt: '2027-01-03T15:30:00Z'});
    renderGroups({groups: [secret, sampleSecret]});

    // Two made the same day: each row and its menu say when, to the minute.
    const row = await rowOf(`created ${secretCreated}`);
    expect(row.textContent).toContain('Secret group you’re not in');
    expect(within(row).queryByRole('link')).toBeNull();
    expect(row.textContent).toContain('Secret');
    // No cell shows a count: the time of day elsewhere in the row has digits in every zone.
    const cells = within(row).getAllByRole('gridcell');
    expect(cells.some((cell) => /^\s*\d+\s*$/.test(cell.textContent ?? ''))).toBe(false);
    expect(row.textContent?.match(/Hidden/g)).toHaveLength(2);
    expect(row.textContent).toContain('3 Jan 2027');
    expect(row.textContent).not.toContain('Sample');
    expect(within(row).getByRole('button', {name: secretMenu})).toBeDefined();
    const other = await rowOf(`created ${formatDateTime(sampleSecret.createdAt)}`);
    expect(other.textContent).toContain('Sample');
    expect(
      within(other).getByRole('button', {
        name: `Actions for the secret group created ${formatDateTime(sampleSecret.createdAt)}`
      })
    ).toBeDefined();
  });

  it('says how many groups have no admin, and shows them', async () => {
    const {user, router} = renderGroups({groups: [company, design, orphaned, secret]});

    const alert = await screen.findByRole('heading', {name: '2 groups have no admin'});
    expect(alert).toBeDefined();
    await user.click(screen.getByRole('button', {name: 'Show them'}));

    await waitFor(() => expect(router.state.location.search).toMatchObject({needsAdmin: true}));
    await waitFor(() => expect(screen.queryByRole('row', {name: /Design/})).toBeNull());
    expect(screen.queryByRole('heading', {name: '2 groups have no admin'})).toBeNull();
    expect(
      screen.getByRole<HTMLInputElement>('checkbox', {name: 'Without an admin'}).checked
    ).toBe(true);
  });

  it('filters by what the address says, and keeps filters in the address', async () => {
    const {user, api, router} = renderGroups({path: '/admin/groups?state=archived&privacy=nope'});

    await rowOf('Book club');
    const [first] = api.calls('GET /api/v1/admin/groups');
    expect(first?.url.searchParams.get('state')).toBe('archived');
    expect(first?.url.searchParams.has('privacy')).toBe(false);
    expect(screen.queryByRole('row', {name: /Design/})).toBeNull();

    await user.click(screen.getByRole('button', {name: /Privacy/}));
    await user.click(await screen.findByRole('option', {name: 'Closed'}));
    await waitFor(() =>
      expect(router.state.location.search).toMatchObject({state: 'archived', privacy: 'closed'})
    );

    await user.click(screen.getByRole('button', {name: 'Clear filters'}));
    await waitFor(() => expect(router.state.location.search).toEqual({}));
    expect(await rowOf('Design')).toBeDefined();
    expect(document.activeElement).toBe(screen.getByRole('searchbox', {name: 'Search groups'}));
  });

  it('says when no group matches the filters', async () => {
    renderGroups({path: '/admin/groups?q=zzz'});

    expect(await screen.findByText('No groups match these filters')).toBeDefined();
  });

  it('has a Groups tab in Admin, for owners and admins', async () => {
    renderGroups({user: admin});

    const tab = await screen.findByRole('tab', {name: 'Groups'});
    expect(tab.getAttribute('aria-selected')).toBe('true');
  });

  describe('appointing an admin', () => {
    it('appoints a member the reader picks', async () => {
      const {user, api} = renderGroups({
        members: {
          [design.id]: [memberOf(owner, 'admin'), memberOf(admin, 'moderator'), memberOf(member)]
        }
      });
      await openAction(user, 'Design', 'Actions for Design', 'Appoint an admin…');

      const dialog = await screen.findByRole('dialog');
      expect(
        within(dialog).getByRole('heading', {name: 'Appoint an admin for Design'})
      ).toBeDefined();
      await user.click(within(dialog).getByRole('combobox', {name: 'Member'}));
      await user.keyboard('{ArrowDown}');
      const options = (await screen.findAllByRole('option')).map(option => option.textContent);
      // Admins already are, so they aren't offered.
      expect(options.some(text => text?.includes('Maya Lindqvist'))).toBe(false);
      await user.click(screen.getByRole('option', {name: /Theo Mensah/}));
      await user.click(within(dialog).getByRole('button', {name: 'Appoint admin'}));

      expect(await screen.findByText('Theo Mensah is now an admin of Design')).toBeDefined();
      const [call] = api.calls('POST /api/v1/admin/groups/:id/admins');
      expect(call?.path).toBe(`/api/v1/admin/groups/${design.id}/admins`);
      expect(call?.body).toEqual({userId: member.id});
    });

    it('asks for a member before appointing', async () => {
      const {user, api} = renderGroups({members: {[design.id]: [memberOf(member)]}});
      await openAction(user, 'Design', 'Actions for Design', 'Appoint an admin…');

      const dialog = await screen.findByRole('dialog');
      await within(dialog).findByRole('combobox', {name: 'Member'});
      await user.click(within(dialog).getByRole('button', {name: 'Appoint admin'}));

      expect(await within(dialog).findByText('Choose a member to appoint.')).toBeDefined();
      expect(api.calls('POST /api/v1/admin/groups/:id/admins')).toHaveLength(0);
    });

    it('says when a search finds nobody who isn’t an admin already', async () => {
      const {user} = renderGroups({
        members: {[design.id]: [memberOf(owner, 'admin'), memberOf(member)]}
      });
      await openAction(user, 'Design', 'Actions for Design', 'Appoint an admin…');

      const dialog = await screen.findByRole('dialog');
      await user.type(within(dialog).getByRole('combobox', {name: 'Member'}), 'maya');

      expect(
        await within(dialog).findByText('No members who aren’t admins already match “maya”.')
      ).toBeDefined();
    });

    it('says when nobody in the group can be appointed', async () => {
      const lonely = adminGroup(5, {name: 'Lonely', memberCount: 0, adminCount: 0});
      const {user} = renderGroups({groups: [lonely], members: {[lonely.id]: []}});
      await openAction(user, 'Lonely', 'Actions for Lonely', 'Appoint an admin…');

      const dialog = await screen.findByRole('dialog');
      expect(
        await within(dialog).findByText(/Nobody active is left in Lonely/)
      ).toBeDefined();
      expect(within(dialog).queryByRole('combobox')).toBeNull();
      expect(within(dialog).queryByRole('button', {name: 'Appoint admin'})).toBeNull();
    });

    it('has Beacon pick the member in a secret group the reader is not in', async () => {
      const {user, api} = renderGroups();
      await openAction(user, 'Secret group you’re not in', secretMenu, 'Appoint an admin…');

      const dialog = await screen.findByRole('alertdialog');
      expect(
        within(dialog).getByRole('heading', {name: 'Appoint an admin for this secret group?'})
      ).toBeDefined();
      expect(dialog.textContent).toContain('you can’t see who is');
      expect(dialog.textContent).toContain('The audit log records who.');
      await user.click(within(dialog).getByRole('button', {name: 'Appoint admin'}));

      expect(await screen.findByText('An admin was appointed')).toBeDefined();
      const [call] = api.calls('POST /api/v1/admin/groups/:id/admins');
      expect(call?.body).toEqual({});
    });

    it('shows why the server refused, in the dialog', async () => {
      const {user} = renderGroups({
        members: {[design.id]: [memberOf(member)]},
        routes: {
          'POST /api/v1/admin/groups/:id/admins': () =>
            problem(422, 'validation_failed', {
              errors: [{field: 'userId', message: 'Choose someone active in this group.'}]
            })
        }
      });
      await openAction(user, 'Design', 'Actions for Design', 'Appoint an admin…');
      const dialog = await screen.findByRole('dialog');
      await user.click(within(dialog).getByRole('combobox', {name: 'Member'}));
      await user.keyboard('{ArrowDown}');
      await user.click(await screen.findByRole('option', {name: /Theo Mensah/}));
      await user.click(within(dialog).getByRole('button', {name: 'Appoint admin'}));

      expect(
        await within(dialog).findByText('Choose someone active in this group.')
      ).toBeDefined();
    });
  });

  describe('privacy', () => {
    it('moves a group to a privacy it may have', async () => {
      const {user, api} = renderGroups();
      await openAction(user, 'Design', 'Actions for Design', 'Change privacy…');

      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByRole('heading', {name: 'Change Design’s privacy'})).toBeDefined();
      await user.click(within(dialog).getByRole('radio', {name: /^Closed/}));
      await user.click(within(dialog).getByRole('button', {name: 'Change privacy'}));

      expect(await screen.findByText('Design is now closed')).toBeDefined();
      const [call] = api.calls('PUT /api/v1/admin/groups/:id/privacy');
      expect(call?.body).toEqual({privacy: 'closed'});
      await waitFor(async () => expect((await rowOf('Design')).textContent).toContain('Closed'));
    });

    it('explains why a group with posts only becomes more private', async () => {
      const busy = adminGroup(6, {
        name: 'Busy',
        privacy: 'closed',
        lastPostAt: '2027-01-01T09:00:00Z',
        viewer: {privacyOptions: ['secret']}
      });
      const {user} = renderGroups({groups: [busy]});
      await openAction(user, 'Busy', 'Actions for Busy', 'Change privacy…');

      const dialog = await screen.findByRole('dialog');
      const open = within(dialog).getByRole<HTMLInputElement>('radio', {name: /^Open/});
      expect(open.disabled).toBe(true);
      expect(within(dialog).getByRole<HTMLInputElement>('radio', {name: /^Secret/}).disabled).toBe(
        false
      );
      expect(dialog.textContent).toContain('This group has posts, so it can only become more private');
    });

    it('warns a reader outside the group that it will go out of sight once secret', async () => {
      const {user} = renderGroups();
      await openAction(user, 'Book club', 'Actions for Book club', 'Change privacy…');

      const dialog = await screen.findByRole('dialog');
      await user.click(within(dialog).getByRole('radio', {name: /^Secret/}));

      expect(within(dialog).getByRole('heading', {name: 'You’re not in Book club'})).toBeDefined();
      expect(dialog.textContent).toContain('you won’t see its name or posts any more');
    });

    it('shows the server’s reason when it refuses', async () => {
      const {user} = renderGroups({
        routes: {
          'PUT /api/v1/admin/groups/:id/privacy': () => problem(409, 'privacy_widening')
        }
      });
      await openAction(user, 'Design', 'Actions for Design', 'Change privacy…');
      const dialog = await screen.findByRole('dialog');
      await user.click(within(dialog).getByRole('radio', {name: /^Secret/}));
      await user.click(within(dialog).getByRole('button', {name: 'Change privacy'}));

      expect(
        await within(dialog).findByText(
          'This group has posts now, so it can only become more private.'
        )
      ).toBeDefined();
    });
  });

  describe('archiving', () => {
    it('archives a group after saying what it does', async () => {
      const {user, api} = renderGroups();
      await openAction(user, 'Design', 'Actions for Design', 'Archive…');

      const dialog = await screen.findByRole('alertdialog');
      expect(within(dialog).getByRole('heading', {name: 'Archive Design?'})).toBeDefined();
      expect(dialog.textContent).toContain('nobody can post, join or ask to join');
      await user.click(within(dialog).getByRole('button', {name: 'Archive'}));

      expect(await screen.findByText('Design archived')).toBeDefined();
      expect(api.calls('POST /api/v1/groups/:id/archive')[0]?.path).toBe(
        `/api/v1/groups/${design.id}/archive`
      );
      await waitFor(async () => expect((await rowOf('Design')).textContent).toContain('Archived'));
    });

    it('unarchives an archived group', async () => {
      const {user} = renderGroups();
      await openAction(user, 'Book club', 'Actions for Book club', 'Unarchive…');

      const dialog = await screen.findByRole('alertdialog');
      await user.click(within(dialog).getByRole('button', {name: 'Unarchive'}));

      expect(await screen.findByText('Book club unarchived')).toBeDefined();
    });

    it('offers to try again when Beacon could not be reached', async () => {
      const {user, reach} = renderGroups({unreachable: 'POST /api/v1/groups/:id/archive'});
      await openAction(user, 'Design', 'Actions for Design', 'Archive…');
      await user.click(
        within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Archive'})
      );

      expect(await screen.findByText(`Design wasn’t archived. ${UNREACHABLE}`)).toBeDefined();
      reach();
      await user.click(screen.getByRole('button', {name: 'Try again'}));
      expect(await screen.findByText('Design archived')).toBeDefined();
    });
  });

  describe('deleting and restoring', () => {
    const gone = deletedGroup(5, {name: 'Old launches', archivedAt: '2026-12-20T09:00:00Z'});

    it('deletes a group once its name is typed, and says it can be restored', async () => {
      const {user, api} = renderGroups();
      await openAction(user, 'Design', 'Actions for Design', 'Delete…');

      const dialog = await screen.findByRole('alertdialog');
      expect(within(dialog).getByRole('heading', {name: 'Delete Design?'})).toBeDefined();
      expect(dialog.textContent).toContain('You can restore it from Admin › Groups.');
      const remove = within(dialog).getByRole('button', {name: 'Delete'});
      const field = within(dialog).getByRole('textbox', {
        name: 'Type the group’s name to confirm'
      });
      // Keyboard users type straight away.
      await waitFor(() => expect(document.activeElement).toBe(field));
      await user.type(field, 'Desig');
      expect(remove.hasAttribute('disabled')).toBe(true);
      // Matched as the server matches it: trimmed, whatever the case.
      await user.type(field, 'N ');
      expect(remove.hasAttribute('disabled')).toBe(false);
      await user.click(remove);

      expect(await screen.findByText('Design deleted')).toBeDefined();
      expect(api.calls('POST /api/v1/admin/groups/:id/delete')[0]?.body).toEqual({
        confirmName: 'DesigN '
      });
      // Deleted groups are listed only under Deleted.
      await waitFor(() => expect(screen.queryByRole('row', {name: /Design/})).toBeNull());
    });

    it('never offers to delete the company group or a hidden secret group', async () => {
      const {user} = renderGroups();

      const everyone = await rowOf('Everyone');
      expect(within(everyone).queryByRole('button', {name: /Actions for/})).toBeNull();
      const hidden = await rowOf(`created ${secretCreated}`);
      await user.click(within(hidden).getByRole('button', {name: secretMenu}));
      expect(await screen.findByRole('menuitem', {name: 'Appoint an admin…'})).toBeDefined();
      expect(screen.queryByRole('menuitem', {name: 'Delete…'})).toBeNull();
    });

    it('says why a deletion was refused, without offering to try again', async () => {
      const {user} = renderGroups({
        routes: {
          'POST /api/v1/admin/groups/:id/delete': () =>
            problem(422, 'validation_failed', {
              errors: [{field: 'confirmName', message: 'That’s not this group’s name.'}]
            })
        }
      });
      await openAction(user, 'Design', 'Actions for Design', 'Delete…');
      const dialog = await screen.findByRole('alertdialog');
      await user.type(within(dialog).getByRole('textbox'), 'Design');
      await user.click(within(dialog).getByRole('button', {name: 'Delete'}));

      expect(
        await screen.findByText('Design wasn’t deleted. That’s not this group’s name.')
      ).toBeDefined();
      expect(screen.queryByRole('button', {name: 'Try again'})).toBeNull();
    });

    it('lists deleted groups with when and by whom, offering only to restore them', async () => {
      const {user} = renderGroups({
        groups: [company, design, gone],
        path: '/admin/groups?state=deleted'
      });

      const row = await rowOf('Old launches');
      expect(screen.queryByRole('row', {name: /Design/})).toBeNull();
      expect(row.textContent).toContain('Deleted');
      expect(row.textContent).toContain(formatDateTime(gone.deletedAt!));
      expect(row.textContent).toContain(`by ${owner.displayName}`);
      expect(within(row).queryByRole('link')).toBeNull();
      await user.click(within(row).getByRole('button', {name: 'Actions for Old launches'}));
      const items = await screen.findAllByRole('menuitem');
      expect(items.map(item => item.textContent)).toEqual(['Restore…']);
    });

    it('restores a group as it was, still archived', async () => {
      const {user, api} = renderGroups({
        groups: [company, design, gone],
        path: '/admin/groups?state=deleted'
      });
      await openAction(user, 'Old launches', 'Actions for Old launches', 'Restore…');

      const dialog = await screen.findByRole('alertdialog');
      expect(within(dialog).getByRole('heading', {name: 'Restore Old launches?'})).toBeDefined();
      expect(dialog.textContent).toContain('come back as they were. It stays archived.');
      await user.click(within(dialog).getByRole('button', {name: 'Restore'}));

      expect(await screen.findByText('Old launches restored')).toBeDefined();
      expect(api.calls('POST /api/v1/admin/groups/:id/restore')[0]?.path).toBe(
        `/api/v1/admin/groups/${gone.id}/restore`
      );
      expect(await screen.findByText('No deleted groups')).toBeDefined();
    });

    it('restores a deleted secret group the reader is not in, from its hidden row', async () => {
      const hiddenGone = deletedGroup(6, {
        name: null,
        privacy: 'secret',
        isHidden: true,
        memberCount: null,
        deletedBy: null,
        createdAt: '2027-01-03T09:00:00Z'
      });
      const created = formatDateTime(hiddenGone.createdAt);
      const {user, api} = renderGroups({
        groups: [company, hiddenGone],
        path: '/admin/groups?state=deleted'
      });

      const row = await rowOf(`created ${created}`);
      expect(row.textContent).toContain('Deleted');
      expect(row.textContent).not.toContain(' by ');
      await openAction(
        user,
        `created ${created}`,
        `Actions for the secret group created ${created}`,
        'Restore…'
      );
      const dialog = await screen.findByRole('alertdialog');
      expect(
        within(dialog).getByRole('heading', {name: `Restore the secret group created ${created}?`})
      ).toBeDefined();
      expect(dialog.textContent).toContain('you still won’t see its name or posts');
      await user.click(within(dialog).getByRole('button', {name: 'Restore'}));

      expect(await screen.findByText('The secret group was restored')).toBeDefined();
      expect(api.calls('POST /api/v1/admin/groups/:id/restore')[0]?.path).toBe(
        `/api/v1/admin/groups/${hiddenGone.id}/restore`
      );
    });

    it('offers the Deleted state among the filters', async () => {
      const {user, router} = renderGroups();
      await rowOf('Design');

      await user.click(screen.getByRole('button', {name: /State/}));
      await user.click(await screen.findByRole('option', {name: 'Deleted'}));

      await waitFor(() => expect(router.state.location.search).toMatchObject({state: 'deleted'}));
      expect(await screen.findByText('No deleted groups')).toBeDefined();
    });
  });
});
