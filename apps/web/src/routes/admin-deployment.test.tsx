import type {User} from '@beacon/core';
import {screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {formatDateTime} from '../lib/format';
import {deploymentStats, unreadableStats} from '../test/deploymentFixtures';
import {admin, member, owner} from '../test/fixtures';
import {json, type MockRoutes, problem} from '../test/mockApi';
import {renderApp} from '../test/renderApp';
import {setScreenWidth} from '../test/screenWidth';
import {hasEmptyTableHeight} from '../test/tables';

const STATS = 'GET /api/v1/admin/deployment';

function renderPage(path = '/admin/deployment', routes: MockRoutes = {}, user: User = owner) {
  return renderApp(path, {
    user,
    routes: {
      [STATS]: request =>
        json(deploymentStats((request.url.searchParams.get('range') ?? '24h') as '24h')),
      ...routes
    }
  });
}

async function page() {
  expect(
    await screen.findByRole('heading', {level: 1, name: 'Current deployment'})
  ).toBeDefined();
  await screen.findByText('Release');
}

describe('admin: current deployment', () => {
  it('shows what’s running, what the server uses and stores, and what’s in Beacon', async () => {
    renderPage();
    await page();

    expect(screen.getByText('0.0.51')).toBeDefined();
    expect(screen.getByText('abc1234')).toBeDefined();
    expect(screen.getByText(formatDateTime('2027-01-02T09:00:00Z'))).toBeDefined();
    expect(
      screen.getByText(`3 hours, 25 minutes, since ${formatDateTime('2027-01-02T11:00:00Z')}`)
    ).toBeDefined();

    const memory = screen.getByRole('meter', {name: 'Memory'});
    expect(memory.getAttribute('aria-valuetext')).toBe(
      '152 MiB of 8 GiB on this machine (no limit set)'
    );
    expect(screen.getByRole('meter', {name: 'CPU'}).getAttribute('aria-valuetext')).toBe(
      '3.5% of 4 cores'
    );
    expect(screen.getByRole('meter', {name: 'Media volume'}).getAttribute('aria-valuetext')).toBe(
      '898 GiB free of 1 TiB'
    );
    expect(screen.getByText('96 MiB')).toBeDefined();
    expect(screen.getByText('24')).toBeDefined();
    expect(screen.getByText('48 MiB')).toBeDefined();
    expect(screen.getByText('1.5 GiB in 312 files')).toBeDefined();
    expect(screen.getByText('About 1,204')).toBeDefined();
    expect(screen.getByText('About 5,600')).toBeDefined();
    expect(screen.getByText(/^Last updated \d\d:\d\d:\d\d$/)).toBeDefined();
  });

  it('says media stored adds up the files’ sizes, which isn’t the disk they take', async () => {
    renderPage();
    await page();

    expect(
      screen.getByText(
        'Media stored adds up the sizes of the photos and files stored, without the smaller ' +
          'copies made of images. It isn’t the disk space they take: a file stored once for ' +
          'several people, as sample people’s photos are, counts once for each of them.'
      )
    ).toBeDefined();
  });

  it('says what this server can’t read', async () => {
    const {user} = renderPage('/admin/deployment', {[STATS]: () => json(unreadableStats())});
    await page();

    expect(screen.queryByRole('meter')).toBeNull();
    // Memory, CPU, server process memory, threads, free space, volume size.
    expect(screen.getAllByText('Not available here')).toHaveLength(6);
    expect(screen.getByText('Not recorded yet')).toBeDefined();
    expect(
      screen.getByText(/cover the server process alone: this server can’t read its container’s/)
    ).toBeDefined();
    expect(screen.getAllByText('Not measured in the last 24 hours')).toHaveLength(6);

    await user.click(screen.getByRole('radio', {name: 'Table'}));
    const table = await screen.findByRole('grid', {name: 'Measurements over the last 24 hours'});
    expect(within(table).getByText('Nothing measured in the last 24 hours')).toBeDefined();
    expect(hasEmptyTableHeight(table)).toBe(true);
  });

  it('draws each figure over time, with a table of every point as the alternative', async () => {
    const {user} = renderPage();
    await page();

    for (const name of [
      'Memory used',
      'CPU',
      'Database size',
      'Media stored',
      'Free space on the media volume',
      'Realtime connections'
    ]) {
      const figure = screen.getByRole('figure', {name});
      expect(within(figure).getByRole('group', {name: `${name}, last 24 hours`})).toBeDefined();
    }
    expect(screen.getByText('Latest 150 MiB · lowest 120 MiB · highest 180 MiB')).toBeDefined();

    await user.click(screen.getByRole('radio', {name: 'Table'}));
    const table = await screen.findByRole('grid', {name: 'Measurements over the last 24 hours'});
    const rows = within(table).getAllByRole('row');
    // The header, then the points newest first.
    expect(rows).toHaveLength(4);
    const newest = within(rows[1]!);
    expect(newest.getByRole('rowheader').textContent).toMatch(/2 Jan/);
    const cells = newest.getAllByRole('gridcell').map(cell => cell.textContent);
    expect(cells).toEqual(['150 MiB', '3.5%', '42 MiB', '1.5 GiB', '898 GiB', '4']);
    expect(screen.queryByRole('figure')).toBeNull();
  });

  it('asks for another range, keeping it in the address', async () => {
    const {user, api, router} = renderPage();
    await page();
    expect(api.calls(STATS).at(-1)?.url.searchParams.get('range')).toBe('24h');

    await user.click(screen.getByRole('radio', {name: '7 days'}));

    await waitFor(() =>
      expect(api.calls(STATS).at(-1)?.url.searchParams.get('range')).toBe('7d')
    );
    expect(router.state.location.search).toEqual({range: '7d'});
    expect(
      await screen.findByRole('group', {name: 'Memory used, last 7 days'})
    ).toBeDefined();

    await user.click(screen.getByRole('radio', {name: '24 hours'}));
    await waitFor(() => expect(router.state.location.search).toEqual({}));
  });

  it('offers the ranges in a picker where they don’t fit side by side', async () => {
    setScreenWidth(390);
    const {user, api} = renderPage();
    await page();

    expect(screen.queryByRole('radio', {name: '7 days'})).toBeNull();
    await user.click(screen.getByRole('button', {name: /Range/}));
    await user.click(await screen.findByRole('option', {name: '90 days'}));

    await waitFor(() =>
      expect(api.calls(STATS).at(-1)?.url.searchParams.get('range')).toBe('90d')
    );
  });

  it('opens at the range its address names', async () => {
    const {api} = renderPage('/admin/deployment?range=90d');
    await page();

    expect(api.calls(STATS).at(-1)?.url.searchParams.get('range')).toBe('90d');
    expect(screen.getByRole('radio', {name: '90 days'}).getAttribute('aria-checked')).toBe(
      'true'
    );
  });

  it('is a tab of Admin, for owners and admins', async () => {
    renderPage('/admin/deployment', {}, admin);
    await page();

    const tab = screen.getByRole('tab', {name: 'Deployment'});
    expect(tab.getAttribute('aria-selected')).toBe('true');
  });

  it('isn’t shown to members, and asks the server nothing', async () => {
    const {api} = renderPage('/admin/deployment', {}, member);

    expect(
      await screen.findByRole('heading', {name: 'You don’t have access to Admin'})
    ).toBeDefined();
    expect(api.calls(STATS)).toHaveLength(0);
  });

  it('says so when the server refuses', async () => {
    renderPage('/admin/deployment', {[STATS]: () => problem(403, 'forbidden')});

    expect(
      await screen.findByText('Only owners and admins can see the current deployment.')
    ).toBeDefined();
    expect(
      screen.getByRole('heading', {name: 'Couldn’t load the current deployment'})
    ).toBeDefined();
    expect(screen.queryByRole('meter')).toBeNull();
  });
});
