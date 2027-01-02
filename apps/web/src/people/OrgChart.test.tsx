import type {OrgChartPage, OrgChartPerson} from '@beacon/core';
import {act, screen, waitFor, within} from '@testing-library/react';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {member, owner, profileOf, summaryOf} from '../test/fixtures';
import {json, type MockRoutes, problem} from '../test/mockApi';
import {renderApp} from '../test/renderApp';
import {setScreenWidth} from '../test/screenWidth';
import {ORG_CHART_PAGE_SIZE} from './orgChartApi';

function idOf(n: number): string {
  return `0190a5d2-0000-7000-8000-${String(n).padStart(12, '0')}`;
}

function chartPerson(n: number, displayName: string, reportCount = 0): OrgChartPerson {
  return {
    id: idOf(n),
    displayName,
    jobTitle: `Job ${n}`,
    department: 'Finance',
    photo: null,
    reportCount
  };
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

/** A layout length, as the chart writes it: layout units times S2's scale. */
function scaled(value: number): string {
  return `calc(${value}px * var(--s2-scale, 1))`;
}

interface Watching {
  callback: ResizeObserverCallback;
  targets: Set<Element>;
}

/**
 * Stands in for the browser's ResizeObserver, which jsdom lacks (the test setup's does nothing).
 * As a browser does, it reports each element soon after it's first watched; `resizeAll` reports
 * them all again. A row measures its minimum height, or what `heights` says for its key.
 */
function fakeResizeObservers() {
  const heights = new Map<string, number>();
  const observers = new Set<Watching>();
  const entryFor = (target: Element) => {
    const element = target as HTMLElement;
    const minimum = /calc\(([\d.]+)px/.exec(element.style.minHeight)?.[1];
    const blockSize = heights.get(element.dataset.key ?? '') ?? Number(minimum ?? 0);
    return {target, borderBoxSize: [{blockSize, inlineSize: 0}]} as unknown as ResizeObserverEntry;
  };
  const report = ({callback}: Watching, targets: Element[]) => {
    if (targets.length > 0) act(() => callback(targets.map(entryFor), {} as ResizeObserver));
  };
  vi.stubGlobal(
    'ResizeObserver',
    class {
      private readonly watching: Watching;
      constructor(callback: ResizeObserverCallback) {
        this.watching = {callback, targets: new Set()};
        observers.add(this.watching);
      }
      observe(target: Element) {
        this.watching.targets.add(target);
        setTimeout(() => {
          if (this.watching.targets.has(target)) report(this.watching, [target]);
        });
      }
      unobserve(target: Element) {
        this.watching.targets.delete(target);
      }
      disconnect() {
        this.watching.targets.clear();
        observers.delete(this.watching);
      }
    }
  );
  return {
    heights,
    resizeAll() {
      for (const watching of observers) report(watching, [...watching.targets]);
    }
  };
}

/** The rows the chart scrolls into view itself (it centres them), with where each was. */
function watchRevealScrolls() {
  const scrolls: {key: string | undefined; top: string}[] = [];
  vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (
    this: Element,
    options?: boolean | ScrollIntoViewOptions
  ) {
    if (typeof options !== 'object' || options.block !== 'center') return;
    const row = this as HTMLElement;
    scrolls.push({key: row.dataset.key, top: row.style.top});
  });
  return scrolls;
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
    await waitFor(() => expect(document.title).toBe('Org chart · People · Northwind'));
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
    expect(zara.getAttribute('aria-label')).toBe('Zara Chief, Job 1, Finance, 2 reports');
    expect(zara.getAttribute('aria-level')).toBe('1');
    expect(zara.getAttribute('aria-posinset')).toBe('1');
    expect(zara.getAttribute('aria-setsize')).toBe('2');
    expect(zara.getAttribute('aria-expanded')).toBe('false');
    expect(zara.getAttribute('data-href')).toBe(`/people/${ceo.id}`);
    expect(zara.textContent).toContain('2 reports');
    // The dot between job and department is for the eye only.
    expect(zara.textContent).toContain('Job 1 · Finance');
    const dot = within(zara).getByText('·');
    expect(dot.getAttribute('aria-hidden')).toBe('true');
    const lou = rowFor(tree, 'Lou Loner');
    expect(lou.getAttribute('aria-label')).toBe('Lou Loner, Job 6, Finance');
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
    const more = await within(tree).findByRole('row', {name: 'Show 2 more of 5'});
    // React Aria counts the tail row in the set size, so its label gives the level's real size.
    expect(more.getAttribute('aria-setsize')).toBe('4');

    focus(more);
    await user.keyboard('{Enter}');

    // Focus moves to the first person the page adds.
    const report3 = await within(tree).findByRole('row', {name: /^Report 3/});
    await waitFor(() => expect(document.activeElement).toBe(report3));
    expect(rowFor(tree, 'Report 4')).toBeDefined();
    expect(within(tree).queryByRole('row', {name: /^Show/})).toBeNull();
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

  it('says so when nobody has a manager, even with more at the top than a page holds', async () => {
    renderApp('/people?tab=org-chart', {
      routes: {'GET /api/v1/org-chart': () => page([cto, loner], 'next')}
    });

    expect(await screen.findByRole('heading', {name: 'No reporting lines yet'})).toBeDefined();
  });

  it('has no flat-organisation note when the top has a manager', async () => {
    renderApp('/people?tab=org-chart', {routes: organisation()});
    await within(await chart()).findByRole('row', {name: /^Zara Chief/});

    expect(screen.queryByRole('heading', {name: 'No reporting lines yet'})).toBeNull();
  });

  it('finds people by name as you type, never "Show more"', async () => {
    const reports = [0, 1, 2].map(index => chartPerson(10 + index, `Report ${index}`));
    const shira = chartPerson(7, 'Shira Solo');
    const {user} = renderApp('/people?tab=org-chart', {
      routes: {
        'GET /api/v1/org-chart': () => page([{...ceo, reportCount: 5}, shira]),
        'GET /api/v1/org-chart/:id/reports': () => page(reports, 'more')
      }
    });
    const tree = await chart();
    focus(await within(tree).findByRole('row', {name: /^Zara Chief/}));
    await user.keyboard('{ArrowRight}');
    await within(tree).findByRole('row', {name: 'Show 2 more of 5'});
    focus(rowFor(tree, 'Report 2'));

    await user.keyboard('sh');

    expect(document.activeElement).toBe(rowFor(tree, 'Shira Solo'));
  });

  it('stops loading open branches while a branch above them is closed', async () => {
    const {user, api, queryClient} = renderApp('/people?tab=org-chart', {routes: organisation()});
    const tree = await chart();
    focus(await within(tree).findByRole('row', {name: /^Zara Chief/}));
    await user.keyboard('{ArrowRight}');
    focus(await within(tree).findByRole('row', {name: /^Victor Vice/}));
    await user.keyboard('{ArrowRight}');
    await within(tree).findByRole('row', {name: /^Ivy Engineer/});
    focus(rowFor(tree, 'Zara Chief'));
    await user.keyboard('{ArrowLeft}');
    await waitFor(() => expect(within(tree).queryByRole('row', {name: /^Victor Vice/})).toBeNull());
    const reportsOf = (id: string) =>
      api.calls('GET /api/v1/org-chart/:id/reports').filter(call => call.params.id === id).length;
    const before = [reportsOf(ceo.id), reportsOf(vp.id)];

    await act(() => queryClient.invalidateQueries({queryKey: ['org-chart']}));

    // Victor's branch is still open, under Zara's closed one: neither loads again.
    expect([reportsOf(ceo.id), reportsOf(vp.id)]).toEqual(before);
    expect(api.calls('GET /api/v1/org-chart').length).toBeGreaterThan(1);
  });

  it('fits the list to a narrow screen, and grows cards to fit their text', async () => {
    setScreenWidth(320);
    const observers = fakeResizeObservers();
    // 320px less the page's margins is 288px: at the touch scale, 230 layout units.
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(230);
    renderApp('/people?tab=org-chart', {routes: organisation()});
    const tree = await chart();
    const zara = await within(tree).findByRole('row', {name: /^Zara Chief/});

    // The list is the default on a narrow screen; its cards narrow to the width less the padding.
    expect(screen.getByRole('radio', {name: 'List'}).getAttribute('aria-checked')).toBe('true');
    expect(zara.style.width).toBe(scaled(214));
    expect(zara.style.height).toBe('');
    expect(zara.style.minHeight).toBe(scaled(96));
    expect(rowFor(tree, 'Lou Loner').style.top).toBe(scaled(8 + 96 + 12));

    // Zara's name and job wrap, and her card grows: Lou moves down to make room.
    observers.heights.set(ceo.id, 150);
    observers.resizeAll();

    await waitFor(() =>
      expect(rowFor(tree, 'Lou Loner').style.top).toBe(scaled(8 + 150 + 12))
    );
  });

  it('leaves out the initials on narrow cards, not flip-flopping near the cut-off', async () => {
    setScreenWidth(320);
    const observers = fakeResizeObservers();
    // The chart area's width, for cards `width` wide (the list's padding is 8 on each side).
    const area = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get');
    const resizeFor = async (width: number) => {
      area.mockReturnValue(width + 16);
      observers.resizeAll();
      await waitFor(() => expect(rowFor(tree, 'Zara Chief').style.width).toBe(scaled(width)));
    };
    const hasInitials = () => rowFor(tree, 'Zara Chief').querySelector('[data-hue]') !== null;
    area.mockReturnValue(205 + 16);
    renderApp('/people?tab=org-chart', {routes: organisation()});
    const tree = await chart();
    await within(tree).findByRole('row', {name: /^Zara Chief/});
    expect(rowFor(tree, 'Zara Chief').style.width).toBe(scaled(205));
    expect(hasInitials()).toBe(true);

    await resizeFor(190);
    expect(hasInitials()).toBe(false);
    // The page loses its scrollbar, and the cards widen by as much: still without initials.
    await resizeFor(205);
    expect(hasInitials()).toBe(false);
    await resizeFor(230);
    expect(hasInitials()).toBe(true);
    await resizeFor(205);
    expect(hasInitials()).toBe(true);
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
  // The chart reveals the person once their row is measured, as a browser would measure it.
  let observers: ReturnType<typeof fakeResizeObservers>;
  beforeEach(() => {
    observers = fakeResizeObservers();
  });

  // Zara has 150 reports and Vera 150: the first page of each holds three people, and neither
  // Vera nor Yuri is among them.
  const zara = {...ceo, reportCount: 150};
  const vera = chartPerson(40, 'Vera Far', 150);
  const yuri = chartPerson(41, 'Yuri Target', 0);
  const yuriKey = `${zara.id}/${vera.id}/${yuri.id}`;
  const firstPage = (prefix: string, from: number) =>
    page(
      Array.from({length: 3}, (_, index) => chartPerson(from + index, `${prefix} ${index}`)),
      'more'
    );
  const farRoutes = (hold: Promise<void> = Promise.resolve()): MockRoutes => ({
    'GET /api/v1/org-chart': () => page([zara]),
    'GET /api/v1/org-chart/:id/reports': async ({params}) => {
      await hold;
      return params.id === zara.id ? firstPage('Report', 50) : firstPage('Team', 60);
    },
    ...chainRoute([zara, vera, yuri])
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
    expect(within(tree).getByRole('row', {name: 'Show more people, 2 shown'})).toBeDefined();
  });

  it('shows them however far down their managers\' levels they are', async () => {
    const {api} = renderApp(`/people?tab=org-chart&focus=${yuri.id}`, {routes: farRoutes()});
    const tree = await chart();

    const yuriRow = await within(tree).findByRole('row', {name: /^Yuri Target/});
    await waitFor(() => expect(document.activeElement).toBe(yuriRow));
    expect(yuriRow.getAttribute('aria-level')).toBe('3');
    expect(rowNames(tree).map(label => label.split(',')[0])).toEqual([
      'Zara Chief',
      'Report 0',
      'Report 1',
      'Report 2',
      'Vera Far',
      'Team 0',
      'Team 1',
      'Team 2',
      'Yuri Target',
      'Show 146 more of 150',
      'Show 146 more of 150'
    ]);
    expect(screen.queryByRole('heading', {name: /couldn’t be found/})).toBeNull();
    // Yuri has no reports, so nothing asks for them.
    const asked = api.calls('GET /api/v1/org-chart/:id/reports').map(call => call.params.id);
    expect(new Set(asked)).toEqual(new Set([zara.id, vera.id]));
  });

  it('scrolls to them once their levels have arrived, where those put them', async () => {
    const scrolls = watchRevealScrolls();
    let release = () => {};
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    renderApp(`/people?tab=org-chart&focus=${yuri.id}`, {routes: farRoutes(held)});
    const tree = await chart();
    // The chain shows Yuri at once, under Zara and Vera, while their levels are still loading.
    const early = await within(tree).findByRole('row', {name: /^Yuri Target/});
    const earlyTop = early.style.top;
    await act(() => new Promise(resolve => setTimeout(resolve, 100)));
    expect(scrolls).toEqual([]);
    expect(document.activeElement).not.toBe(early);

    release();

    // Three colleagues arrive above Yuri at each level; only then is he scrolled to, once.
    await within(tree).findByRole('row', {name: /^Team 2/});
    const yuriRow = rowFor(tree, 'Yuri Target');
    await waitFor(() => expect(document.activeElement).toBe(yuriRow));
    expect(yuriRow.style.top).not.toBe(earlyTop);
    expect(scrolls).toEqual([{key: yuriKey, top: yuriRow.style.top}]);
  });

  it('keeps them in view while the chart settles, until the reader takes over', async () => {
    const scrolls = watchRevealScrolls();
    const {user} = renderApp(`/people?tab=org-chart&focus=${vp.id}`, {
      routes: {...organisation(), ...chainRoute([ceo, vp])}
    });
    const tree = await chart();
    const victor = await within(tree).findByRole('row', {name: /^Victor Vice/});
    await waitFor(() => expect(scrolls).toHaveLength(1));

    // Zara's card grows (a font arrives, say) and pushes Victor down: the chart follows him.
    observers.heights.set(ceo.id, 150);
    observers.resizeAll();
    await waitFor(() => expect(scrolls).toHaveLength(2));
    expect(scrolls[1]).toEqual({key: `${ceo.id}/${vp.id}`, top: scaled(8 + 150 + 40)});
    expect(victor.style.top).toBe(scaled(8 + 150 + 40));

    // Once the reader presses a key, the scrolling is theirs.
    await user.keyboard('{Shift}');
    observers.heights.set(ceo.id, 200);
    observers.resizeAll();
    await waitFor(() => expect(victor.style.top).toBe(scaled(8 + 200 + 40)));
    await act(() => new Promise(resolve => setTimeout(resolve, 50)));
    expect(scrolls).toHaveLength(2);
  });

  it('says so when their levels have arrived without them', async () => {
    // The top says Zara has no reports, though the chain says Victor reports to her.
    renderApp(`/people?tab=org-chart&focus=${vp.id}`, {
      routes: {
        'GET /api/v1/org-chart': () => page([{...ceo, reportCount: 0}]),
        'GET /api/v1/org-chart/:id/reports': () => page([vp]),
        ...chainRoute([ceo, vp])
      }
    });

    expect(
      await screen.findByRole('heading', {name: 'This person couldn’t be found in the chart'})
    ).toBeDefined();
    expect(within(await chart()).queryByRole('row', {name: /^Victor Vice/})).toBeNull();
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
