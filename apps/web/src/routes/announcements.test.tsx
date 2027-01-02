import type {Announcement} from '@beacon/core';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {announcementFixture, authorsAnnouncementFixture} from '../test/announcementFixtures';
import {admin, member, postId} from '../test/fixtures';
import {json, type MockRoutes} from '../test/mockApi';
import {renderApp} from '../test/renderApp';
import {autoColumns} from '../ui/layout' with {type: 'macro'};

const LIST = 'GET /api/v1/announcements';

function renderList(items: Announcement[], routes: MockRoutes = {}) {
  return renderApp('/admin/announcements', {
    user: admin,
    routes: {
      [LIST]: () => json({items, nextCursor: null, viewerCanPublish: true}),
      ...routes
    }
  });
}

const list = () => screen.findByRole('list', {name: 'Announcements'});

describe('the list of announcements', () => {
  it('lists live and ended announcements, newest first, each with its report', async () => {
    renderList([
      authorsAnnouncementFixture(3),
      authorsAnnouncementFixture(2, {
        endedAt: '2027-01-01T09:00:00Z',
        report: {audience: 40, acknowledged: 40}
      })
    ]);

    const items = within(await list()).getAllByRole('listitem');
    expect(items.map(item => within(item).getByRole('heading', {level: 2}).textContent)).toEqual([
      'Announcement number 3',
      'Announcement number 2'
    ]);
    expect(items[0]!.textContent).toContain('Live');
    expect(items[0]!.textContent).toContain('12 of 40 acknowledged');
    expect(items[1]!.textContent).toContain('Ended');
    expect(items[1]!.textContent).toContain('40 of 40 acknowledged');
    expect(
      within(items[0]!).getByRole('link', {name: 'Announcement number 3'}).getAttribute('href')
    ).toBe(`/announcements/${authorsAnnouncementFixture(3).id}`);
    expect(screen.getByRole('heading', {level: 1, name: 'Announcements'})).toBeDefined();
    await waitFor(() => expect(document.title).toBe('Announcements · Northwind'));
  });

  it('takes the whole width, its cards in as many columns of 360px as fit', async () => {
    renderList([authorsAnnouncementFixture(2), authorsAnnouncementFixture(1)]);

    const announcements = await list();
    expect(
      document.querySelector<HTMLElement>('[data-page-width]')?.dataset.pageWidth
    ).toBe('full');
    const columns = style({...autoColumns(360)})
      .split(/\s+/)
      .filter(name => name !== '' && !name.startsWith('-macro'));
    expect([...announcements.classList]).toEqual(expect.arrayContaining(columns));
  });

  it('is one of the Admin pages, for owners and admins', async () => {
    renderList([]);

    const tabs = await screen.findByRole('tablist', {name: 'Admin'});
    expect(
      within(tabs).getByRole('tab', {name: 'Announcements'}).getAttribute('aria-selected')
    ).toBe('true');
  });

  it('isn’t for members', async () => {
    const {api} = renderApp('/admin/announcements', {user: member});

    expect(
      await screen.findByRole('heading', {level: 1, name: 'You don’t have access to Admin'})
    ).toBeDefined();
    expect(api.calls(LIST)).toHaveLength(0);
  });

  it('counts dismissals for announcements that don’t ask to be acknowledged', async () => {
    renderList([authorsAnnouncementFixture(3, {requiresAcknowledgement: false})]);

    const [item] = within(await list()).getAllByRole('listitem');
    expect(item!.textContent).toContain('12 of 40 dismissed');
  });

  it('links to the post when the reader can’t see the report', async () => {
    renderList([announcementFixture(3)]);

    const [item] = within(await list()).getAllByRole('listitem');
    expect(
      within(item!).getByRole('link', {name: 'Announcement number 3'}).getAttribute('href')
    ).toBe(`/posts/${postId(3)}`);
  });

  it('shows more a page at a time, moving focus to the first new one', async () => {
    const {user, api} = renderList([], {
      [LIST]: ({url}) =>
        json({
          items: [authorsAnnouncementFixture(url.searchParams.get('cursor') === 'next' ? 1 : 2)],
          nextCursor: url.searchParams.get('cursor') === 'next' ? null : 'next',
          viewerCanPublish: true
        })
    });
    const announcements = await list();

    await user.click(screen.getByRole('button', {name: 'Show more announcements'}));

    await waitFor(() => expect(within(announcements).getAllByRole('listitem')).toHaveLength(2));
    expect(api.calls(LIST).at(-1)?.url.searchParams.get('cursor')).toBe('next');
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(announcements).getByRole('link', {name: 'Announcement number 1'})
      )
    );
  });

  it('says how to make one when there are none', async () => {
    renderList([]);

    expect(await screen.findByRole('heading', {name: 'No announcements yet'})).toBeDefined();
    expect(
      screen.getByText(
        'To make one, open the menu on one of your posts in the company group and choose “Make an announcement”.'
      )
    ).toBeDefined();
  });

  it('explains a failure and tries again', async () => {
    let fail = true;
    const {user} = renderList([], {
      [LIST]: () =>
        fail
          ? new Response(null, {status: 503})
          : json({items: [authorsAnnouncementFixture(1)], nextCursor: null, viewerCanPublish: true})
    });

    expect(
      await screen.findByRole('heading', {name: 'Announcements couldn’t be loaded'})
    ).toBeDefined();
    fail = false;
    await user.click(screen.getByRole('button', {name: 'Try again'}));

    expect(within(await list()).getAllByRole('listitem')).toHaveLength(1);
  });
});
