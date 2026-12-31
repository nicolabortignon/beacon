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

/** Records IntersectionObservers so a test can report the list's end as scrolled into view. */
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
    await waitFor(() => expect(document.title).toBe('People · Beacon'));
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

  it('loads the next page when the end of the list scrolls into view', async () => {
    const scrolling = watchScrolling();
    const {api} = renderPeople('/people', {
      'GET /api/v1/users': ({url}) =>
        url.searchParams.get('cursor') === 'page-2'
          ? page(colleagues(5, 125))
          : page(colleagues(25, 100), 'page-2')
    });
    const grid = await directory();
    await within(grid).findByRole('row', {name: /Colleague 100/});

    act(() => scrolling.scrollToEnd());

    expect(await within(grid).findByRole('row', {name: /Colleague 129/})).toBeDefined();
    const requests = api.calls('GET /api/v1/users');
    expect(requests).toHaveLength(2);
    expect(requests[1]?.url.searchParams.get('cursor')).toBe('page-2');
  });

  it('stops asking for more once the last page has arrived', async () => {
    const scrolling = watchScrolling();
    const {api} = renderPeople('/people', {'GET /api/v1/users': () => page(colleagues(3))});
    await within(await directory()).findByRole('row', {name: /Colleague 102/});

    act(() => scrolling.scrollToEnd());

    expect(api.calls('GET /api/v1/users')).toHaveLength(1);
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
