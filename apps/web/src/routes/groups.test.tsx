import type {Group, GroupSummary} from '@beacon/core';
import {screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {
  design,
  everyone,
  groupFixture,
  groupSummaryOf,
  leadership
} from '../test/fixtures';
import {json, type MockRoutes, problem} from '../test/mockApi';
import {renderApp} from '../test/renderApp';

function page(items: GroupSummary[], nextCursor: string | null = null) {
  return json({items, nextCursor});
}

/** `GET /groups` answers by scope, as the server does. */
function groupsRoutes({
  mine = [],
  discover = []
}: {
  mine?: Group[];
  discover?: Group[];
}): MockRoutes {
  return {
    'GET /api/v1/groups': ({url}) => {
      if (url.searchParams.get('scope') === 'mine') return page(mine.map(groupSummaryOf));
      const q = url.searchParams.get('q')?.toLowerCase() ?? '';
      return page(
        discover.filter(group => group.name.toLowerCase().includes(q)).map(groupSummaryOf)
      );
    }
  };
}

describe('groups', () => {
  it('lists your groups, each linking to its page with its privacy and size', async () => {
    const {api} = renderApp('/groups', {routes: groupsRoutes({mine: [everyone, design]})});

    const list = await screen.findByRole('grid', {name: 'Your groups'});
    await within(list).findByRole('row', {name: /Design/});
    const rows = within(list).getAllByRole('row');
    expect(rows.map(row => row.textContent)).toEqual([
      'EveryoneOpen · 3 members',
      'DesignOpen · 8 members'
    ]);
    expect(rows[1]?.getAttribute('data-href')).toBe(`/groups/${design.id}`);
    expect(api.calls('GET /api/v1/groups')[0]?.url.searchParams.get('scope')).toBe('mine');
    await waitFor(() => expect(document.title).toBe('Groups · Beacon'));
  });

  it('marks archived groups', async () => {
    const archived = groupFixture(9, {name: 'Old project', archivedAt: '2026-12-01T00:00:00Z'});
    renderApp('/groups', {routes: groupsRoutes({mine: [archived]})});

    expect(
      await screen.findByRole('row', {name: /Old project/})
    ).toHaveProperty('textContent', 'Old projectOpen · 12 members · Archived');
  });

  it('filters your groups as you type, keeping the search in the address', async () => {
    const {user, router} = renderApp('/groups', {
      routes: groupsRoutes({mine: [everyone, design]})
    });
    await screen.findByRole('row', {name: /Design/});

    await user.type(screen.getByRole('searchbox', {name: 'Search groups'}), 'des');

    expect(
      await screen.findByRole('grid', {name: 'Your groups matching “des”'}, {timeout: 2000})
    ).toBeDefined();
    expect(screen.queryByRole('row', {name: /Everyone/})).toBeNull();
    expect(router.state.location.search).toEqual({q: 'des'});
  });

  it('points someone in no groups to Discover', async () => {
    const {user, router} = renderApp('/groups', {
      routes: groupsRoutes({discover: [leadership]})
    });

    await user.click(await screen.findByRole('button', {name: 'Discover groups'}));

    expect(router.state.location.search).toEqual({tab: 'discover'});
    expect(await screen.findByRole('row', {name: /Leadership/})).toBeDefined();
  });

  it('discovers groups to join, searched on the server', async () => {
    const {api} = renderApp('/groups?tab=discover&q=lead', {
      routes: groupsRoutes({discover: [leadership, design]})
    });

    const list = await screen.findByRole('grid', {name: 'Groups to discover matching “lead”'});
    expect(await within(list).findByRole('row', {name: /Leadership/})).toHaveProperty(
      'textContent',
      'LeadershipClosed · 5 members'
    );
    const request = api.calls('GET /api/v1/groups').find(
      call => call.url.searchParams.get('scope') === 'discover'
    );
    expect(request?.url.searchParams.get('q')).toBe('lead');
    expect(request?.url.searchParams.get('limit')).toBe('25');
  });

  it('creates a group and opens it', async () => {
    const created = groupFixture(20, {
      name: 'Book club',
      description: 'Monthly reads.',
      privacy: 'closed',
      viewerRole: 'admin',
      memberCount: 1
    });
    const {user, api, router} = renderApp('/groups', {
      routes: {
        ...groupsRoutes({}),
        'POST /api/v1/groups': () => json(created, {status: 201}),
        'GET /api/v1/groups/:id': () => json(created),
        'GET /api/v1/groups/:id/posts': () => json({pinned: [], items: [], nextCursor: null})
      }
    });

    await user.click(await screen.findByRole('button', {name: 'Create group'}));
    const dialog = await screen.findByRole('dialog', {name: 'Create a group'});
    await user.type(within(dialog).getByRole('textbox', {name: 'Name'}), ' Book club ');
    await user.type(within(dialog).getByRole('textbox', {name: 'Description'}), 'Monthly reads.');
    await user.click(within(dialog).getByRole('radio', {name: /^Closed/}));
    await user.click(within(dialog).getByRole('button', {name: 'Create group'}));

    await waitFor(() => expect(router.state.location.pathname).toBe(`/groups/${created.id}`));
    expect(api.calls('POST /api/v1/groups')[0]?.body).toEqual({
      name: 'Book club',
      description: 'Monthly reads.',
      privacy: 'closed',
      posting: 'members'
    });
    expect(await screen.findByText('Book club created.')).toBeDefined();
    expect(await screen.findByRole('heading', {level: 1, name: 'Book club'})).toBeDefined();
  });

  it('asks for a name before creating a group', async () => {
    const {user, api} = renderApp('/groups', {routes: groupsRoutes({})});

    await user.click(await screen.findByRole('button', {name: 'Create group'}));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', {name: 'Create group'}));

    expect(await within(dialog).findByText('Enter a name for the group.')).toBeDefined();
    expect(api.calls('POST /api/v1/groups')).toHaveLength(0);
  });

  it('shows the server’s objection on the field it concerns', async () => {
    const {user} = renderApp('/groups', {
      routes: {
        ...groupsRoutes({}),
        'POST /api/v1/groups': () =>
          problem(422, 'validation_failed', {
            errors: [{field: 'name', message: 'A group with this name already exists.'}]
          })
      }
    });

    await user.click(await screen.findByRole('button', {name: 'Create group'}));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('textbox', {name: 'Name'}), 'Design');
    await user.click(within(dialog).getByRole('button', {name: 'Create group'}));

    expect(
      await within(dialog).findByText('A group with this name already exists.')
    ).toBeDefined();
    await waitFor(() =>
      expect(document.activeElement).toBe(within(dialog).getByRole('textbox', {name: 'Name'}))
    );
  });
});
