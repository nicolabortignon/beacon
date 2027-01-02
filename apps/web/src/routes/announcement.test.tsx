import type {AcknowledgementEntry, Announcement} from '@beacon/core';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {formatDateTime} from '../lib/format';
import {
  acknowledgementsPageFixture,
  announcementFixture,
  announcementId,
  authorsAnnouncementFixture
} from '../test/announcementFixtures';
import {colleagues, member, postId} from '../test/fixtures';
import {json, type MockRoutes, noContent, problem} from '../test/mockApi';
import {renderApp} from '../test/renderApp';
import {measure} from '../ui/layout' with {type: 'macro'};

const GET = 'GET /api/v1/announcements/:id';
const ACKNOWLEDGEMENTS = 'GET /api/v1/announcements/:id/acknowledgements';
const END = 'POST /api/v1/announcements/:id/end';
const UNPUBLISH = 'DELETE /api/v1/announcements/:id';

const people = colleagues(5);
const entry = (n: number, acknowledgedAt: string | null): AcknowledgementEntry => ({
  user: people[n]!,
  acknowledgedAt
});

function renderReport(announcement: Announcement, routes: MockRoutes = {}) {
  return renderApp(`/announcements/${announcement.id}`, {
    routes: {
      [GET]: () => json(announcement),
      [ACKNOWLEDGEMENTS]: ({url}) =>
        url.searchParams.get('status') === 'acknowledged'
          ? json(acknowledgementsPageFixture([entry(0, '2026-12-30T11:00:00Z')], {total: 12}))
          : json(acknowledgementsPageFixture([entry(1, null), entry(2, null)], {total: 28})),
      'GET /api/v1/announcements': () =>
        json({items: [], nextCursor: null, viewerCanPublish: true}),
      ...routes
    }
  });
}

const heading = () => screen.findByRole('heading', {level: 1, name: 'Announcement number 1'});

// The class the style macro gives the readable measure (`measure()` in ui/layout.ts, 72ch),
// leaving out its per-style marker class.
const MEASURE = style({...measure()})
  .split(/\s+/)
  .find(name => name !== '' && !name.startsWith('-macro'))!;

/** What the page reports in `data-page-width`: `full` when it takes the whole width. */
const pageWidth = () =>
  document.querySelector<HTMLElement>('[data-page-width]')?.dataset.pageWidth;

describe('an announcement’s report', () => {
  it('says how many of its audience have acknowledged it', async () => {
    renderReport(authorsAnnouncementFixture(1));

    await heading();
    const meter = screen.getByRole('meter', {name: 'Acknowledged'});
    expect(meter.getAttribute('aria-valuenow')).toBe('12');
    expect(meter.getAttribute('aria-valuemax')).toBe('40');
    expect(meter.getAttribute('aria-valuetext')).toBe('12 of 40');
    expect(screen.getByText('Live')).toBeDefined();
    expect(screen.getByRole('link', {name: 'Open the post'}).getAttribute('href')).toBe(
      `/posts/${postId(1)}`
    );
    expect(screen.getByRole('link', {name: 'All announcements'}).getAttribute('href')).toBe(
      '/admin/announcements'
    );
    await waitFor(() => expect(document.title).toBe('Announcement number 1 · Northwind'));
  });

  it('lists who has acknowledged it, with when, and who hasn’t', async () => {
    const {user, api} = renderReport(authorsAnnouncementFixture(1));
    await heading();

    const acknowledged = await screen.findByRole('list', {
      name: 'People who have acknowledged it'
    });
    const [first] = within(acknowledged).getAllByRole('listitem');
    expect(within(first!).getByRole('link', {name: people[0]!.displayName})).toBeDefined();
    const time = first!.querySelector('time');
    expect(time?.dateTime).toBe('2026-12-30T11:00:00Z');
    expect(time?.textContent).toBe(formatDateTime('2026-12-30T11:00:00Z'));

    await user.click(screen.getByRole('tab', {name: 'Not yet (28)'}));

    const waiting = await screen.findByRole('list', {
      name: 'People who haven’t acknowledged it yet'
    });
    expect(within(waiting).getAllByRole('listitem').map(item => item.textContent)).toEqual([
      expect.stringContaining(people[1]!.displayName),
      expect.stringContaining(people[2]!.displayName)
    ]);
    expect(
      api.calls(ACKNOWLEDGEMENTS).map(request => request.url.searchParams.get('status'))
    ).toEqual(['acknowledged', 'pending']);
    expect(screen.getByRole('tab', {name: 'Acknowledged (12)'})).toBeDefined();
  });

  it('shows more people a page at a time, moving focus to the first new one', async () => {
    const {user, api} = renderReport(authorsAnnouncementFixture(1), {
      [ACKNOWLEDGEMENTS]: ({url}) =>
        url.searchParams.get('cursor') === 'next'
          ? json(acknowledgementsPageFixture([entry(3, '2026-12-30T10:00:00Z')], {total: 2}))
          : json(
              acknowledgementsPageFixture([entry(0, '2026-12-30T11:00:00Z')], {
                total: 2,
                nextCursor: 'next'
              })
            )
    });
    await heading();
    const list = await screen.findByRole('list', {name: 'People who have acknowledged it'});

    await user.click(screen.getByRole('button', {name: 'Show more'}));

    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(2));
    expect(api.calls(ACKNOWLEDGEMENTS).at(-1)?.url.searchParams.get('cursor')).toBe('next');
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(list).getByRole('link', {name: people[3]!.displayName})
      )
    );
    expect(screen.queryByRole('button', {name: 'Show more'})).toBeNull();
  });

  it('counts dismissals for announcements that don’t ask to be acknowledged', async () => {
    const {user} = renderReport(authorsAnnouncementFixture(1, {requiresAcknowledgement: false}));
    await heading();

    expect(screen.getByRole('meter', {name: 'Dismissed'})).toBeDefined();
    expect(await screen.findByRole('list', {name: 'People who have dismissed it'})).toBeDefined();
    await user.click(screen.getByRole('tab', {name: 'Not yet (28)'}));
    expect(
      await screen.findByRole('list', {name: 'People who haven’t dismissed it yet'})
    ).toBeDefined();
  });

  it('ends the announcement after asking, and keeps the report', async () => {
    const ended = authorsAnnouncementFixture(1, {
      endedAt: '2027-01-01T09:00:00Z',
      viewer: {canEnd: false}
    });
    const {user, api} = renderReport(authorsAnnouncementFixture(1), {[END]: () => json(ended)});
    await heading();

    await user.click(screen.getByRole('button', {name: 'End announcement…'}));
    const dialog = await screen.findByRole('alertdialog', {name: 'End this announcement?'});
    await user.click(within(dialog).getByRole('button', {name: 'End announcement'}));

    expect(await screen.findByText('Announcement ended.')).toBeDefined();
    expect(api.calls(END).map(request => request.params.id)).toEqual([announcementId(1)]);
    expect(screen.queryByRole('button', {name: 'End announcement…'})).toBeNull();
    expect(screen.getByText(`Ended ${formatDateTime('2027-01-01T09:00:00Z')}`)).toBeDefined();
    expect(screen.getByRole('meter', {name: 'Acknowledged'})).toBeDefined();
    // The button went: focus goes to the page's heading.
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('heading', {level: 1}))
    );
  });

  it('unpublishes it after asking, and goes to the list of announcements', async () => {
    const {user, api, router} = renderReport(authorsAnnouncementFixture(1), {
      [UNPUBLISH]: () => noContent()
    });
    await heading();

    await user.click(screen.getByRole('button', {name: 'Unpublish…'}));
    const dialog = await screen.findByRole('alertdialog', {name: 'Unpublish this announcement?'});
    await user.click(within(dialog).getByRole('button', {name: 'Unpublish'}));

    await waitFor(() => expect(router.state.location.pathname).toBe('/admin/announcements'));
    expect(await screen.findByText('Announcement unpublished.')).toBeDefined();
    expect(api.calls(UNPUBLISH)).toHaveLength(1);
  });

  it('says why ending failed', async () => {
    const {user} = renderReport(authorsAnnouncementFixture(1), {
      [END]: () => problem(404, 'not_found')
    });
    await heading();

    await user.click(screen.getByRole('button', {name: 'End announcement…'}));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'End announcement'})
    );

    expect(
      await screen.findByText(
        'The announcement wasn’t ended. It may have been unpublished, or its post deleted.'
      )
    ).toBeDefined();
  });

  it('offers only what the server allows', async () => {
    renderReport(
      authorsAnnouncementFixture(1, {viewer: {canEnd: false, canUnpublish: false}})
    );
    await heading();

    expect(screen.queryByRole('button', {name: 'End announcement…'})).toBeNull();
    expect(screen.queryByRole('button', {name: 'Unpublish…'})).toBeNull();
  });

  it('tells readers who can’t see the report who can, and links to the post', async () => {
    const {api} = renderReport(announcementFixture(1));
    await heading();

    expect(
      screen.getByText(
        'Only its author and your organisation’s owners and admins can see who has acknowledged it.'
      )
    ).toBeDefined();
    expect(screen.queryByRole('meter')).toBeNull();
    expect(screen.getByRole('link', {name: 'Open the post'})).toBeDefined();
    // The list of announcements is in Admin, for owners and admins.
    expect(screen.queryByRole('link', {name: 'All announcements'})).toBeNull();
    expect(api.calls(ACKNOWLEDGEMENTS)).toHaveLength(0);
  });

  it('takes the whole width, with who has acknowledged it across it', async () => {
    renderReport(authorsAnnouncementFixture(1));
    await heading();

    expect(pageWidth()).toBe('full');
    // Who published it where, and when, at a readable length; the meter keeps its own width.
    expect(screen.getByText(/^Published by /).parentElement?.classList).toContain(MEASURE);
    expect(await screen.findByRole('tab', {name: /^Acknowledged/})).toBeDefined();
  });

  it('keeps its sentence for readers who can’t see the report at a readable length', async () => {
    renderReport(announcementFixture(1));
    await heading();

    expect(pageWidth()).toBe('full');
    expect(
      screen.getByText(
        'Only its author and your organisation’s owners and admins can see who has acknowledged it.'
      ).classList
    ).toContain(MEASURE);
  });

  it('explains an announcement that’s gone', async () => {
    renderApp(`/announcements/${announcementId(9)}`, {
      user: member,
      routes: {[GET]: () => problem(404, 'not_found')}
    });

    expect(
      await screen.findByRole('heading', {level: 1, name: 'This announcement isn’t available'})
    ).toBeDefined();
    expect(screen.getByText('It may have been unpublished, or its post deleted.')).toBeDefined();
    expect(screen.getByRole('link', {name: 'Go to Home'}).getAttribute('href')).toBe('/');
  });
});
