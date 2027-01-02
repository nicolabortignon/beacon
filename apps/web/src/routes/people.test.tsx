import type {UserSummary} from '@beacon/core';
import {act, screen, waitFor, within} from '@testing-library/react';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {lastAnnouncement} from '../test/announcements';
import {admin, colleagues, member, owner, profileOf, summaryOf} from '../test/fixtures';
import {
  directoryFacets,
  json,
  type MockRequest,
  type MockRoutes,
  personPhoto,
  withPhoto
} from '../test/mockApi';
import {renderApp} from '../test/renderApp';
import {setScreenWidth} from '../test/screenWidth';

function page(items: UserSummary[], nextCursor: string | null = null) {
  return json({items, nextCursor});
}

function renderPeople(path: string, routes: MockRoutes) {
  return renderApp(path, {routes});
}

/** Gives anything that would start loading on its own the time to do so. */
const settle = () => new Promise(resolve => setTimeout(resolve, 20));

/** The directory a page at a time: 25 people, 25 more, then the last 5. */
function threePages({url}: {url: URL}) {
  const cursor = url.searchParams.get('cursor');
  if (cursor === 'page-2') return page(colleagues(25, 125), 'page-3');
  if (cursor === 'page-3') return page(colleagues(5, 150));
  return page(colleagues(25, 100), 'page-2');
}

/**
 * Records IntersectionObservers so a test can report everything they watch as scrolled into view,
 * as if the reader had scrolled to the end of the page.
 */
function watchScrolling() {
  const observers = new Set<{callback: IntersectionObserverCallback; targets: Set<Element>}>();
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      callback: IntersectionObserverCallback;
      targets = new Set<Element>();
      constructor(callback: IntersectionObserverCallback) {
        this.callback = callback;
        observers.add(this);
      }
      observe(target: Element) {
        this.targets.add(target);
      }
      unobserve(target: Element) {
        this.targets.delete(target);
      }
      disconnect() {
        observers.delete(this);
      }
      takeRecords() {
        return [];
      }
    }
  );
  return {
    scrollToEnd() {
      for (const observer of [...observers]) {
        const entries = [...observer.targets].map(
          target => ({isIntersecting: true, target}) as unknown as IntersectionObserverEntry
        );
        if (entries.length > 0) observer.callback(entries, observer as never);
      }
    }
  };
}

const directory = () => screen.findByRole('grid', {name: 'People'});

describe('people directory', () => {
  // Phones and tablets held upright: the directory is a list. From 1024px it's cards (below).
  beforeEach(() => {
    setScreenWidth(390);
  });

  it('lists people with their job and department, each linking to their profile', async () => {
    const {api} = renderPeople('/people', {
      'GET /api/v1/users': () => page([summaryOf(owner), summaryOf(member)])
    });

    const grid = await directory();
    const maya = await within(grid).findByRole('row', {name: /Maya Lindqvist/});
    expect(maya.textContent).toContain('Chief Operating Officer · Operations');
    expect(maya.getAttribute('data-href')).toBe(`/people/${owner.id}`);
    expect(within(grid).getByRole('row', {name: /Theo Mensah/})).toBeDefined();
    // 24 at a time: whole rows of two, three or four cards on wider screens.
    expect(api.calls('GET /api/v1/users')[0]?.url.search).toBe('?limit=24');
    await waitFor(() => expect(document.title).toBe('People · Northwind'));
  });

  it("shows each person's photo, or their initials, beside their name, as cards do", async () => {
    renderPeople('/people', {
      'GET /api/v1/users': () => page([withPhoto(summaryOf(owner)), summaryOf(member)])
    });

    const grid = await directory();
    const maya = await within(grid).findByRole('row', {name: /Maya Lindqvist/});
    // Named by their name and role alone: the face is decorative.
    const theo = within(grid).getByRole('row', {
      name: 'Theo Mensah Software Engineer · Engineering'
    });
    // The list's thumbnail, not the profile's large photo.
    expect(maya.querySelector('img')?.getAttribute('src')).toBe(personPhoto().thumb);
    expect(maya.querySelector('img')?.getAttribute('alt')).toBe('');
    // Without a photo, their initials in their colour.
    expect(theo.querySelector('[data-hue]')?.textContent).toBe('TM');
    expect(theo.querySelector('[data-hue]')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('opens a profile from the directory', async () => {
    const {user, router} = renderPeople('/people', {
      'GET /api/v1/users': () => page([summaryOf(member)]),
      'GET /api/v1/users/:id': () => json(profileOf(member, {manager: owner}))
    });

    await user.click(await within(await directory()).findByText('Theo Mensah'));

    expect(await screen.findByRole('heading', {level: 1, name: 'Theo Mensah'})).toBeDefined();
    expect(router.state.location.pathname).toBe(`/people/${member.id}`);
  });

  it('shows the next page when asked, after the people already shown', async () => {
    const {user, api} = renderPeople('/people', {
      'GET /api/v1/users': ({url}) =>
        url.searchParams.get('cursor') === 'page-2'
          ? page(colleagues(5, 125))
          : page(colleagues(25, 100), 'page-2')
    });
    const grid = await directory();
    await within(grid).findByRole('row', {name: /Colleague 100/});

    await user.click(screen.getByRole('button', {name: 'Show more people'}));

    expect(await within(grid).findByRole('row', {name: /Colleague 129/})).toBeDefined();
    expect(within(grid).getAllByRole('row').map(row => row.getAttribute('data-key'))).toEqual(
      [...colleagues(25, 100), ...colleagues(5, 125)].map(person => person.id)
    );
    const requests = api.calls('GET /api/v1/users');
    expect(requests).toHaveLength(2);
    expect(requests[1]?.url.searchParams.get('cursor')).toBe('page-2');
  });

  it('moves focus to the first person that each page adds', async () => {
    const {user} = renderPeople('/people', {'GET /api/v1/users': threePages});
    const grid = await directory();
    await within(grid).findByRole('row', {name: /Colleague 124/});

    await user.click(screen.getByRole('button', {name: 'Show more people'}));
    const second = await within(grid).findByRole('row', {name: /Colleague 125/});
    await waitFor(() => expect(document.activeElement).toBe(second));

    // The last page takes the button with it; focus still goes to the first person it adds.
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', {name: 'Show more people'}));
    await user.keyboard('{Enter}');
    const third = await within(grid).findByRole('row', {name: /Colleague 150/});
    await waitFor(() => expect(document.activeElement).toBe(third));
    expect(screen.queryByRole('button', {name: 'Show more people'})).toBeNull();
  });

  it('shows more of a search’s results, still searched', async () => {
    const {user, api} = renderPeople('/people?q=finance', {'GET /api/v1/users': threePages});
    const grid = await screen.findByRole('grid', {name: 'People matching “finance”'});
    await within(grid).findByRole('row', {name: /Colleague 124/});

    await user.click(screen.getByRole('button', {name: 'Show more people'}));

    expect(await within(grid).findByRole('row', {name: /Colleague 149/})).toBeDefined();
    const next = api.calls('GET /api/v1/users')[1]?.url.searchParams;
    expect(next?.get('q')).toBe('finance');
    expect(next?.get('cursor')).toBe('page-2');
  });

  it('offers no more once the last page has arrived', async () => {
    const scrolling = watchScrolling();
    const {api} = renderPeople('/people', {'GET /api/v1/users': () => page(colleagues(3))});
    await within(await directory()).findByRole('row', {name: /Colleague 102/});

    act(() => scrolling.scrollToEnd());
    await settle();

    expect(screen.queryByRole('button', {name: 'Show more people'})).toBeNull();
    expect(api.calls('GET /api/v1/users')).toHaveLength(1);
  });

  it('never loads more on its own; more come from a button under the list', async () => {
    const scrolling = watchScrolling();
    const {api} = renderPeople('/people', {'GET /api/v1/users': threePages});
    const grid = await directory();
    await within(grid).findByRole('row', {name: /Colleague 124/});

    act(() => scrolling.scrollToEnd());
    await settle();
    act(() => scrolling.scrollToEnd());
    await settle();

    // Nothing in the list watches for its end: now that the list is as tall as its rows, the end
    // would always count as in view, and every page would load, one after another.
    expect(grid.querySelector('[data-testid="loadMoreSentinel"]')).toBeNull();
    expect(api.calls('GET /api/v1/users')).toHaveLength(1);
    // The button comes after the list, and the version at the bottom of the page after both.
    const more = screen.getByRole('button', {name: 'Show more people'});
    expect(grid.compareDocumentPosition(more) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const footer = await screen.findByRole('contentinfo');
    expect(more.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('offers to try again when more people cannot be loaded, keeping focus on hand', async () => {
    let attempts = 0;
    const {user} = renderPeople('/people', {
      'GET /api/v1/users': ({url}) => {
        if (url.searchParams.get('cursor') !== 'page-2') return page(colleagues(25, 100), 'page-2');
        return ++attempts === 1
          ? new Response('Bad gateway', {status: 502})
          : page(colleagues(5, 125));
      }
    });
    const grid = await directory();
    await within(grid).findByRole('row', {name: /Colleague 124/});

    await user.click(screen.getByRole('button', {name: 'Show more people'}));

    const alert = await screen.findByRole('alert');
    expect(
      within(alert).getByRole('heading', {name: 'More people couldn’t be loaded'})
    ).toBeDefined();
    const tryAgain = within(alert).getByRole('button', {name: 'Try again'});
    await waitFor(() => expect(document.activeElement).toBe(tryAgain));
    expect(screen.queryByRole('button', {name: 'Show more people'})).toBeNull();

    await user.click(tryAgain);

    const first = await within(grid).findByRole('row', {name: /Colleague 125/});
    await waitFor(() => expect(document.activeElement).toBe(first));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('searches as you type, and keeps the search in the address', async () => {
    const {user, api, router} = renderPeople('/people', {
      'GET /api/v1/users': ({url}) =>
        page(url.searchParams.get('q') === 'maya' ? [summaryOf(owner)] : colleagues(3))
    });
    const grid = await directory();
    await within(grid).findByRole('row', {name: /Colleague 100/});

    await user.type(screen.getByRole('searchbox', {name: 'Search people'}), 'maya');

    expect(
      await screen.findByRole('grid', {name: 'People matching “maya”'}, {timeout: 2000})
    ).toBeDefined();
    expect(await screen.findByRole('row', {name: /Maya Lindqvist/})).toBeDefined();
    expect(router.state.location.search).toEqual({q: 'maya'});
    expect(api.calls('GET /api/v1/users').at(-1)?.url.searchParams.get('q')).toBe('maya');
  });

  it('searches straight away for a search in the address', async () => {
    const {api} = renderPeople('/people?q=engineering', {
      'GET /api/v1/users': () => page([summaryOf(member)])
    });

    expect(await screen.findByRole('row', {name: /Theo Mensah/})).toBeDefined();
    expect(screen.getByRole<HTMLInputElement>('searchbox', {name: 'Search people'}).value).toBe(
      'engineering'
    );
    expect(api.calls('GET /api/v1/users')).toHaveLength(1);
    expect(api.calls('GET /api/v1/users')[0]?.url.searchParams.get('q')).toBe('engineering');
  });

  it('says when nobody matches the search', async () => {
    renderPeople('/people?q=zebra', {'GET /api/v1/users': () => page([])});

    expect(await screen.findByRole('heading', {name: 'No one matches “zebra”'})).toBeDefined();
    expect(screen.getByText(/Check the spelling/)).toBeDefined();
  });

  it('explains an empty directory, pointing admins to invites', async () => {
    renderPeople('/people', {'GET /api/v1/users': () => page([])});

    expect(await screen.findByRole('heading', {name: 'No one’s here yet'})).toBeDefined();
    expect(screen.getByText(/Invite your colleagues from Admin/)).toBeDefined();
  });

  it('offers to try again when the directory cannot be loaded', async () => {
    let attempts = 0;
    const {user} = renderPeople('/people', {
      'GET /api/v1/users': () =>
        ++attempts === 1 ? new Response('Bad gateway', {status: 502}) : page([summaryOf(owner)])
    });

    expect(
      await screen.findByRole('heading', {name: 'The directory couldn’t be loaded'})
    ).toBeDefined();
    await user.click(screen.getByRole('button', {name: 'Try again'}));

    expect(await screen.findByRole('row', {name: /Maya Lindqvist/})).toBeDefined();
  });
});

describe('people directory on wide screens', () => {
  beforeEach(() => {
    setScreenWidth(1024);
  });

  /** The directory's cards, a list named `name` of links, once `first` is among them. */
  async function cards(name: string, first: RegExp) {
    const list = await screen.findByRole('list', {name});
    await within(list).findByRole('link', {name: first});
    return {list, cards: within(list).getAllByRole('link')};
  }

  it('shows people as cards, each a link with their face, name and role', async () => {
    renderPeople('/people', {
      'GET /api/v1/users': () => page([withPhoto(summaryOf(owner)), summaryOf(member)])
    });

    const {list, cards: links} = await cards('People', /Theo Mensah/);
    // Named by the name and role, which browsers set apart (jsdom has no CSS to): the face is
    // decorative.
    expect(links).toEqual([
      within(list).getByRole('link', {
        name: /^Maya Lindqvist\s?Chief Operating Officer · Operations$/
      }),
      within(list).getByRole('link', {name: /^Theo Mensah\s?Software Engineer · Engineering$/})
    ]);
    expect(links.map(card => card.getAttribute('href'))).toEqual([
      `/people/${owner.id}`,
      `/people/${member.id}`
    ]);
    // Their photo, or their initials in their colour.
    expect(links[0]!.querySelector('img')?.getAttribute('src')).toBe(personPhoto().thumb);
    expect(links[1]!.querySelector('[data-hue]')?.textContent).toBe('TM');
    expect(links[1]!.querySelector('[data-hue]')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('lays a page of cards out as tall as they are from the start, not from a guess', async () => {
    renderPeople('/people', {'GET /api/v1/users': () => page(colleagues(24, 100), 'page-2')});

    const {list, cards: links} = await cards('People', /Colleague 100/);
    // Every card on the page is drawn at once, in the page's flow, whatever the window's height.
    expect(links).toHaveLength(24);
    // Nothing sizes or places them from an estimate. S2's CardView drew only the cards within a
    // window's height and guessed the rest at its card size's square (332px at 1024, against about
    // 190 drawn), so the page was 1,022px too tall, and "Show more people" and the footer moved
    // up as the window scrolled.
    expect(list.querySelector('[style*="height"]')).toBeNull();
    expect(list.getAttribute('style')).toBeNull();
  });

  it('moves from card to card with Tab, and opens one with Enter', async () => {
    const {user, router} = renderPeople('/people', {
      'GET /api/v1/users': () => page([summaryOf(owner), summaryOf(member)]),
      'GET /api/v1/users/:id': () => json(profileOf(member, {manager: owner}))
    });
    const {cards: links} = await cards('People', /Theo Mensah/);
    screen.getByRole('searchbox', {name: 'Search people'}).focus();

    // From the search field past the two filters, then each card in turn: links, in reading order.
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', {name: /Department$/}));
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', {name: /Location$/}));
    await user.tab();
    expect(document.activeElement).toBe(links[0]);
    await user.tab();
    expect(document.activeElement).toBe(links[1]);
    await user.keyboard('{Enter}');

    expect(await screen.findByRole('heading', {level: 1, name: 'Theo Mensah'})).toBeDefined();
    expect(router.state.location.pathname).toBe(`/people/${member.id}`);
  });

  it('shows more people under the cards, with focus on the first new one', async () => {
    const {user, api} = renderPeople('/people', {'GET /api/v1/users': threePages});
    const {list} = await cards('People', /Colleague 124/);

    await user.click(screen.getByRole('button', {name: 'Show more people'}));

    const first = await within(list).findByRole('link', {name: /Colleague 125/});
    expect(
      within(list)
        .getAllByRole('link')
        .map(card => card.getAttribute('href'))
    ).toEqual(colleagues(50, 100).map(person => `/people/${person.id}`));
    expect(api.calls('GET /api/v1/users')[1]?.url.searchParams.get('cursor')).toBe('page-2');
    await waitFor(() => expect(document.activeElement).toBe(first));
    const more = screen.getByRole('button', {name: 'Show more people'});
    expect(list.compareDocumentPosition(more) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('says so when nobody is in the directory, not while it loads', async () => {
    let answer = () => {};
    const answered = new Promise<void>(resolve => (answer = resolve));
    renderPeople('/people', {
      'GET /api/v1/users': async () => {
        await answered;
        return page([]);
      }
    });

    // Placeholder cards while it loads, which screen readers skip.
    const list = await screen.findByRole('list', {name: 'People'});
    expect(list.getAttribute('aria-busy')).toBe('true');
    expect(within(list).queryAllByRole('listitem')).toHaveLength(0);
    await settle();
    expect(screen.queryByRole('heading', {name: 'No one’s here yet'})).toBeNull();

    answer();

    expect(await screen.findByRole('heading', {name: 'No one’s here yet'})).toBeDefined();
    expect(screen.queryByRole('list', {name: 'People'})).toBeNull();
  });

  it('says when nobody matches the search', async () => {
    renderPeople('/people?q=zebra', {'GET /api/v1/users': () => page([])});

    expect(await screen.findByRole('heading', {name: 'No one matches “zebra”'})).toBeDefined();
  });

  it('turns the cards into a list below 1024px, and back', async () => {
    const display = setScreenWidth(1024);
    renderPeople('/people', {'GET /api/v1/users': () => page([summaryOf(member)])});
    await cards('People', /Theo Mensah/);

    display.resize(390);

    // S2's ListView: a grid of rows, one column.
    const list = await screen.findByRole('grid', {name: 'People'});
    expect(list.dataset.layout).not.toBe('grid');
    expect(screen.queryByRole('list', {name: 'People'})).toBeNull();
    // Their initials (decorative, so not read out), name and role.
    const theo = within(list).getByRole('row', {
      name: 'Theo Mensah Software Engineer · Engineering'
    });
    expect(theo.textContent).toBe('TMTheo MensahSoftware Engineer · Engineering');

    display.resize(1024);

    await cards('People', /Theo Mensah/);
    expect(screen.queryByRole('grid', {name: 'People'})).toBeNull();
  });

  it('spans the page, with one heading, on both tabs', async () => {
    const {user} = renderPeople('/people', {
      'GET /api/v1/users': () => page([summaryOf(member)]),
      'GET /api/v1/org-chart': () => page([])
    });
    await cards('People', /Theo Mensah/);

    const pageWidth = () =>
      document.querySelector<HTMLElement>('[data-page-width]')?.dataset.pageWidth;
    expect(pageWidth()).toBe('full');
    expect(screen.getAllByRole('heading', {level: 1}).map(heading => heading.textContent)).toEqual(
      ['People']
    );

    await user.click(screen.getByRole('tab', {name: 'Org chart'}));

    await waitFor(() => expect(document.title).toBe('Org chart · People · Northwind'));
    expect(pageWidth()).toBe('full');
    expect(screen.getAllByRole('heading', {level: 1}).map(heading => heading.textContent)).toEqual(
      ['People']
    );
  });
});

describe('directory filters', () => {
  beforeEach(() => {
    setScreenWidth(390);
  });

  const FACETS = directoryFacets(
    [
      ['Engines', 42],
      ['Finance', 1]
    ],
    [
      ['Leeds', 3],
      ['London', 12]
    ]
  );

  /** The directory as the server filters it: everyone, two in Engines, one of them in London. */
  function filtered({url}: MockRequest) {
    const department = url.searchParams.get('department');
    const location = url.searchParams.get('location');
    if (department === 'Engines' && location === 'London') return page([summaryOf(member)]);
    if (department === 'Engines') return page([summaryOf(admin), summaryOf(member)]);
    return page([summaryOf(owner), summaryOf(admin), summaryOf(member)]);
  }

  function renderFiltered(path: string, routes: MockRoutes = {}) {
    return renderPeople(path, {
      'GET /api/v1/users': filtered,
      'GET /api/v1/users/facets': () => json(FACETS),
      ...routes
    });
  }

  /** A filter picker's button, read with its label and the value chosen. */
  const picker = (label: string) => screen.getByRole('button', {name: new RegExp(`${label}$`)});
  const filtersInUse = () => screen.queryByRole('grid', {name: 'Filters in use'});
  const tags = () =>
    within(filtersInUse()!)
      .getAllByRole('row')
      .map(row => row.getAttribute('aria-label') ?? row.textContent);
  const searchField = () => screen.getByRole('searchbox', {name: 'Search people'});

  async function choose(
    user: ReturnType<typeof renderPeople>['user'],
    label: string,
    value: string
  ) {
    await user.click(picker(label));
    await user.click(await screen.findByRole('option', {name: value}));
  }

  it('offers each department and location, with how many people have it', async () => {
    const {user} = renderFiltered('/people');
    await screen.findByRole('row', {name: /Maya Lindqvist/});

    await user.click(picker('Department'));
    const options = await screen.findAllByRole('option');
    expect(options.map(option => option.textContent)).toEqual([
      'All departments',
      'Engines42 people',
      'Finance1 person'
    ]);
    const all = screen.getByRole('option', {name: 'All departments'});
    expect(all.getAttribute('aria-selected')).toBe('true');
    await user.keyboard('{Escape}');

    await user.click(picker('Location'));
    expect((await screen.findAllByRole('option')).map(option => option.textContent)).toEqual([
      'All locations',
      'Leeds3 people',
      'London12 people'
    ]);
    // Nothing chosen, so nothing to clear.
    expect(filtersInUse()).toBeNull();
  });

  it('filters by what’s chosen, in the address, without adding to the history', async () => {
    const {user, api, router} = renderFiltered('/people');
    await screen.findByRole('row', {name: /Maya Lindqvist/});
    const entries = router.history.length;

    await choose(user, 'Department', 'Engines');

    const engines = await screen.findByRole('grid', {name: 'People in Engines'});
    await within(engines).findByRole('row', {name: /Priya Raman/});
    expect(within(engines).queryByRole('row', {name: /Maya Lindqvist/})).toBeNull();
    expect(router.state.location.search).toEqual({department: 'Engines'});
    expect(picker('Department').textContent).toContain('Engines');
    expect(api.calls('GET /api/v1/users').at(-1)?.url.searchParams.get('department')).toBe(
      'Engines'
    );
    // The locations of people in Engines.
    expect(api.calls('GET /api/v1/users/facets').at(-1)?.url.searchParams.get('department')).toBe(
      'Engines'
    );

    await choose(user, 'Location', 'London');

    const both = await screen.findByRole('grid', {name: 'People in Engines, London'});
    expect(within(both).getAllByRole('row').map(row => row.getAttribute('data-key'))).toEqual([
      member.id
    ]);
    expect(router.state.location.search).toEqual({department: 'Engines', location: 'London'});
    expect(router.history.length).toBe(entries);
    expect(tags()).toEqual(['Department: Engines', 'Location: London']);

    await choose(user, 'Department', 'All departments');

    expect(await screen.findByRole('grid', {name: 'People in London'})).toBeDefined();
    expect(router.state.location.search).toEqual({location: 'London'});
  });

  it('filters straight away by the address, with its search', async () => {
    const {api} = renderFiltered('/people?q=theo&department=Engines&location=London');

    const grid = await screen.findByRole('grid', {
      name: 'People in Engines, London, matching “theo”'
    });
    await within(grid).findByRole('row', {name: /Theo Mensah/});
    const requests = api.calls('GET /api/v1/users');
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url.searchParams.get('q')).toBe('theo');
    expect(requests[0]?.url.searchParams.get('department')).toBe('Engines');
    expect(requests[0]?.url.searchParams.get('location')).toBe('London');
    expect(tags()).toEqual(['Department: Engines', 'Location: London']);
    await waitFor(() => expect(picker('Department').textContent).toContain('Engines'));
    expect(picker('Location').textContent).toContain('London');
  });

  it('shows a filter in use even when its spelling differs, or nobody has it', async () => {
    renderFiltered('/people?department=engines&location=Atlantis', {
      'GET /api/v1/users': () => page([])
    });

    expect(
      await screen.findByRole('heading', {name: 'No one matches these filters'})
    ).toBeDefined();
    await waitFor(() => expect(picker('Department').textContent).toContain('Engines'));
    expect(picker('Location').textContent).toContain('Atlantis');
    // The tags and the list's name spell it as the pickers do, once the choices list it.
    expect(tags()).toEqual(['Department: Engines', 'Location: Atlantis']);
    expect(screen.getByRole('grid', {name: 'People in Engines, Atlantis'})).toBeDefined();
  });

  it('leaves out filters the server would refuse, rather than failing', async () => {
    const {api, router} = renderFiltered(`/people?department=${'x'.repeat(101)}&location=%20`);

    await screen.findByRole('row', {name: /Maya Lindqvist/});
    const [request] = api.calls('GET /api/v1/users');
    expect(request?.url.searchParams.has('department')).toBe(false);
    expect(request?.url.searchParams.has('location')).toBe(false);
    expect(router.state.location.search).toEqual({});
    expect(filtersInUse()).toBeNull();
  });

  it('keeps the filters while searching, and the search while filtering', async () => {
    const {user, router, api} = renderFiltered('/people?department=Engines');
    await screen.findByRole('grid', {name: 'People in Engines'});

    await user.type(searchField(), 'theo');

    expect(
      await screen.findByRole(
        'grid',
        {name: 'People in Engines, matching “theo”'},
        {timeout: 2000}
      )
    ).toBeDefined();
    expect(router.state.location.search).toEqual({department: 'Engines', q: 'theo'});
    expect(api.calls('GET /api/v1/users').at(-1)?.url.searchParams.get('department')).toBe(
      'Engines'
    );

    await choose(user, 'Location', 'London');

    expect(
      await screen.findByRole('grid', {name: 'People in Engines, London, matching “theo”'})
    ).toBeDefined();
    expect(router.state.location.search).toEqual({
      department: 'Engines',
      location: 'London',
      q: 'theo'
    });
  });

  it('asks for the choices once per filter, not again as the search changes', async () => {
    const {user, api} = renderFiltered('/people?department=Engines');
    await screen.findByRole('grid', {name: 'People in Engines'});
    await waitFor(() =>
      expect(within(picker('Department')).queryByRole('progressbar')).toBeNull()
    );
    expect(api.calls('GET /api/v1/users/facets')).toHaveLength(1);

    await user.type(searchField(), 'theo');

    expect(
      await screen.findByRole(
        'grid',
        {name: 'People in Engines, matching “theo”'},
        {timeout: 2000}
      )
    ).toBeDefined();
    await settle();
    const facets = api.calls('GET /api/v1/users/facets');
    expect(facets).toHaveLength(1);
    expect(facets[0]?.url.searchParams.has('q')).toBe(false);
  });

  it('brings the filters and their list back with Back and Forward', async () => {
    const {user, router} = renderFiltered('/people', {
      'GET /api/v1/users/:id': () => json(profileOf(member, {manager: owner}))
    });
    await screen.findByRole('row', {name: /Maya Lindqvist/});

    // A link to a filtered directory (a profile's department) adds to the history; choosing
    // another filter replaces that entry; opening a person adds one.
    await act(() => router.navigate({to: '/people', search: {department: 'Engines'}}));
    await screen.findByRole('grid', {name: 'People in Engines'});
    await choose(user, 'Location', 'London');
    const both = await screen.findByRole('grid', {name: 'People in Engines, London'});
    await user.click(await within(both).findByText('Theo Mensah'));
    await screen.findByRole('heading', {level: 1, name: 'Theo Mensah'});

    act(() => router.history.back());

    const restored = await screen.findByRole('grid', {name: 'People in Engines, London'});
    await waitFor(() =>
      expect(within(restored).getAllByRole('row').map(row => row.getAttribute('data-key'))).toEqual(
        [member.id]
      )
    );
    expect(tags()).toEqual(['Department: Engines', 'Location: London']);
    expect(picker('Department').textContent).toContain('Engines');
    expect(picker('Location').textContent).toContain('London');

    act(() => router.history.back());

    const everyone = await screen.findByRole('grid', {name: 'People'});
    expect(await within(everyone).findByRole('row', {name: /Maya Lindqvist/})).toBeDefined();
    expect(router.state.location.search).toEqual({});
    expect(filtersInUse()).toBeNull();
    expect(picker('Department').textContent).toContain('All departments');
    expect(picker('Location').textContent).toContain('All locations');

    act(() => router.history.forward());

    const again = await screen.findByRole('grid', {name: 'People in Engines, London'});
    expect(await within(again).findByRole('row', {name: /Theo Mensah/})).toBeDefined();
    expect(within(again).queryByRole('row', {name: /Maya Lindqvist/})).toBeNull();
    expect(router.state.location.search).toEqual({department: 'Engines', location: 'London'});
    expect(tags()).toEqual(['Department: Engines', 'Location: London']);
  });

  it('removes a filter from its tag, and moves focus to the search with the last', async () => {
    const {user, router} = renderFiltered('/people?department=Engines&location=London');
    await screen.findByRole('grid', {name: 'People in Engines, London'});

    const department = within(filtersInUse()!).getByRole('row', {name: 'Department: Engines'});
    act(() => department.focus());
    await user.keyboard('{Delete}');

    expect(await screen.findByRole('grid', {name: 'People in London'})).toBeDefined();
    expect(router.state.location.search).toEqual({location: 'London'});
    expect(tags()).toEqual(['Location: London']);

    const location = within(filtersInUse()!).getByRole('row', {name: 'Location: London'});
    await user.click(within(location).getByRole('button'));

    expect(await screen.findByRole('grid', {name: 'People'})).toBeDefined();
    expect(router.state.location.search).toEqual({});
    expect(filtersInUse()).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(searchField()));
  });

  it('clears the filters, keeping the search, and moves focus to the search field', async () => {
    const {user, router, api} = renderFiltered('/people?q=a&department=Engines&location=London');
    await screen.findByRole('grid', {name: 'People in Engines, London, matching “a”'});

    await user.click(screen.getByRole('button', {name: 'Clear filters'}));

    expect(await screen.findByRole('grid', {name: 'People matching “a”'})).toBeDefined();
    expect(router.state.location.search).toEqual({q: 'a'});
    expect(filtersInUse()).toBeNull();
    expect(document.activeElement).toBe(searchField());
    const last = api.calls('GET /api/v1/users').at(-1)?.url.searchParams;
    expect(last?.has('department')).toBe(false);
    expect(last?.get('q')).toBe('a');
  });

  it('says when nobody matches the filters, and clears them from there', async () => {
    const {user, router} = renderFiltered('/people?department=Finance&location=London', {
      'GET /api/v1/users': ({url}) =>
        url.searchParams.has('department') ? page([]) : page([summaryOf(owner)])
    });

    const heading = await screen.findByRole('heading', {name: 'No one matches these filters'});
    const message = heading.parentElement as HTMLElement;
    await user.click(within(message).getByRole('button', {name: 'Clear filters'}));

    expect(await screen.findByRole('row', {name: /Maya Lindqvist/})).toBeDefined();
    expect(router.state.location.search).toEqual({});
    expect(document.activeElement).toBe(searchField());
  });

  it('says when the search, within the filters, finds nobody', async () => {
    const {user} = renderFiltered('/people?department=Engines', {
      'GET /api/v1/users': request =>
        request.url.searchParams.has('q') ? page([]) : filtered(request)
    });
    await screen.findByRole('grid', {name: 'People in Engines'});

    await user.type(searchField(), 'zzz');

    expect(
      await screen.findByRole(
        'heading',
        {name: 'No one in Engines matches “zzz”'},
        {timeout: 2000}
      )
    ).toBeDefined();
    await waitFor(() => expect(lastAnnouncement()).toBe('No one in Engines matches “zzz”.'));
  });

  it('says how many people a new filter finds', async () => {
    const {user} = renderFiltered('/people');
    await screen.findByRole('row', {name: /Maya Lindqvist/});

    await choose(user, 'Department', 'Engines');

    await waitFor(() => expect(lastAnnouncement()).toBe('2 people in Engines.'));

    await choose(user, 'Location', 'London');

    await waitFor(() => expect(lastAnnouncement()).toBe('1 person in Engines, London.'));
  });

  it('shows more of a filtered list, still filtered', async () => {
    const {user, api} = renderFiltered('/people?department=Finance', {
      'GET /api/v1/users': threePages
    });
    const grid = await screen.findByRole('grid', {name: 'People in Finance'});
    await within(grid).findByRole('row', {name: /Colleague 124/});

    await user.click(screen.getByRole('button', {name: 'Show more people'}));

    expect(await within(grid).findByRole('row', {name: /Colleague 149/})).toBeDefined();
    const next = api.calls('GET /api/v1/users')[1]?.url.searchParams;
    expect(next?.get('department')).toBe('Finance');
    expect(next?.get('cursor')).toBe('page-2');
  });

  it('keeps the list while the choices load, and when they can’t be loaded', async () => {
    let answer = () => {};
    const answered = new Promise<void>(resolve => (answer = resolve));
    let answerAgain = () => {};
    const answeredAgain = new Promise<void>(resolve => (answerAgain = resolve));
    let attempts = 0;
    const {user} = renderFiltered('/people?department=Engines', {
      'GET /api/v1/users/facets': async () => {
        if (++attempts === 1) {
          await answered;
          return new Response('Bad gateway', {status: 502});
        }
        await answeredAgain;
        return json(FACETS);
      }
    });

    // While loading: the people, and the pickers saying they're loading, the filter in use shown.
    const grid = await screen.findByRole('grid', {name: 'People in Engines'});
    await within(grid).findByRole('row', {name: /Theo Mensah/});
    expect(within(picker('Department')).getByRole('progressbar')).toBeDefined();
    expect(picker('Department').textContent).toContain('Engines');

    answer();

    const alert = await screen.findByRole('alert');
    expect(
      within(alert).getByRole('heading', {name: 'Filters couldn’t be loaded'})
    ).toBeDefined();
    // The pickers still work, offering everyone and the filter in use.
    expect((picker('Department') as HTMLButtonElement).disabled).toBe(false);
    expect((picker('Location') as HTMLButtonElement).disabled).toBe(false);
    expect(picker('Department').textContent).toContain('Engines');
    // The people stay, and the filter in use can still be removed.
    expect(within(grid).getByRole('row', {name: /Theo Mensah/})).toBeDefined();
    expect(tags()).toEqual(['Department: Engines']);

    const tryAgain = within(alert).getByRole('button', {name: 'Try again'});
    await user.click(tryAgain);

    // Until the answer comes, the alert stays, and focus with its button.
    await waitFor(() => expect(attempts).toBe(2));
    await settle();
    expect(screen.getByRole('alert')).toBe(alert);
    expect(document.activeElement).toBe(tryAgain);

    answerAgain();

    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    // The alert took the button that had focus: focus moves to the first filter.
    await waitFor(() => expect(document.activeElement).toBe(picker('Department')));
  });

  it('keeps the other filter’s choices while a new filter’s load', async () => {
    let answer = () => {};
    const answered = new Promise<void>(resolve => (answer = resolve));
    const {user} = renderFiltered('/people', {
      'GET /api/v1/users/facets': async ({url}) => {
        if (!url.searchParams.has('department')) return json(FACETS);
        await answered;
        return json(directoryFacets([['Engines', 42], ['Finance', 1]], [['London', 2]]));
      }
    });
    await screen.findByRole('row', {name: /Maya Lindqvist/});
    await waitFor(() =>
      expect(within(picker('Department')).queryByRole('progressbar')).toBeNull()
    );
    const offered = async () =>
      (await screen.findAllByRole('option')).map(option => option.textContent);

    await choose(user, 'Department', 'Engines');
    await screen.findByRole('grid', {name: 'People in Engines'});

    // The departments don't depend on the department chosen: they're all still on offer. The
    // locations of people in Engines are on their way.
    expect(within(picker('Department')).queryByRole('progressbar')).toBeNull();
    expect(within(picker('Location')).getByRole('progressbar')).toBeDefined();
    await user.click(picker('Department'));
    expect(await offered()).toEqual(['All departments', 'Engines42 people', 'Finance1 person']);
    await user.keyboard('{Escape}');

    answer();

    await waitFor(() =>
      expect(within(picker('Location')).queryByRole('progressbar')).toBeNull()
    );
    await user.click(picker('Location'));
    expect(await offered()).toEqual(['All locations', 'London2 people']);
  });

  it('keeps a filter usable, and focused, when its choices fail after picking it with the keyboard', async () => {
    const {user} = renderFiltered('/people', {
      'GET /api/v1/users/facets': ({url}) =>
        url.searchParams.has('department')
          ? new Response('Bad gateway', {status: 502})
          : json(FACETS)
    });
    await screen.findByRole('row', {name: /Maya Lindqvist/});
    await waitFor(() =>
      expect(within(picker('Department')).queryByRole('progressbar')).toBeNull()
    );

    act(() => picker('Department').focus());
    await user.keyboard('{Enter}');
    await screen.findByRole('option', {name: 'Engines'});
    await user.keyboard('{ArrowDown}{Enter}');

    const alert = await screen.findByRole('alert');
    expect(
      within(alert).getByRole('heading', {name: 'Filters couldn’t be loaded'})
    ).toBeDefined();
    await settle();
    // Focus stays where it was, on a picker that still works, offering the value in use.
    const department = picker('Department') as HTMLButtonElement;
    expect(department.disabled).toBe(false);
    expect((picker('Location') as HTMLButtonElement).disabled).toBe(false);
    expect(document.activeElement).toBe(department);
    expect(department.textContent).toContain('Engines');

    await user.keyboard('{Enter}');
    expect((await screen.findAllByRole('option')).map(option => option.textContent)).toEqual([
      'All departments',
      'Engines'
    ]);
  });

  it('moves focus to the filters only when Try again brings them, not after it fails', async () => {
    const {user, api} = renderFiltered('/people?department=Engines', {
      'GET /api/v1/users/facets': ({url}) =>
        url.searchParams.has('department')
          ? new Response('Bad gateway', {status: 502})
          : json(FACETS)
    });
    const alert = await screen.findByRole('alert');

    await user.click(within(alert).getByRole('button', {name: 'Try again'}));

    await waitFor(() => expect(api.calls('GET /api/v1/users/facets')).toHaveLength(2));
    await settle();
    // The alert stays through the second try, so focus stays on its button, and says it again.
    expect(screen.getByRole('alert')).toBe(alert);
    expect(document.activeElement).toBe(within(alert).getByRole('button', {name: 'Try again'}));
    await waitFor(() =>
      expect(lastAnnouncement()).toBe(
        'Filters couldn’t be loaded. Beacon ran into a problem. Try again in a moment.'
      )
    );
    expect((picker('Department') as HTMLButtonElement).disabled).toBe(false);

    // Clearing the filters asks for everyone's choices, which load: focus stays on the search.
    await user.click(screen.getByRole('button', {name: 'Clear filters'}));

    expect(await screen.findByRole('grid', {name: 'People'})).toBeDefined();
    await waitFor(() => expect(api.calls('GET /api/v1/users/facets')).toHaveLength(3));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    await settle();
    expect(document.activeElement).toBe(searchField());
  });

  it('filters the cards from 1024px too', async () => {
    setScreenWidth(1024);
    const {user, router} = renderFiltered('/people');
    const all = await screen.findByRole('list', {name: 'People'});
    await within(all).findByRole('link', {name: /Maya Lindqvist/});

    await choose(user, 'Department', 'Engines');

    const cards = await screen.findByRole('list', {name: 'People in Engines'});
    await within(cards).findByRole('link', {name: /Theo Mensah/});
    expect(router.state.location.search).toEqual({department: 'Engines'});

    await user.click(screen.getByRole('button', {name: 'Clear filters'}));

    expect(await screen.findByRole('list', {name: 'People'})).toBeDefined();
    expect(document.activeElement).toBe(searchField());
  });
});
