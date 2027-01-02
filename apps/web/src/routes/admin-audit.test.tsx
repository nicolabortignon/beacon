import type {AuditEntry, User, UserSummary} from '@beacon/core';
import {act, screen, waitFor, within} from '@testing-library/react';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {
  BOARD_GROUP_ID,
  DESIGN_GROUP_ID,
  memberAdded,
  PINNED_POST_ID,
  postPinned,
  postRemoved,
  profileUpdates,
  secretGroupJoined,
  someEntries,
  systemEntry
} from '../test/auditFixtures';
import {admin, member, owner, profileOf, summaryOf} from '../test/fixtures';
import {formatDateTime, formatFullDateTime} from '../lib/format';
import {json, type MockRequest, type MockRoutes, problem} from '../test/mockApi';
import {renderApp} from '../test/renderApp';
import {giveElementsASize, removeElementSizes} from '../test/elementSize';
import {setScreenWidth} from '../test/screenWidth';

const AUDIT = 'GET /api/v1/admin/audit';

function page(items: AuditEntry[], nextCursor: string | null = null) {
  return json({items, nextCursor});
}

/** The directory's first page, for the Person filter. */
function directory(items: UserSummary[]) {
  return () => json({items, nextCursor: null});
}

function renderAudit(path = '/admin/audit', routes: MockRoutes = {}, user: User = owner) {
  return renderApp(path, {
    user,
    routes: {
      [AUDIT]: () => page(someEntries),
      'GET /api/v1/users': directory([summaryOf(owner), summaryOf(admin), summaryOf(member)]),
      ...routes
    }
  });
}

async function auditTable() {
  expect(await screen.findByRole('heading', {level: 1, name: 'Audit log'})).toBeDefined();
  return screen.findByRole('grid', {name: 'Audit log'});
}

/** The row for `entry`, once it's there. */
async function rowOf(grid: HTMLElement, entry: AuditEntry) {
  await waitFor(() => expect(grid.querySelector(`[data-key="${entry.id}"]`)).not.toBeNull());
  return grid.querySelector<HTMLElement>(`[data-key="${entry.id}"]`) as HTMLElement;
}

/** The query the audit log was last asked for with, as a plain object. */
function lastQuery(requests: MockRequest[]) {
  const last = requests.at(-1);
  return Object.fromEntries(last?.url.searchParams ?? []);
}

type UserEvents = ReturnType<typeof renderApp>['user'];

async function choose(user: UserEvents, picker: RegExp, option: string) {
  await user.click(screen.getByRole('button', {name: picker}));
  await user.click(await screen.findByRole('option', {name: option}));
}

describe('admin: audit log', () => {
  it('lists who did what to what, newest first, with times in full on focus', async () => {
    const {user, api} = renderAudit();
    const grid = await auditTable();

    const added = await rowOf(grid, memberAdded);
    const cells = within(added).getAllByRole('gridcell');
    const time = within(added).getByRole('button', {
      name: `${formatDateTime(memberAdded.createdAt)}, show details`
    });
    expect(time.querySelector('time')?.getAttribute('dateTime')).toBe(memberAdded.createdAt);
    expect(within(added).getByRole('link', {name: 'Priya Raman'}).getAttribute('href')).toBe(
      `/people/${admin.id}`
    );
    expect(within(added).getByRole('rowheader').textContent).toBe('Added someone to a group');
    expect(within(added).getByRole('link', {name: 'Design Guild'}).getAttribute('href')).toBe(
      `/groups/${DESIGN_GROUP_ID}`
    );
    expect(cells).toHaveLength(3);
    expect(
      within(grid)
        .getAllByRole('row')
        .slice(1)
        .map(row => row.getAttribute('data-key'))
    ).toEqual(someEntries.map(entry => entry.id));

    // Arrowing from the row into its first cell focuses the time, which shows it in full.
    act(() => added.focus());
    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(time);
    const tooltip = await screen.findByRole('tooltip');
    expect(tooltip.textContent).toBe(formatFullDateTime(memberAdded.createdAt));
    expect(time.getAttribute('aria-describedby')).toBe(tooltip.id);
    expect(lastQuery(api.calls(AUDIT))).toEqual({limit: '50'});
  });

  it('links targets that have a page, and names the rest', async () => {
    renderAudit();
    const grid = await auditTable();

    const removed = await rowOf(grid, postRemoved);
    expect(within(removed).getByText('A post')).toBeDefined();
    expect(within(removed).queryAllByRole('link').map(link => link.textContent)).toEqual([
      'Maya Lindqvist'
    ]);
    const pinned = await rowOf(grid, postPinned);
    expect(within(pinned).getByRole('link', {name: 'A post'}).getAttribute('href')).toBe(
      `/posts/${PINNED_POST_ID}`
    );
    const system = await rowOf(grid, systemEntry);
    expect(within(system).getAllByRole('gridcell')[1]?.textContent).toBe('Beacon');
    expect(within(system).getByRole('rowheader').textContent).toBe('Created a group');
    // Secret groups are named and linked, as every group is to owners and admins.
    const secret = await rowOf(grid, secretGroupJoined);
    expect(within(secret).getByRole('link', {name: 'Board'}).getAttribute('href')).toBe(
      `/groups/${BOARD_GROUP_ID}`
    );
    expect(within(grid).getByText('Invite for sam@northwind.example')).toBeDefined();
    expect(within(grid).getByText('Announcement: Office move')).toBeDefined();
  });

  it('says which kind of group an owner or admin joined, in the row and the entry', async () => {
    const closedJoin: AuditEntry = {
      ...secretGroupJoined,
      id: '0190a5d2-0000-7000-c000-000000000902',
      targetLabel: 'Finance',
      details: {...secretGroupJoined.details, privacy: 'closed'}
    };
    const {user} = renderAudit('/admin/audit', {
      [AUDIT]: () => page([secretGroupJoined, closedJoin])
    });
    const grid = await auditTable();

    const secret = await rowOf(grid, secretGroupJoined);
    expect(within(secret).getByRole('rowheader').textContent).toBe(
      'Joined a group as an organisation admin'
    );
    expect(within(secret).getByText('Secret group')).toBeDefined();
    expect(within(await rowOf(grid, closedJoin)).getByText('Closed group')).toBeDefined();

    await user.click(within(secret).getByRole('button', {name: /show details/}));
    const dialog = await screen.findByRole('dialog', {
      name: 'Joined a group as an organisation admin'
    });
    expect(within(dialog).getByRole('link', {name: 'Board'})).toBeDefined();
    expect(within(dialog).getByText('Secret group')).toBeDefined();
  });

  it('says “A group” for one whose name it no longer has, such as removed sample data', async () => {
    const gone: AuditEntry = {
      ...memberAdded,
      id: '0190a5d2-0000-7000-c000-000000000903',
      targetLabel: null,
      details: {}
    };
    renderAudit('/admin/audit', {[AUDIT]: () => page([gone])});
    const grid = await auditTable();

    const row = await rowOf(grid, gone);
    expect(within(row).getByText('A group')).toBeDefined();
    expect(within(row).queryByRole('link', {name: 'A group'})).toBeNull();
  });

  it('names a deleted group without linking to its page, which is gone', async () => {
    const deleted: AuditEntry = {
      ...memberAdded,
      id: '0190a5d2-0000-7000-c000-000000000900',
      action: 'group.deleted',
      targetDeleted: true,
      details: {name: 'Design Guild'}
    };
    const hiddenDeleted: AuditEntry = {
      ...deleted,
      id: '0190a5d2-0000-7000-c000-000000000901',
      targetLabel: null,
      details: {}
    };
    renderAudit('/admin/audit', {[AUDIT]: () => page([deleted, hiddenDeleted])});
    const grid = await auditTable();

    const row = await rowOf(grid, deleted);
    expect(within(row).getByRole('rowheader').textContent).toBe('Deleted a group');
    expect(within(row).getByText('Design Guild (deleted group)')).toBeDefined();
    expect(within(row).queryByRole('link', {name: /Design Guild/})).toBeNull();
    expect(within(await rowOf(grid, hiddenDeleted)).getByText('A deleted group')).toBeDefined();
  });

  it('opens an entry, with its details as text', async () => {
    const withMarkup: AuditEntry = {
      ...memberAdded,
      details: {userId: member.id, note: '<img src=x onerror=alert(1)><b>bold</b>'}
    };
    const {user} = renderAudit('/admin/audit', {[AUDIT]: () => page([withMarkup])});
    const grid = await auditTable();
    const row = await rowOf(grid, withMarkup);

    await user.click(within(row).getByRole('button', {name: /show details/}));

    const dialog = await screen.findByRole('dialog', {name: 'Added someone to a group'});
    const details = within(dialog).getByRole('region', {name: 'Details'});
    const text = details.querySelector('pre');
    expect(text?.textContent).toBe(JSON.stringify(withMarkup.details, null, 2));
    expect(dialog.querySelector('img, b')).toBeNull();
    expect(within(dialog).getByText(formatFullDateTime(withMarkup.createdAt))).toBeDefined();
    expect(within(dialog).getByRole('link', {name: 'Priya Raman'})).toBeDefined();
    expect(within(dialog).getByText('203.0.113.10')).toBeDefined();
    expect(within(dialog).getByText(`group ${DESIGN_GROUP_ID}`)).toBeDefined();

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('opens an entry from its row, and says when nothing was recorded about where', async () => {
    const {user} = renderAudit('/admin/audit', {[AUDIT]: () => page([systemEntry])});
    const grid = await auditTable();
    const row = await rowOf(grid, systemEntry);

    await user.click(within(row).getByRole('rowheader'));

    const dialog = await screen.findByRole('dialog', {name: 'Created a group'});
    expect(within(dialog).getByText('Not recorded')).toBeDefined();
    expect(within(dialog).getAllByText('Beacon').length).toBeGreaterThan(0);
  });

  it('filters by action or kind of action, in the address too', async () => {
    const {user, api, router} = renderAudit();
    await auditTable();

    await choose(user, /Action/, 'Removed a post');
    await waitFor(() => expect(lastQuery(api.calls(AUDIT))).toEqual({action: 'post.removed', limit: '50'}));
    expect(router.state.location.search).toEqual({action: 'post.removed'});

    await choose(user, /Action/, 'Posts and polls');
    await waitFor(() =>
      expect(lastQuery(api.calls(AUDIT))).toEqual({action: 'post.,poll.', limit: '50'})
    );

    await choose(user, /Action/, 'Any action');
    await waitFor(() => expect(lastQuery(api.calls(AUDIT))).toEqual({limit: '50'}));
  });

  it('drops the person filter when the field is emptied', async () => {
    const {user, api} = renderAudit(`/admin/audit?actor=${admin.id}`, {
      [`GET /api/v1/users/${admin.id}`]: () => json(profileOf(admin))
    });
    await auditTable();
    const field = screen.getByRole<HTMLInputElement>('combobox', {name: 'Person'});
    await waitFor(() => expect(field.value).toBe('Priya Raman'));

    await user.clear(field);

    await waitFor(() => expect(lastQuery(api.calls(AUDIT))).toEqual({limit: '50'}));
  });

  it('filters by person, searching the directory as you type', async () => {
    const {user, api} = renderAudit();
    await auditTable();

    await user.type(screen.getByRole('combobox', {name: 'Person'}), 'pri');
    await waitFor(() =>
      expect(api.calls('GET /api/v1/users').at(-1)?.url.searchParams.get('q')).toBe('pri')
    );
    await user.click(await screen.findByRole('option', {name: /Priya Raman/}));

    await waitFor(() =>
      expect(lastQuery(api.calls(AUDIT))).toEqual({actor: admin.id, limit: '50'})
    );
    expect(screen.getByRole<HTMLInputElement>('combobox', {name: 'Person'}).value).toBe(
      'Priya Raman'
    );
  });

  it('keeps the chosen person when you type and leave without choosing', async () => {
    const {user, api} = renderAudit(`/admin/audit?actor=${admin.id}`, {
      [`GET /api/v1/users/${admin.id}`]: () => json(profileOf(admin)),
      'GET /api/v1/users': ({url}) =>
        url.searchParams.get('q') ? json({items: [], nextCursor: null}) : json({items: [summaryOf(admin)], nextCursor: null})
    });
    await auditTable();
    const field = screen.getByRole<HTMLInputElement>('combobox', {name: 'Person'});
    await waitFor(() => expect(field.value).toBe('Priya Raman'));

    // Typing over the name: the field never empties, which would clear the filter.
    await user.type(field, 'zz', {initialSelectionStart: 0, initialSelectionEnd: field.value.length});
    expect(field.value).toBe('zz');
    await waitFor(() =>
      expect(api.calls('GET /api/v1/users').at(-1)?.url.searchParams.get('q')).toBe('zz')
    );
    await user.tab();

    await waitFor(() => expect(field.value).toBe('Priya Raman'));
    expect(lastQuery(api.calls(AUDIT))).toEqual({actor: admin.id, limit: '50'});
  });

  it('offers Beacon itself as the person, for what nobody did by hand', async () => {
    const {user, api} = renderAudit();
    await auditTable();

    await user.click(screen.getByRole('combobox', {name: 'Person'}));
    await user.keyboard('{ArrowDown}');
    await user.click(await screen.findByRole('option', {name: /^Beacon/}));

    await waitFor(() => expect(lastQuery(api.calls(AUDIT))).toEqual({actor: 'system', limit: '50'}));
  });

  it('opens with the filters in its address, naming the person, and clears them', async () => {
    const {user, api} = renderAudit(
      `/admin/audit?actor=${admin.id}&action=group.&from=2027-01-01&to=2027-01-31`,
      {[`GET /api/v1/users/${admin.id}`]: () => json(profileOf(admin))}
    );
    await auditTable();

    const query = lastQuery(api.calls(AUDIT));
    expect(query).toEqual({
      actor: admin.id,
      action: 'group.',
      from: new Date(2027, 0, 1).toISOString(),
      to: new Date(2027, 1, 1).toISOString(),
      limit: '50'
    });
    await waitFor(() =>
      expect(screen.getByRole<HTMLInputElement>('combobox', {name: 'Person'}).value).toBe(
        'Priya Raman'
      )
    );
    expect(screen.getByRole('button', {name: /Action/}).textContent).toContain('Groups');
    const date = (segment: string) =>
      screen.getByRole('spinbutton', {name: new RegExp(`^${segment}`)}).getAttribute('aria-valuenow');
    expect(['day, Start', 'month, Start', 'year, Start'].map(date)).toEqual(['1', '1', '2027']);
    expect(['day, End', 'month, End', 'year, End'].map(date)).toEqual(['31', '1', '2027']);

    await user.click(screen.getByRole('button', {name: 'Clear filters'}));

    await waitFor(() => expect(lastQuery(api.calls(AUDIT))).toEqual({limit: '50'}));
    expect(screen.getByRole<HTMLInputElement>('combobox', {name: 'Person'}).value).toBe('');
    expect(screen.queryByRole('button', {name: 'Clear filters'})).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', {name: /Action/}));
  });

  it('shows more entries when asked, moving focus to the first new one', async () => {
    const first = profileUpdates(50, 100);
    const second = profileUpdates(3, 150);
    const {user, api} = renderAudit('/admin/audit', {
      [AUDIT]: ({url}) =>
        url.searchParams.get('cursor') === 'page-2' ? page(second) : page(first, 'page-2')
    });
    const grid = await auditTable();
    await rowOf(grid, first[49] as AuditEntry);

    await user.click(screen.getByRole('button', {name: 'Show more entries'}));

    const next = await rowOf(grid, second[0] as AuditEntry);
    await waitFor(() => expect(document.activeElement).toBe(next));
    expect(api.calls(AUDIT).at(-1)?.url.searchParams.get('cursor')).toBe('page-2');
    expect(within(grid).getAllByRole('row')).toHaveLength(1 + 53);
    expect(screen.queryByRole('button', {name: 'Show more entries'})).toBeNull();
  });

  it('says when nothing matches the filters, or nothing is recorded yet', async () => {
    const {unmount} = renderAudit('/admin/audit?action=poll.closed', {[AUDIT]: () => page([])});
    expect(
      await screen.findByRole('heading', {name: 'No entries match these filters'})
    ).toBeDefined();
    unmount();

    renderAudit('/admin/audit', {[AUDIT]: () => page([])});
    expect(await screen.findByRole('heading', {name: 'Nothing has been recorded yet'})).toBeDefined();
  });

  it('says when the log can’t be loaded, and tries again', async () => {
    let fail = true;
    const {user} = renderAudit('/admin/audit', {
      [AUDIT]: () => (fail ? problem(503, 'busy') : page([memberAdded]))
    });

    expect(
      await screen.findByRole('heading', {name: 'The audit log couldn’t be loaded'})
    ).toBeDefined();
    fail = false;
    await user.click(screen.getByRole('button', {name: 'Try again'}));

    const grid = await screen.findByRole('grid', {name: 'Audit log'});
    expect(await rowOf(grid, memberAdded)).toBeDefined();
  });

  it('is one of the Admin tabs for owners and admins', async () => {
    const {user, router} = renderApp('/admin/people', {
      user: admin,
      routes: {
        'GET /api/v1/admin/people': () => json({items: [], nextCursor: null, activeOwners: 1}),
        [AUDIT]: () => page(someEntries)
      }
    });

    const tabs = await screen.findByRole('tablist', {name: 'Admin'});
    await user.click(within(tabs).getByRole('tab', {name: 'Audit log'}));

    expect(await screen.findByRole('heading', {level: 1, name: 'Audit log'})).toBeDefined();
    expect(router.state.location.pathname).toBe('/admin/audit');
    expect(
      within(screen.getByRole('tablist', {name: 'Admin'}))
        .getByRole('tab', {name: 'Audit log'})
        .getAttribute('aria-selected')
    ).toBe('true');
  });

  it('is neither linked nor shown to members, and never asked for', async () => {
    const asMember = renderAudit('/me', {}, member);
    expect(await screen.findByRole('heading', {level: 1})).toBeDefined();
    expect(screen.queryByRole('link', {name: 'Audit log'})).toBeNull();
    expect(screen.queryByRole('link', {name: 'Admin'})).toBeNull();
    asMember.unmount();

    const {api} = renderAudit('/admin/audit', {}, member);
    expect(
      await screen.findByRole('heading', {level: 1, name: 'You don’t have access to Admin'})
    ).toBeDefined();
    expect(screen.queryByRole('tab', {name: 'Audit log'})).toBeNull();
    expect(api.calls(AUDIT)).toHaveLength(0);
  });
});

describe('admin: audit log, across the page', () => {
  afterEach(removeElementSizes);

  /** Each column's width in pixels, by its header. */
  function columnWidths(table: HTMLElement): Record<string, number> {
    return Object.fromEntries(
      within(table)
        .getAllByRole('columnheader')
        .map(header => [header.textContent, parseFloat(header.style.width)])
    );
  }

  it('spans the page, giving the extra width to what each change was about', async () => {
    setScreenWidth(1440);
    // S2's table shares its width among its columns, and jsdom has none to share; it draws only
    // the columns inside the window.
    giveElementsASize({width: 1120});
    vi.stubGlobal('innerWidth', 1440);
    renderAudit();
    const table = await auditTable();
    await rowOf(table, someEntries[0]!);

    expect(document.querySelector<HTMLElement>('[data-page-width]')?.dataset.pageWidth).toBe(
      'full'
    );
    const widths = columnWidths(table);
    // When keeps a time's width. What it was about ("Invite for mia.moderator@northwind.…") takes
    // twice the share of who did it and what they did, short phrases that stop at 280 and 320px.
    expect(widths.Time).toBeGreaterThanOrEqual(150);
    expect(widths.Time).toBeLessThanOrEqual(170);
    expect(widths.Target).toBeGreaterThan(1.5 * widths.Action!);
    expect(widths.Person).toBeLessThanOrEqual(280);
    expect(widths.Action).toBeLessThanOrEqual(320);
    expect(Object.values(widths).reduce((sum, width) => sum + width, 0)).toBe(1120);
  });

  it('gives the rest to what it was about on the widest screens', async () => {
    setScreenWidth(1920);
    giveElementsASize({width: 1600});
    vi.stubGlobal('innerWidth', 1920);
    renderAudit();
    const table = await auditTable();
    await rowOf(table, someEntries[0]!);

    const widths = columnWidths(table);
    expect(widths.Time).toBe(170);
    expect(widths.Person).toBe(280);
    expect(widths.Action).toBe(320);
    expect(widths.Target).toBe(1600 - 170 - 280 - 320);
  });

  it('fits every column at 1024px, beside a classic scrollbar too', async () => {
    setScreenWidth(1024);
    giveElementsASize({width: 688});
    renderAudit();
    const table = await auditTable();
    await rowOf(table, someEntries[0]!);

    const widths = columnWidths(table);
    expect(Object.values(widths).reduce((sum, width) => sum + width, 0)).toBe(688);
  });

  it('lines its filters up in one row: a label over each field, and no help text under any', async () => {
    renderAudit();
    await auditTable();

    const fields = [
      screen.getByRole('button', {name: /Action/}),
      screen.getByRole('combobox', {name: 'Person'}),
      // The range's label: its fields are named after it ("Start date", "End date").
      screen.getByText('Dates')
    ];
    // jsdom doesn't know the `search` element's role yet.
    const filters = fields[0]!.closest<HTMLElement>('search[aria-label="Audit log"]');
    expect(filters).not.toBeNull();
    // Each field sits directly in the row, side by side. Help text under one of them (Person had
    // "Whose changes to show.") pushed its label above the others, as the row lines up the
    // fields' bottoms, where Clear filters sits too.
    const inRow = fields.map(field => {
      let element: HTMLElement = field;
      while (element.parentElement && element.parentElement !== filters) {
        element = element.parentElement;
      }
      return element;
    });
    expect(inRow.every(element => element.parentElement === filters)).toBe(true);
    expect(new Set(inRow).size).toBe(3);
    for (const field of fields) {
      const described = field.getAttribute('aria-describedby') ?? '';
      expect(described.split(' ').filter(id => id && document.getElementById(id)?.textContent)).toEqual(
        []
      );
    }
  });
});
