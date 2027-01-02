import type {UserSummary} from '@beacon/core';
import {act, screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';
import {colleagues, member, owner, profileOf, summaryOf} from '../test/fixtures';
import {json, type MockRoutes} from '../test/mockApi';
import {renderApp} from '../test/renderApp';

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
  it('lists people with their job and department, each linking to their profile', async () => {
    const {api} = renderPeople('/people', {
      'GET /api/v1/users': () => page([summaryOf(owner), summaryOf(member)])
    });

    const grid = await directory();
    const maya = await within(grid).findByRole('row', {name: /Maya Lindqvist/});
    expect(maya.textContent).toContain('Chief Operating Officer · Operations');
    expect(maya.getAttribute('data-href')).toBe(`/people/${owner.id}`);
    expect(within(grid).getByRole('row', {name: /Theo Mensah/})).toBeDefined();
    expect(api.calls('GET /api/v1/users')[0]?.url.search).toBe('?limit=25');
    await waitFor(() => expect(document.title).toBe('People · Northwind'));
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
