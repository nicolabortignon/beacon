import type {OrgChartPage, OrgChartPerson} from '@beacon/core';
import {act, screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {member, owner, profileOf, summaryOf} from '../test/fixtures';
import {json, type MockRoutes, problem} from '../test/mockApi';
import {renderApp} from '../test/renderApp';
import {ORG_CHART_PAGE_SIZE} from './orgChartApi';

function idOf(n: number): string {
  return `0190a5d2-0000-7000-8000-${String(n).padStart(12, '0')}`;
}

function chartPerson(n: number, displayName: string, reportCount = 0): OrgChartPerson {
  return {id: idOf(n), displayName, jobTitle: `Job ${n}`, department: 'Finance', reportCount};
}

const ceo = chartPerson(1, 'Zara Chief', 2);
const vp = chartPerson(2, 'Victor Vice', 2);
const cto = chartPerson(3, 'Cleo Tech', 0);
const ivy = chartPerson(4, 'Ivy Engineer', 0);
const lee = chartPerson(5, 'Lee Lead', 0);
const loner = chartPerson(6, 'Lou Loner', 0);

function page(items: OrgChartPerson[], nextCursor: string | null = null) {
  return json({items, nextCursor} satisfies OrgChartPage);
}

/** Zara leads Victor and Cleo; Victor leads Ivy and Lee; Lou has no manager. */
function organisation(): MockRoutes {
  const reports: Record<string, OrgChartPerson[]> = {
    [ceo.id]: [vp, cto],
    [vp.id]: [ivy, lee]
  };
  return {
    'GET /api/v1/org-chart': () => page([ceo, loner]),
    'GET /api/v1/org-chart/:id/reports': ({params}) => page(reports[params.id!] ?? [])
  };
}

const chart = () => screen.findByRole('treegrid', {name: 'Org chart'});

function rowNames(tree: HTMLElement): string[] {
  return within(tree)
    .getAllByRole('row')
    .map(row => row.getAttribute('aria-label') ?? row.textContent ?? '');
}

function rowFor(tree: HTMLElement, name: string): HTMLElement {
  return within(tree).getByRole('row', {name: new RegExp(`^${name}`)});
}

/** Focuses a row, as tabbing into the tree or clicking it would. */
function focus(row: HTMLElement) {
  act(() => row.focus());
  expect(document.activeElement).toBe(row);
}

describe('People tabs', () => {
  it('switches between the directory and the org chart, each with its own address', async () => {
    const {user, router} = renderApp('/people', {
      routes: {
        ...organisation(),
        'GET /api/v1/users': () => json({items: [summaryOf(owner)], nextCursor: null})
      }
    });
    await screen.findByRole('grid', {name: 'People'});
    expect(screen.getByRole('tab', {name: 'Directory'}).getAttribute('aria-selected')).toBe('true');

    await user.click(screen.getByRole('tab', {name: 'Org chart'}));

    expect(await chart()).toBeDefined();
    expect(router.state.location.search).toEqual({tab: 'org-chart'});
    await waitFor(() => expect(document.title).toBe('Org chart · People · Beacon'));
    expect(screen.queryByRole('searchbox', {name: 'Search people'})).toBeNull();

    await user.click(screen.getByRole('tab', {name: 'Directory'}));
    expect(await screen.findByRole('grid', {name: 'People'})).toBeDefined();
    expect(router.state.location.search).toEqual({});
  });
});

describe('org chart', () => {
  it('starts from the top: each card names the person, their job and their reports', async () => {
    const {api} = renderApp('/people?tab=org-chart', {routes: organisation()});
    const tree = await chart();

    const zara = await within(tree).findByRole('row', {name: /^Zara Chief/});
    expect(zara.getAttribute('aria-label')).toBe('Zara Chief, Job 1 · Finance, 2 reports');
    expect(zara.getAttribute('aria-level')).toBe('1');
    expect(zara.getAttribute('aria-posinset')).toBe('1');
    expect(zara.getAttribute('aria-setsize')).toBe('2');
    expect(zara.getAttribute('aria-expanded')).toBe('false');
    expect(zara.getAttribute('data-href')).toBe(`/people/${ceo.id}`);
    expect(zara.textContent).toContain('2 reports');
    const lou = rowFor(tree, 'Lou Loner');
    expect(lou.getAttribute('aria-label')).toBe('Lou Loner, Job 6 · Finance');
    expect(lou.hasAttribute('aria-expanded')).toBe(false);
    expect(api.calls('GET /api/v1/org-chart')[0]?.url.searchParams.get('limit')).toBe(
      String(ORG_CHART_PAGE_SIZE)
    );
  });

  it('opens and closes branches with the arrow keys, announcing levels and positions', async () => {
    const {user, api} = renderApp('/people?tab=org-chart', {routes: organisation()});
    const tree = await chart();
    focus(await within(tree).findByRole('row', {name: /^Zara Chief/}));

    await user.keyboard('{ArrowRight}');

    const victor = await within(tree).findByRole('row', {name: /^Victor Vice/});
    expect(rowFor(tree, 'Zara Chief').getAttribute('aria-expanded')).toBe('true');
    expect(victor.getAttribute('aria-level')).toBe('2');
    expect(victor.getAttribute('aria-posinset')).toBe('1');
    expect(victor.getAttribute('aria-setsize')).toBe('2');
    expect(rowNames(tree).map(label => label.split(',')[0])).toEqual([
      'Zara Chief',
      'Victor Vice',
      'Cleo Tech',
      'Lou Loner'
    ]);
    expect(api.calls('GET /api/v1/org-chart/:id/reports')[0]?.params.id).toBe(ceo.id);

    // Down moves into the branch; Right opens Victor's; Left closes it, then goes up to Zara.
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(victor);
    await user.keyboard('{ArrowRight}');
    const ivyRow = await within(tree).findByRole('row', {name: /^Ivy Engineer/});
    expect(ivyRow.getAttribute('aria-level')).toBe('3');
    await user.keyboard('{ArrowLeft}');
    await waitFor(() => expect(within(tree).queryByRole('row', {name: /^Ivy Engineer/})).toBeNull());
    await user.keyboard('{ArrowLeft}');
    expect(document.activeElement).toBe(rowFor(tree, 'Zara Chief'));
    await user.keyboard('{ArrowLeft}');
    await waitFor(() => expect(within(tree).queryByRole('row', {name: /^Victor Vice/})).toBeNull());

    await user.keyboard('{End}');
    expect(document.activeElement).toBe(rowFor(tree, 'Lou Loner'));
    await user.keyboard('{Home}');
    expect(document.activeElement).toBe(rowFor(tree, 'Zara Chief'));
  });

  it('opens and closes a branch from its reports button', async () => {
    const {user} = renderApp('/people?tab=org-chart', {routes: organisation()});
    const tree = await chart();
    const zara = await within(tree).findByRole('row', {name: /^Zara Chief/});

    await user.click(within(zara).getByRole('button', {name: /Expand/}));
    expect(await within(tree).findByRole('row', {name: /^Cleo Tech/})).toBeDefined();

    await user.click(within(zara).getByRole('button', {name: /Collapse/}));
    await waitFor(() => expect(within(tree).queryByRole('row', {name: /^Cleo Tech/})).toBeNull());
  });

  it('opens a profile with Enter', async () => {
    const {user, router} = renderApp('/people?tab=org-chart', {
      routes: {
        ...organisation(),
        'GET /api/v1/users/:id': () => json(profileOf(member))
      }
    });
    focus(await within(await chart()).findByRole('row', {name: /^Lou Loner/}));

    await user.keyboard('{Enter}');

    await waitFor(() => expect(router.state.location.pathname).toBe(`/people/${loner.id}`));
  });

  it('shows more of a big level when asked', async () => {
    const first = Array.from({length: 3}, (_, index) => chartPerson(10 + index, `Report ${index}`));
    const rest = [chartPerson(20, 'Report 3'), chartPerson(21, 'Report 4')];
    const big = {...ceo, reportCount: 5};
    const {user, api} = renderApp('/people?tab=org-chart', {
      routes: {
        'GET /api/v1/org-chart': () => page([big]),
        'GET /api/v1/org-chart/:id/reports': ({url}) =>
          url.searchParams.get('cursor') === 'more' ? page(rest) : page(first, 'more')
      }
    });
    const tree = await chart();
    focus(await within(tree).findByRole('row', {name: /^Zara Chief/}));
    await user.keyboard('{ArrowRight}');
    const more = await within(tree).findByRole('row', {name: 'Show 2 more'});

    focus(more);
    await user.keyboard('{Enter}');

    // Focus moves to the first person the page adds.
    const report3 = await within(tree).findByRole('row', {name: /^Report 3/});
    await waitFor(() => expect(document.activeElement).toBe(report3));
    expect(rowFor(tree, 'Report 4')).toBeDefined();
    expect(within(tree).queryByRole('row', {name: 'Show 2 more'})).toBeNull();
    const calls = api.calls('GET /api/v1/org-chart/:id/reports');
    expect(calls.map(call => call.url.searchParams.get('cursor'))).toEqual([null, 'more']);
    expect(rowFor(tree, 'Report 3').getAttribute('aria-posinset')).toBe('4');
  });

  it('offers to try again when a branch could not be loaded', async () => {
    let attempts = 0;
    const {user} = renderApp('/people?tab=org-chart', {
      routes: {
        'GET /api/v1/org-chart': () => page([ceo]),
        'GET /api/v1/org-chart/:id/reports': () =>
          ++attempts === 1 ? new Response('Bad gateway', {status: 502}) : page([vp, cto])
      }
    });
    const tree = await chart();
    focus(await within(tree).findByRole('row', {name: /^Zara Chief/}));
    await user.keyboard('{ArrowRight}');
    const failed = await within(tree).findByRole('row', {name: /couldn’t be loaded/});

    focus(failed);
    await user.keyboard('{Enter}');

    expect(await within(tree).findByRole('row', {name: /^Victor Vice/})).toBeDefined();
  });

  it('explains when the chart cannot be loaded at all, and tries again', async () => {
    let attempts = 0;
    const {user} = renderApp('/people?tab=org-chart', {
      routes: {
        'GET /api/v1/org-chart': () =>
          ++attempts === 1 ? new Response('Bad gateway', {status: 502}) : page([ceo])
      }
    });

    await user.click(await screen.findByRole('button', {name: 'Try again'}));

    expect(await within(await chart()).findByRole('row', {name: /^Zara Chief/})).toBeDefined();
    expect(
      screen.queryByRole('heading', {name: 'The org chart couldn’t be loaded'})
    ).toBeNull();
  });

  it('says so when nobody has a manager yet', async () => {
    renderApp('/people?tab=org-chart', {
      routes: {'GET /api/v1/org-chart': () => page([cto, loner])}
    });

    expect(await screen.findByRole('heading', {name: 'No reporting lines yet'})).toBeDefined();
  });

  it('switches between the chart and list layouts, keeping the same tree', async () => {
    const {user} = renderApp('/people?tab=org-chart', {routes: organisation()});
    const tree = await chart();
    focus(await within(tree).findByRole('row', {name: /^Zara Chief/}));
    await user.keyboard('{ArrowRight}');
    focus(await within(tree).findByRole('row', {name: /^Victor Vice/}));
    await user.keyboard('{ArrowRight}');
    await within(tree).findByRole('row', {name: /^Ivy Engineer/});
    // In the chart, Victor's open branch and Cleo sit side by side; in the list, Cleo is under it.
    const inChart = rowFor(tree, 'Cleo Tech').style;
    const chartPlace = [inChart.left, inChart.top];

    await user.click(screen.getByRole('radio', {name: 'List'}));

    const inList = rowFor(tree, 'Cleo Tech').style;
    expect([inList.left, inList.top]).not.toEqual(chartPlace);
    expect(rowFor(tree, 'Cleo Tech').style.left).toBe(rowFor(tree, 'Victor Vice').style.left);
    expect(rowNames(tree)).toHaveLength(6);
    expect(screen.getByRole('radio', {name: 'List'}).getAttribute('aria-checked')).toBe('true');
  });
});

describe('showing a person in the org chart', () => {
  const chainRoute = (people: OrgChartPerson[]) => ({
    'GET /api/v1/org-chart/:id/chain': () => json({people})
  });

  it('opens their chain and their own branch, and focuses their card', async () => {
    const {api} = renderApp(`/people?tab=org-chart&focus=${vp.id}`, {
      routes: {...organisation(), ...chainRoute([ceo, vp])}
    });
    const tree = await chart();

    const victor = await within(tree).findByRole('row', {name: /^Victor Vice/});
    expect(await within(tree).findByRole('row', {name: /^Ivy Engineer/})).toBeDefined();
    expect(victor.getAttribute('aria-expanded')).toBe('true');
    await waitFor(() => expect(document.activeElement).toBe(victor));
    expect(api.calls('GET /api/v1/org-chart/:id/chain')[0]?.params.id).toBe(vp.id);
  });

  it('shows where their chain starts even when the top has not listed them', async () => {
    const stray = chartPerson(30, 'Sam Stray', 1);
    const under = chartPerson(31, 'Una Under', 0);
    renderApp(`/people?tab=org-chart&focus=${under.id}`, {
      routes: {
        'GET /api/v1/org-chart': () => page([ceo], 'next'),
        'GET /api/v1/org-chart/:id/reports': () => page([under]),
        ...chainRoute([stray, under])
      }
    });
    const tree = await chart();

    const una = await within(tree).findByRole('row', {name: /^Una Under/});
    expect(una.getAttribute('aria-level')).toBe('2');
    expect(rowNames(tree).map(label => label.split(',')[0])).toEqual([
      'Zara Chief',
      'Sam Stray',
      'Una Under',
      'Show more people'
    ]);
  });

  it('says so when the person is not in the chart', async () => {
    renderApp(`/people?tab=org-chart&focus=${idOf(99)}`, {
      routes: {
        ...organisation(),
        'GET /api/v1/org-chart/:id/chain': () => problem(404, 'not_found')
      }
    });

    expect(
      await screen.findByRole('heading', {name: 'This person isn’t in the org chart'})
    ).toBeDefined();
    expect(await within(await chart()).findByRole('row', {name: /^Zara Chief/})).toBeDefined();
  });

  it('ignores a focus that is not an ID', async () => {
    const {router, api} = renderApp('/people?tab=org-chart&focus=nonsense', {
      routes: organisation()
    });
    await within(await chart()).findByRole('row', {name: /^Zara Chief/});

    expect(router.state.location.search).toEqual({tab: 'org-chart'});
    expect(api.calls('GET /api/v1/org-chart/:id/chain')).toHaveLength(0);
  });

  it('is offered on profiles, and opens the chart at the person', async () => {
    const {user, router} = renderApp(`/people/${member.id}`, {
      routes: {
        ...organisation(),
        'GET /api/v1/users/:id': () => json(profileOf(member, {manager: owner})),
        ...chainRoute([ceo, {...chartPerson(3, 'Theo Mensah'), id: member.id}])
      }
    });

    await user.click(await screen.findByRole('button', {name: 'Show in org chart'}));

    await waitFor(() =>
      expect(router.state.location.search).toEqual({tab: 'org-chart', focus: member.id})
    );
    expect(router.state.location.pathname).toBe('/people');
    expect(await chart()).toBeDefined();
  });
});
