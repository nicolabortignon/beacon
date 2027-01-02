import type {Group, GroupSummary} from '@beacon/core';
// The style macro's `style()`, called as a plain function, names the classes a macro call makes.
import {style} from '@react-spectrum/s2/style';
import {act, screen, waitFor, within} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {
  design,
  everyone,
  groupFixture,
  groupSummaryOf,
  leadership
} from '../test/fixtures';
import {giveElementsASize, removeElementSizes} from '../test/elementSize';
import {watchIntersections} from '../test/intersection';
import {json, type MockApi, type MockHandler, type MockRoutes, problem} from '../test/mockApi';
import {renderApp} from '../test/renderApp';
import {setScreenWidth} from '../test/screenWidth';

function page(items: GroupSummary[], nextCursor: string | null = null) {
  return json({items, nextCursor});
}

/** `count` groups to discover, named "Group <from>" onwards. */
function someGroups(count: number, from: number): GroupSummary[] {
  return Array.from({length: count}, (_, index) => groupSummaryOf(groupFixture(from + index)));
}

/** Whether `element` has every class `styles` sets (less the marker each style() call adds). */
function hasStyle(element: Element | null, styles: string): boolean {
  const own = new Set(element?.getAttribute('class')?.split(' '));
  return styles
    .split(' ')
    .filter(name => name !== '' && !name.startsWith('-macro-static-'))
    .every(name => own.has(name));
}

/** Gives anything that would start loading on its own the time to do so. */
const settle = () => new Promise(resolve => setTimeout(resolve, 20));

/**
 * `GET /groups` for someone in no groups, with 28 to discover: 25, then (by `nextPage`, which
 * defaults to the last 3) the rest.
 */
function discoverInPages(nextPage: MockHandler = () => page(someGroups(3, 125))): MockRoutes {
  return {
    'GET /api/v1/groups': request => {
      const {searchParams} = request.url;
      if (searchParams.get('scope') === 'mine') return page([]);
      if (searchParams.get('cursor') === 'page-2') return nextPage(request);
      return page(someGroups(25, 100), 'page-2');
    }
  };
}

/** The requests made for groups to discover, in order. */
function discoverRequests(api: MockApi) {
  return api
    .calls('GET /api/v1/groups')
    .filter(call => call.url.searchParams.get('scope') === 'discover');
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
  // Phones and tablets held upright: the groups are lists. From 1024px they're cards (below).
  beforeEach(() => {
    setScreenWidth(390);
  });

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
    await waitFor(() => expect(document.title).toBe('Groups · Northwind'));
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

  it('switches between your groups and Discover, keeping the tab in the address', async () => {
    const {user, router} = renderApp('/groups', {
      routes: groupsRoutes({mine: [design], discover: [leadership]})
    });
    await within(await screen.findByRole('grid', {name: 'Your groups'})).findByRole('row', {
      name: /Design/
    });

    await user.click(screen.getByRole('tab', {name: 'Discover'}));

    expect(router.state.location.search).toEqual({tab: 'discover'});
    const discover = await screen.findByRole('grid', {name: 'Groups to discover'});
    expect(await within(discover).findByRole('row', {name: /Leadership/})).toBeDefined();

    await user.click(screen.getByRole('tab', {name: 'Your groups'}));

    expect(router.state.location.search).toEqual({});
    expect(
      await within(await screen.findByRole('grid', {name: 'Your groups'})).findByRole('row', {
        name: /Design/
      })
    ).toBeDefined();
  });

  it('searches Discover on the server as you type', async () => {
    const {user, api, router} = renderApp('/groups?tab=discover', {
      routes: groupsRoutes({discover: [leadership, design]})
    });
    await screen.findByRole('row', {name: /Design/});

    await user.type(screen.getByRole('searchbox', {name: 'Search groups'}), 'lead');

    const list = await screen.findByRole(
      'grid',
      {name: 'Groups to discover matching “lead”'},
      {timeout: 2000}
    );
    expect(await within(list).findByRole('row', {name: /Leadership/})).toBeDefined();
    expect(within(list).queryByRole('row', {name: /Design/})).toBeNull();
    expect(router.state.location.search).toEqual({tab: 'discover', q: 'lead'});
    expect(api.calls('GET /api/v1/groups').at(-1)?.url.searchParams.get('q')).toBe('lead');
  });

  it('shows more groups when asked, still searched, and moves focus to the first', async () => {
    const {user, api} = renderApp('/groups?tab=discover&q=group', {routes: discoverInPages()});
    const list = await screen.findByRole('grid', {name: 'Groups to discover matching “group”'});
    await within(list).findByRole('row', {name: /Group 124/});

    await user.click(screen.getByRole('button', {name: 'Show more groups'}));

    const first = await within(list).findByRole('row', {name: /Group 125/});
    expect(within(list).getAllByRole('row').map(row => row.getAttribute('data-key'))).toEqual(
      someGroups(28, 100).map(group => group.id)
    );
    const next = discoverRequests(api)[1]?.url.searchParams;
    expect(next?.get('q')).toBe('group');
    expect(next?.get('cursor')).toBe('page-2');
    // That was the last page, so the button has gone; focus went to the first group it added.
    await waitFor(() => expect(document.activeElement).toBe(first));
    expect(screen.queryByRole('button', {name: 'Show more groups'})).toBeNull();
  });

  it('never loads more groups on its own; more come from a button under the list', async () => {
    const intersections = watchIntersections();
    const {api} = renderApp('/groups?tab=discover', {routes: discoverInPages()});
    const list = await screen.findByRole('grid', {name: 'Groups to discover'});
    await within(list).findByRole('row', {name: /Group 124/});

    act(() => intersections.scrollEverywhere());
    await settle();
    act(() => intersections.scrollEverywhere());
    await settle();

    // Nothing in the list watches for its end: now that the list is as tall as its rows, the end
    // would always count as in view, and every page would load, one after another.
    expect(list.querySelector('[data-testid="loadMoreSentinel"]')).toBeNull();
    expect(discoverRequests(api)).toHaveLength(1);
    // The button comes after the list, and the version at the bottom of the page after both.
    const more = screen.getByRole('button', {name: 'Show more groups'});
    expect(list.compareDocumentPosition(more) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const footer = await screen.findByRole('contentinfo');
    expect(more.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('offers to try again when groups to discover cannot be loaded', async () => {
    let attempts = 0;
    const {user} = renderApp('/groups?tab=discover', {
      routes: {
        'GET /api/v1/groups': ({url}) => {
          if (url.searchParams.get('scope') === 'mine') return page([]);
          return ++attempts === 1
            ? new Response('Bad gateway', {status: 502})
            : page([groupSummaryOf(leadership)]);
        }
      }
    });

    expect(await screen.findByRole('heading', {name: 'Groups couldn’t be loaded'})).toBeDefined();
    await user.click(screen.getByRole('button', {name: 'Try again'}));

    expect(await screen.findByRole('row', {name: /Leadership/})).toBeDefined();
  });

  it('offers to try again when more groups cannot be loaded, keeping focus on hand', async () => {
    let attempts = 0;
    const {user} = renderApp('/groups?tab=discover', {
      routes: discoverInPages(() =>
        ++attempts === 1
          ? new Response('Bad gateway', {status: 502})
          : page(someGroups(3, 125), 'page-3')
      )
    });
    const list = await screen.findByRole('grid', {name: 'Groups to discover'});
    await within(list).findByRole('row', {name: /Group 124/});

    await user.click(screen.getByRole('button', {name: 'Show more groups'}));

    const alert = await screen.findByRole('alert');
    expect(
      within(alert).getByRole('heading', {name: 'More groups couldn’t be loaded'})
    ).toBeDefined();
    const tryAgain = within(alert).getByRole('button', {name: 'Try again'});
    await waitFor(() => expect(document.activeElement).toBe(tryAgain));
    expect(screen.queryByRole('button', {name: 'Show more groups'})).toBeNull();

    await user.click(tryAgain);

    const first = await within(list).findByRole('row', {name: /Group 125/});
    await waitFor(() => expect(document.activeElement).toBe(first));
    expect(screen.queryByRole('alert')).toBeNull();
    // More are still to come.
    expect(screen.getByRole('button', {name: 'Show more groups'})).toBeDefined();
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

describe('groups on wide screens', () => {
  beforeEach(() => {
    setScreenWidth(1024);
    // S2's CardView lays its cards out from its own width, which jsdom doesn't have.
    giveElementsASize();
  });
  afterEach(removeElementSizes);

  /** The cards in S2's CardView named `name`, once `first` is among them. */
  async function cards(name: string, first: RegExp) {
    const grid = await screen.findByRole('grid', {name});
    await within(grid).findByRole('row', {name: first});
    // A grid of cards (React Aria's grid layout, with arrow keys both ways), not a list.
    expect(grid.dataset.layout).toBe('grid');
    return {grid, rows: within(grid).getAllByRole('row')};
  }

  it('shows your groups as cards, each a link with its privacy, size, last post and role', async () => {
    const led = groupFixture(8, {name: 'Book club', viewerRole: 'admin', lastPostAt: null});
    renderApp('/groups', {routes: groupsRoutes({mine: [design, led]})});

    const {rows} = await cards('Your groups', /Book club/);
    expect(rows.map(row => row.getAttribute('aria-label'))).toEqual(['Design', 'Book club']);
    expect(rows.map(row => row.getAttribute('data-href'))).toEqual([
      `/groups/${design.id}`,
      `/groups/${led.id}`
    ]);
    expect(within(rows[0]!).getByText('Open · 8 members')).toBeDefined();
    expect(rows[0]!.textContent).toContain('Last post ');
    expect(rows[0]!.querySelector('time')?.getAttribute('dateTime')).toBe(design.lastPostAt);
    expect(within(rows[0]!).queryByText('Admin')).toBeNull();
    expect(within(rows[1]!).getByText('No posts yet')).toBeDefined();
    // The reader's role, where it's more than a member's.
    expect(within(rows[1]!).getByText('Admin')).toBeDefined();
  });

  it('lines up descriptions across a row, whether or not a card has a role badge', async () => {
    const led = groupFixture(8, {name: 'Book club', viewerRole: 'admin'});
    renderApp('/groups', {routes: groupsRoutes({mine: [design, led]})});

    const {rows} = await cards('Your groups', /Book club/);
    // A row's cards share its height, and S2 spreads a card's title and description down to its
    // footer. A footer with S2's small badge (24px) is taller than one with only "Last post"
    // (16px), so that card's description sat 8px higher than its neighbours'. Every footer is
    // at least a small badge high, badge or not.
    const footers = rows.map(row => row.querySelector('footer'));
    expect(within(footers[1]!).getByText('Admin')).toBeDefined();
    expect(within(footers[0]!).queryByText('Admin')).toBeNull();
    for (const footer of footers) {
      expect(hasStyle(footer, style({minHeight: 24}))).toBe(true);
    }
  });

  it('moves between cards with the arrow keys, and opens one with Enter', async () => {
    const {user, router} = renderApp('/groups', {
      routes: {
        ...groupsRoutes({mine: [everyone, design]}),
        'GET /api/v1/groups/:id': () => json(design),
        'GET /api/v1/groups/:id/posts': () => json({pinned: [], items: [], nextCursor: null})
      }
    });
    const {rows} = await cards('Your groups', /Design/);
    screen.getByRole('tab', {name: 'Your groups'}).focus();

    // From the tabs, past the selected tab's panel, into the grid: one stop for all its cards.
    await user.tab();
    if (document.activeElement !== rows[0]) await user.tab();
    expect(document.activeElement).toBe(rows[0]);
    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(rows[1]);
    await user.keyboard('{Enter}');

    await waitFor(() => expect(router.state.location.pathname).toBe(`/groups/${design.id}`));
  });

  it('shows more groups to discover under the cards, with focus on the first new one', async () => {
    const {user, api} = renderApp('/groups?tab=discover&q=group', {routes: discoverInPages()});
    const {grid} = await cards('Groups to discover matching “group”', /Group 124/);

    await user.click(screen.getByRole('button', {name: 'Show more groups'}));

    const first = await within(grid).findByRole('row', {name: /Group 125/});
    expect(within(grid).getAllByRole('row').map(row => row.getAttribute('data-key'))).toEqual(
      someGroups(28, 100).map(group => group.id)
    );
    expect(discoverRequests(api)[1]?.url.searchParams.get('cursor')).toBe('page-2');
    await waitFor(() => expect(document.activeElement).toBe(first));
    expect(screen.queryByRole('button', {name: 'Show more groups'})).toBeNull();
  });

  it('never loads more cards on its own; more come from a button under them', async () => {
    const intersections = watchIntersections();
    const {api} = renderApp('/groups?tab=discover', {routes: discoverInPages()});
    const {grid} = await cards('Groups to discover', /Group 124/);

    act(() => intersections.scrollEverywhere());
    await settle();

    expect(discoverRequests(api)).toHaveLength(1);
    const more = screen.getByRole('button', {name: 'Show more groups'});
    expect(grid.compareDocumentPosition(more) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('says so when you’re in no groups yet, not while they load', async () => {
    let answer = () => {};
    const answered = new Promise<void>(resolve => (answer = resolve));
    renderApp('/groups', {
      routes: {
        'GET /api/v1/groups': async () => {
          await answered;
          return page([]);
        }
      }
    });

    expect(await screen.findByRole('grid', {name: 'Your groups'})).toBeDefined();
    await settle();
    expect(screen.queryByRole('heading', {name: 'You’re not in any groups yet'})).toBeNull();

    answer();

    expect(
      await screen.findByRole('heading', {name: 'You’re not in any groups yet'})
    ).toBeDefined();
    expect(screen.getByRole('button', {name: 'Discover groups'})).toBeDefined();
  });

  it('offers to try again when groups to discover cannot be loaded', async () => {
    let attempts = 0;
    const {user} = renderApp('/groups?tab=discover', {
      routes: {
        'GET /api/v1/groups': ({url}) => {
          if (url.searchParams.get('scope') === 'mine') return page([]);
          return ++attempts === 1
            ? new Response('Bad gateway', {status: 502})
            : page([groupSummaryOf(leadership)]);
        }
      }
    });

    await user.click(await screen.findByRole('button', {name: 'Try again'}));

    expect((await cards('Groups to discover', /Leadership/)).rows).toHaveLength(1);
  });

  it('turns the cards into a list below 1024px, and back', async () => {
    const display = setScreenWidth(1024);
    renderApp('/groups', {routes: groupsRoutes({mine: [everyone, design]})});
    await cards('Your groups', /Design/);

    display.resize(390);

    const list = await screen.findByRole('grid', {name: 'Your groups'});
    await waitFor(() => expect(list.dataset.layout).not.toBe('grid'));
    expect(within(list).getByRole('row', {name: /Design/}).textContent).toBe(
      'DesignOpen · 8 members'
    );

    display.resize(1024);

    await waitFor(() =>
      expect(screen.getByRole('grid', {name: 'Your groups'}).dataset.layout).toBe('grid')
    );
  });

  it('spans the page', async () => {
    renderApp('/groups', {routes: groupsRoutes({mine: [design]})});
    await cards('Your groups', /Design/);

    expect(document.querySelector<HTMLElement>('[data-page-width]')?.dataset.pageWidth).toBe(
      'full'
    );
    expect(screen.getByRole('heading', {level: 1, name: 'Groups'})).toBeDefined();
  });
});
