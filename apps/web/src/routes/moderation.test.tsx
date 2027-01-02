import type {ModerationCase} from '@beacon/core';
// The style macro, called as a plain function, names the classes a macro call would make.
import {style} from '@react-spectrum/s2/style';
import {act, screen, waitFor, within} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {formatRelativeTime} from '../lib/format';
import {lastAnnouncement} from '../test/announcements';
import {member} from '../test/fixtures';
import {json, type MockRoutes, problem} from '../test/mockApi';
import {
  caseId,
  ENGINES_GROUP,
  moderationCase,
  moderationQueue,
  resolved
} from '../test/moderationQueueFixtures';
import {renderApp} from '../test/renderApp';
import {setScreenWidth} from '../test/screenWidth';
import {hasEmptyTableHeight} from '../test/tables';

const CASES = 'GET /api/v1/moderation/cases';

interface QueueOptions {
  cases?: ModerationCase[];
  pageSize?: number;
  routes?: MockRoutes;
}

function renderQueue(path = '/moderation', {cases = [], pageSize, routes = {}}: QueueOptions = {}) {
  return renderApp(path, {routes: {...moderationQueue({cases, pageSize}), ...routes}});
}

const table = () => screen.findByRole('grid', {name: 'Open reports'});

/** The row whose name (its row header) contains `name`, taken literally. */
async function rowOf(grid: HTMLElement, name: string) {
  const literal = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return within(grid).findByRole('row', {name: new RegExp(literal)});
}

const cells = (row: HTMLElement) => within(row).getAllByRole('gridcell');

/** The classes a style sets, without the marker each style() call adds for itself. */
function classesOf(styles: string): string[] {
  return styles.split(' ').filter(name => name !== '' && !name.startsWith('-macro-static-'));
}

describe('moderation queue', () => {
  it('lists open cases: what, where, the reasons, how many reports and when it opened', async () => {
    const spam = moderationCase(1, {
      excerpt: 'Buy cheap watches at example.test',
      reportCount: 4,
      reasons: [
        {reason: 'spam', count: 3},
        {reason: 'harassment', count: 1}
      ]
    });
    renderQueue('/moderation', {cases: [spam]});

    expect(await screen.findByRole('heading', {level: 1, name: 'Reports'})).toBeDefined();
    await waitFor(() => expect(document.title).toBe('Reports · Northwind'));
    const grid = await table();
    expect(
      within(grid)
        .getAllByRole('columnheader')
        .map(header => header.textContent)
    ).toEqual(['What', 'Where', 'Reasons', 'Reports', 'Opened']);
    const row = await rowOf(grid, 'Buy cheap watches');
    expect(within(row).getByRole('rowheader').textContent).toBe(
      'Post Buy cheap watches at example.test'
    );
    const [where, reasons, reports, opened] = cells(row);
    expect(where?.textContent).toBe('Engines');
    expect(reasons?.textContent).toBe('Spam (3) Harassment or bullying');
    expect(reports?.textContent).toBe('4');
    expect(opened?.querySelector('time')?.getAttribute('dateTime')).toBe(spam.openedAt);
    expect(opened?.textContent).toBe(formatRelativeTime(spam.openedAt));
    expect(row.getAttribute('data-href')).toBe(`/moderation/${spam.id}`);
  });

  it('stops a long excerpt after two lines, keeping all of it for screen readers and on hover', async () => {
    const excerpt =
      'Everyone should know that the new rota is a disgrace, and here is a long list of reasons ' +
      'why, one after another, far longer than any row of the table should ever have to show';
    renderQueue('/moderation', {cases: [moderationCase(1, {excerpt})]});

    const grid = await table();
    // The row is still named by the whole excerpt, as before.
    const row = await rowOf(grid, excerpt);
    expect(within(row).getByRole('rowheader').textContent).toBe(`Post ${excerpt}`);
    const text = within(row).getByText(excerpt);
    expect(text.getAttribute('title')).toBe(excerpt);
    const clamp = classesOf(style({lineClamp: 2}));
    expect(clamp.length).toBeGreaterThan(0);
    expect(text.className.split(' ')).toEqual(expect.arrayContaining(clamp));
  });

  it('says where a case is without naming what moderators may not see', async () => {
    renderQueue('/moderation', {
      cases: [
        moderationCase(1, {
          contentKind: 'message',
          excerpt: null,
          place: {kind: 'conversation', group: null, conversationKind: 'group'}
        }),
        moderationCase(2, {
          contentKind: 'comment',
          excerpt: 'A comment in a secret group',
          place: {kind: 'secret_group', group: null, conversationKind: null}
        }),
        moderationCase(3, {
          excerpt: 'In a deleted group they could see',
          place: {kind: 'deleted_group', group: ENGINES_GROUP, conversationKind: null}
        }),
        moderationCase(4, {
          excerpt: 'In a deleted group they could not see',
          place: {kind: 'deleted_group', group: null, conversationKind: null}
        })
      ]
    });
    const grid = await table();

    const message = await rowOf(grid, 'A chat message');
    expect(within(message).getByRole('rowheader').textContent).toBe('A chat message');
    expect(cells(message)[0]?.textContent).toBe('Group chat');
    const comment = await rowOf(grid, 'A comment in a secret group');
    expect(within(comment).getByRole('rowheader').textContent).toBe(
      'Comment A comment in a secret group'
    );
    expect(cells(comment)[0]?.textContent).toBe('A secret group');
    expect(cells(await rowOf(grid, 'they could see'))[0]?.textContent).toBe(
      'A deleted group (Engines)'
    );
    expect(cells(await rowOf(grid, 'they could not see'))[0]?.textContent).toBe(
      'A deleted group'
    );
    // Nothing in the table is a link of its own: each row opens its case.
    expect(within(grid).queryAllByRole('link')).toEqual([]);
  });

  it('opens from Admin’s Reports tab', async () => {
    const {user, router} = renderQueue('/admin/audit', {
      routes: {'GET /api/v1/admin/audit': () => json({items: [], nextCursor: null})}
    });
    const tabs = await screen.findByRole('tablist', {name: 'Admin'});

    await user.click(within(tabs).getByRole('tab', {name: 'Reports'}));

    expect(await screen.findByRole('heading', {level: 1, name: 'Reports'})).toBeDefined();
    expect(router.state.location.pathname).toBe('/moderation');
  });

  // For owners and admins, Reports is one of Admin's pages, at its own address.
  it('stays inside Admin for owners and admins: its tabs, with Reports selected, and Admin current', async () => {
    const {user} = renderQueue('/moderation', {cases: [moderationCase(1)]});
    await screen.findByRole('heading', {level: 1, name: 'Reports'});

    const tabs = screen.getByRole('tablist', {name: 'Admin'});
    expect(within(tabs).getByRole('tab', {name: 'Reports'}).getAttribute('aria-selected')).toBe(
      'true'
    );
    const nav = screen.getByRole('navigation', {name: 'Main'});
    expect(within(nav).getByRole('link', {name: /^Admin/}).getAttribute('aria-current')).toBe(
      'page'
    );

    // A case is part of Reports too.
    await user.click(await rowOf(await table(), 'Reported post 1'));
    await screen.findByRole('heading', {level: 1, name: 'Report about a post'});
    expect(
      within(screen.getByRole('tablist', {name: 'Admin'}))
        .getByRole('tab', {name: 'Reports'})
        .getAttribute('aria-selected')
    ).toBe('true');
  });

  it('has no Admin tabs for group moderators, who have no Admin', async () => {
    renderApp('/moderation', {
      user: member,
      routes: moderationQueue({cases: [moderationCase(1)], scope: 'groups'})
    });

    expect(await screen.findByRole('heading', {level: 1, name: 'Reports'})).toBeDefined();
    await table();
    expect(screen.queryByRole('tablist', {name: 'Admin'})).toBeNull();
    expect(screen.getByRole('radiogroup', {name: 'Reports'})).toBeDefined();
  });

  it('is where Admin’s Reports address goes', async () => {
    const {router} = renderQueue('/admin/reports', {cases: [moderationCase(1)]});

    expect(await screen.findByRole('heading', {level: 1, name: 'Reports'})).toBeDefined();
    expect(router.state.location.pathname).toBe('/moderation');
  });

  it('opens a case from its row', async () => {
    const {user, router} = renderQueue('/moderation', {cases: [moderationCase(1)]});
    const grid = await table();

    await user.click(await rowOf(grid, 'Reported post 1'));

    expect(await screen.findByRole('heading', {level: 1, name: 'Report about a post'})).toBeDefined();
    expect(router.state.location.pathname).toBe(`/moderation/${caseId(1)}`);
  });

  it('shows resolved cases under Resolved, with the decision, keeping the choice in the address', async () => {
    const removed = resolved(moderationCase(2, {excerpt: 'Removed post'}), 'removed');
    const {user, router, api} = renderQueue('/moderation', {
      cases: [moderationCase(1), removed]
    });
    await rowOf(await table(), 'Reported post 1');

    await user.click(screen.getByRole('radio', {name: 'Resolved'}));

    const grid = await screen.findByRole('grid', {name: 'Resolved reports'});
    const row = await rowOf(grid, 'Removed post');
    expect(router.state.location.search).toEqual({tab: 'resolved'});
    expect(within(grid).getAllByRole('columnheader').at(-1)?.textContent).toBe('Resolved');
    const decided = cells(row).at(-1);
    expect(decided?.textContent).toBe(
      `Removed ${formatRelativeTime(removed.resolution?.resolvedAt ?? '')}`
    );
    expect(within(grid).queryByRole('row', {name: /Reported post 1/})).toBeNull();
    expect(api.calls(CASES).at(-1)?.url.searchParams.get('status')).toBe('resolved');
    await waitFor(() => expect(lastAnnouncement()).toBe('1 resolved report.'));
  });

  it('opens at Resolved from the address', async () => {
    renderQueue('/moderation?tab=resolved', {
      cases: [resolved(moderationCase(1), 'dismissed')]
    });

    const grid = await screen.findByRole('grid', {name: 'Resolved reports'});
    expect(cells(await rowOf(grid, 'Reported post 1')).at(-1)?.textContent).toMatch(/^Dismissed/);
    expect(screen.getByRole('radio', {name: 'Resolved'}).getAttribute('aria-checked')).toBe('true');
  });

  it('shows more cases, asking for the next page with its cursor', async () => {
    const {user, api} = renderQueue('/moderation', {
      cases: [1, 2, 3].map(n => moderationCase(n)),
      pageSize: 2
    });
    const grid = await table();
    await rowOf(grid, 'Reported post 2');
    expect(within(grid).queryByRole('row', {name: /Reported post 3/})).toBeNull();

    await user.click(screen.getByRole('button', {name: 'Show more reports'}));

    await rowOf(grid, 'Reported post 3');
    expect(api.calls(CASES).at(-1)?.url.searchParams.get('cursor')).toBe('2');
    expect(screen.queryByRole('button', {name: 'Show more reports'})).toBeNull();
  });

  it('says when there is nothing to decide, or nothing decided yet', async () => {
    const {user} = renderQueue();

    const grid = await table();
    expect(await within(grid).findByText('No open reports')).toBeDefined();
    // Tall enough to show it: S2 draws it inside the table, which has no height of its own.
    expect(hasEmptyTableHeight(grid)).toBe(true);

    await user.click(screen.getByRole('radio', {name: 'Resolved'}));
    const resolvedGrid = await screen.findByRole('grid', {name: 'Resolved reports'});
    expect(await within(resolvedGrid).findByText('No resolved reports yet')).toBeDefined();
    expect(hasEmptyTableHeight(resolvedGrid)).toBe(true);
  });

  it('tells people who moderate nothing that reports are not for them', async () => {
    // The mock server refuses the queue to anyone who moderates nothing, as the server does.
    renderApp('/moderation', {user: member});

    expect(
      await screen.findByRole('heading', {level: 1, name: 'You don’t have access to Reports'})
    ).toBeDefined();
    expect(screen.queryByRole('grid')).toBeNull();
    expect(screen.getByRole('link', {name: 'Go to Home'}).getAttribute('href')).toBe('/');
  });

  it('offers to try again when the queue could not be loaded', async () => {
    let fail = true;
    const {user} = renderQueue('/moderation', {
      cases: [moderationCase(1)],
      routes: {
        [CASES]: () =>
          fail ? problem(500, 'busy') : json({items: [], nextCursor: null})
      }
    });

    expect(await screen.findByRole('heading', {name: 'Reports couldn’t be loaded'})).toBeDefined();
    fail = false;
    await user.click(screen.getByRole('button', {name: 'Try again'}));

    expect(await within(await table()).findByText('No open reports')).toBeDefined();
  });
});

describe('moderation queue, across widths', () => {
  const pageWidth = () =>
    document.querySelector<HTMLElement>('[data-page-width]')?.dataset.pageWidth;

  /** Each column's width as the table lays it out, in its header's order. */
  const columnWidths = (grid: HTMLElement) =>
    within(grid)
      .getAllByRole('columnheader')
      .map(header => Number.parseFloat(header.style.width));

  const sum = (widths: number[]) => widths.reduce((total, width) => total + width, 0);

  /** The element around the table that holds it to the page's width, if any. */
  function tableRegion(grid: HTMLElement): HTMLElement | undefined {
    const holds = classesOf(style({contain: 'inline-size', minWidth: 0, width: 'full'}));
    for (let element = grid.parentElement; element; element = element.parentElement) {
      const own = element.className.split(' ');
      if (holds.every(name => own.includes(name))) return element;
    }
    return undefined;
  }

  it('takes the whole width, its table fitting inside the page’s padding at 1024px', async () => {
    setScreenWidth(1024);
    renderQueue('/moderation', {cases: [moderationCase(1)]});
    const grid = await table();
    await rowOf(grid, 'Reported post 1');

    expect(pageWidth()).toBe('full');
    // Without a width (jsdom has no layout), each column is at its least. At 1024px the page has
    // 704px inside its padding (1024 less the 240 navigation, the frame's 16 and 2 × 32); a
    // classic scrollbar takes up to 16 of them, and the table's border 2.
    expect(sum(columnWidths(grid))).toBeLessThanOrEqual(704 - 16 - 2);
  });

  it('keeps the longest reason on one line, even at its least width', async () => {
    setScreenWidth(1024);
    renderQueue('/moderation', {cases: [moderationCase(1)]});
    const grid = await table();
    await rowOf(grid, 'Reported post 1');

    // "Harassment or bullying", an S2 badge, broke onto two lines at 1024 and 1440px, where the
    // column had its least width, 160px, or a share near it. 208px holds it: about 150px of text,
    // the badge's 12px on each side, and the cell's 16.
    const [, , reasons] = columnWidths(grid);
    expect(reasons).toBeGreaterThanOrEqual(208);
  });

  it.each([390, 1024])(
    'holds the table to the page at %ipx, so it scrolls inside itself rather than widening it',
    async width => {
      setScreenWidth(width);
      renderQueue('/moderation', {cases: [moderationCase(1)]});
      const grid = await table();

      const region = tableRegion(grid);
      expect(region).toBeDefined();
      expect(screen.getByRole('main').contains(region!)).toBe(true);
    }
  );

  describe('on a wide screen', () => {
    // The table's width, as the browser would measure it at 1920px: 1920 less the navigation
    // (240), the frame's end margin (16), the page's padding (2 × 32) and the table's border (2).
    const TABLE_WIDTH = 1598;
    beforeEach(() => {
      Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
        configurable: true,
        get: () => TABLE_WIDTH
      });
    });
    afterEach(() => {
      delete (HTMLElement.prototype as {clientWidth?: number}).clientWidth;
    });

    it('gives the extra width to what was reported, not to the short columns', async () => {
      setScreenWidth(1920);
      renderQueue('/moderation', {cases: [moderationCase(1)]});
      const grid = await table();
      await rowOf(grid, 'Reported post 1');

      const [what, where, reasons, reports, opened] = columnWidths(grid);
      expect(sum(columnWidths(grid))).toBeCloseTo(TABLE_WIDTH, 0);
      expect(where).toBeLessThanOrEqual(240);
      expect(reasons).toBeLessThanOrEqual(320);
      expect(reports).toBe(96);
      expect(opened).toBeLessThanOrEqual(200);
      // What was reported is wider than the other text columns together.
      expect(what).toBeGreaterThan(where! + reasons! + opened!);
    });
  });
});

describe('moderation queue inside Admin, as Admin’s tabs fold', () => {
  // jsdom has no layout, so S2's Tabs can't tell whether their tabs fit. They measure a hidden copy
  // of their tab list (its `[data-hidden-tab]`s) against that copy's own box, and fold into a
  // picker when the last tab ends past it. Lay those out as a browser would: each tab 8px a letter
  // and 32px from the next, in a box as wide as the page's content (and tall enough for the table's
  // rows). Anything outside the page measures 0 by 0, as in a browser: React Aria keeps its hidden
  // copies in a `<template>`.
  let screenWidth = 1024;
  const contentWidth = () =>
    screenWidth - (screenWidth >= 1024 ? 240 + 16 : 0) - 2 * (screenWidth >= 768 ? 32 : 16);
  const tabWidth = (tab: Element) => (tab.textContent ?? '').length * 8;
  const rect = (left: number, width: number, height = 48) =>
    ({x: left, y: 0, left, top: 0, right: left + width, bottom: height, width, height}) as DOMRect;
  const resizeCallbacks = new Set<ResizeObserverCallback>();

  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement
    ) {
      if (!this.isConnected) return rect(0, 0, 0);
      if (this.hasAttribute('data-hidden-tab')) {
        let left = 0;
        for (let tab = this.previousElementSibling; tab; tab = tab.previousElementSibling) {
          left += tabWidth(tab) + 32;
        }
        return rect(left, tabWidth(this));
      }
      return rect(0, contentWidth(), 800);
    });
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private readonly callback: ResizeObserverCallback) {}
        observe() {
          resizeCallbacks.add(this.callback);
        }
        unobserve() {
          resizeCallbacks.delete(this.callback);
        }
        disconnect() {
          resizeCallbacks.delete(this.callback);
        }
      }
    );
  });
  afterEach(() => resizeCallbacks.clear());

  /** Gives the test a screen `width` pixels wide, laid out as above. */
  function layOutAt(width: number) {
    screenWidth = width;
    const {resize} = setScreenWidth(width);
    return {
      resize(next: number) {
        screenWidth = next;
        resize(next);
        act(() => {
          for (const callback of resizeCallbacks) {
            callback([{} as ResizeObserverEntry], {} as ResizeObserver);
          }
        });
      }
    };
  }

  const AUDIT = {'GET /api/v1/admin/audit': () => json({items: [], nextCursor: null})};
  const heading = {'/admin/audit': 'Audit log', '/moderation': 'Reports'} as const;

  /** The picker Admin's tabs fold into, once it's there. */
  const adminPicker = () => screen.findByRole('button', {name: /Reports|Audit log/});

  describe.each(['/admin/audit', '/moderation'] as const)('at %s', path => {
    it.each([390, 1024])(
      'folds them into a picker at %ipx, so they never widen the page',
      async width => {
        layOutAt(width);
        renderQueue(path, {cases: [moderationCase(1)], routes: AUDIT});
        await screen.findByRole('heading', {level: 1, name: heading[path]});

        expect(await adminPicker()).toBeDefined();
        await waitFor(() => expect(screen.queryByRole('tablist', {name: 'Admin'})).toBeNull());
      }
    );
  });

  it('keeps Open and Resolved under the folded tabs, switching by keyboard', async () => {
    layOutAt(390);
    const {user, router} = renderQueue('/moderation', {
      cases: [moderationCase(1), resolved(moderationCase(2, {excerpt: 'Removed post'}), 'removed')]
    });
    // Folding renders the page again, in the folded tabs' panel: find the table after it.
    expect(await adminPicker()).toBeDefined();
    await rowOf(await table(), 'Reported post 1');
    const open = screen.getByRole('radio', {name: 'Open'});
    expect(open.getAttribute('aria-checked')).toBe('true');

    act(() => open.focus());
    await user.keyboard('{ArrowRight}');
    const resolvedChoice = screen.getByRole('radio', {name: 'Resolved'});
    expect(document.activeElement).toBe(resolvedChoice);
    await user.keyboard(' ');

    await rowOf(await screen.findByRole('grid', {name: 'Resolved reports'}), 'Removed post');
    expect(router.state.location.search).toEqual({tab: 'resolved'});
    expect(resolvedChoice.getAttribute('aria-checked')).toBe('true');
    expect(screen.queryByRole('tablist', {name: 'Admin'})).toBeNull();
  });

  it('folds them when the window narrows from 1440 to 1024px', async () => {
    const {resize} = layOutAt(1440);
    renderQueue('/moderation', {cases: [moderationCase(1)]});
    await rowOf(await table(), 'Reported post 1');
    expect(screen.getByRole('tablist', {name: 'Admin'})).toBeDefined();

    resize(1024);

    expect(await adminPicker()).toBeDefined();
    expect(screen.queryByRole('tablist', {name: 'Admin'})).toBeNull();
  });
});
