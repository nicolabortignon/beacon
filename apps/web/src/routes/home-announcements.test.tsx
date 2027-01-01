import type {Announcement} from '@beacon/core';
import {focusManager} from '@tanstack/react-query';
import {act, screen, waitFor, within} from '@testing-library/react';
import {afterEach, describe, expect, it} from 'vitest';
import {lastAnnouncement} from '../test/announcements';
import {announcementFixture, pendingFixture} from '../test/announcementFixtures';
import {admin, member, postFixture, postId} from '../test/fixtures';
import {json, type MockRoutes, noContent, problem} from '../test/mockApi';
import {renderApp} from '../test/renderApp';

const PENDING = 'GET /api/v1/announcements/pending';
const ACKNOWLEDGE = 'POST /api/v1/announcements/:id/acknowledge';

/**
 * The home page for a member (an admin with `viewerCanPublish`), with one post in the feed and
 * `announcements` pending until acknowledged.
 */
function renderHome(
  announcements: Announcement[],
  {routes = {}, viewerCanPublish = false}: {routes?: MockRoutes; viewerCanPublish?: boolean} = {}
) {
  let pending = announcements;
  return renderApp('/', {
    user: viewerCanPublish ? admin : member,
    routes: {
      'GET /api/v1/feed': () => json({items: [postFixture(1)], nextCursor: null, seenPostId: null}),
      'POST /api/v1/feed/seen': () => noContent(),
      [PENDING]: () => json(pendingFixture(pending, viewerCanPublish)),
      [ACKNOWLEDGE]: ({params}) => {
        const acknowledged = pending.find(item => item.id === params.id);
        pending = pending.filter(item => item.id !== params.id);
        return acknowledged
          ? json({
              ...acknowledged,
              viewer: {...acknowledged.viewer, acknowledgedAt: '2027-01-01T10:00:00Z'}
            })
          : problem(404, 'not_found');
      },
      ...routes
    }
  });
}

const strip = () => screen.findByRole('region', {name: 'Announcements'});
const bannerTitles = (region: HTMLElement) =>
  within(region)
    .getAllByRole('article')
    .map(article => within(article).getByRole('heading', {level: 2}).textContent);

/** Resolves when `release` is called: a request still on its way. */
function held() {
  let release: () => void = () => {};
  const until = new Promise<void>(resolve => {
    release = resolve;
  });
  return {until, release};
}

afterEach(() => {
  focusManager.setFocused(undefined);
});

describe('announcements on the home feed', () => {
  it('pins the reader’s pending announcements above the feed, newest first', async () => {
    renderHome([announcementFixture(3), announcementFixture(2)]);

    const region = await strip();
    expect(bannerTitles(region)).toEqual(['Announcement number 3', 'Announcement number 2']);
    const first = within(region).getAllByRole('article')[0]!;
    expect(first.textContent).toContain('Maya Lindqvist');
    expect(first.textContent).toContain('Everyone');
    expect(first.textContent).toContain('What announcement 3 says.');
    // Before the composer and the feed.
    const feed = await screen.findByRole('feed', {name: 'Home feed'});
    expect(region.compareDocumentPosition(feed) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows nothing when none are pending', async () => {
    const {api} = renderHome([]);

    await screen.findByRole('feed', {name: 'Home feed'});
    await waitFor(() => expect(api.calls(PENDING)).toHaveLength(1));
    expect(screen.queryByRole('region', {name: 'Announcements'})).toBeNull();
  });

  it('opens the announcement’s post from its title', async () => {
    const {user, router} = renderHome([announcementFixture(3)], {
      routes: {
        'GET /api/v1/posts/:id': () => json(postFixture(3)),
        'GET /api/v1/posts/:id/comments': () => json({items: [], nextCursor: null})
      }
    });

    await user.click(within(await strip()).getByRole('link', {name: 'Announcement number 3'}));

    await waitFor(() => expect(router.state.location.pathname).toBe(`/posts/${postId(3)}`));
  });

  it('removes an acknowledged announcement at once, and moves focus to the next', async () => {
    const answer = held();
    let pending = [announcementFixture(3), announcementFixture(2)];
    const {api, user} = renderHome([], {
      routes: {
        [PENDING]: () => json(pendingFixture(pending)),
        [ACKNOWLEDGE]: async () => {
          await answer.until;
          pending = [announcementFixture(2)];
          return json(
            announcementFixture(3, {viewer: {acknowledgedAt: '2027-01-01T10:00:00Z'}})
          );
        }
      }
    });
    const region = await strip();
    const [first] = within(region).getAllByRole('article');

    await user.click(within(first!).getByRole('button', {name: 'Acknowledge'}));

    // Gone before the server answers.
    await waitFor(() => expect(bannerTitles(region)).toEqual(['Announcement number 2']));
    expect(api.calls(ACKNOWLEDGE).map(request => request.params.id)).toEqual([
      announcementFixture(3).id
    ]);
    await waitFor(() => expect(lastAnnouncement()).toBe('Announcement acknowledged'));
    expect(document.activeElement).toBe(within(region).getAllByRole('article')[0]);

    answer.release();
    // Still gone once the pending list is checked again.
    await waitFor(() => expect(api.calls(PENDING).length).toBeGreaterThan(1));
    expect(bannerTitles(region)).toEqual(['Announcement number 2']);
  });

  it('dismisses announcements that don’t ask to be acknowledged', async () => {
    const {api, user} = renderHome([announcementFixture(3, {requiresAcknowledgement: false})]);

    await user.click(within(await strip()).getByRole('button', {name: 'Dismiss'}));

    await waitFor(() => expect(screen.queryByRole('region', {name: 'Announcements'})).toBeNull());
    expect(api.calls(ACKNOWLEDGE)).toHaveLength(1);
    await waitFor(() => expect(lastAnnouncement()).toBe('Announcement dismissed'));
    expect(document.activeElement).toBe(screen.getByRole('heading', {level: 1, name: 'Home'}));
  });

  it('puts the announcement back and says so when acknowledging fails', async () => {
    const {user} = renderHome([announcementFixture(3), announcementFixture(2)], {
      routes: {[ACKNOWLEDGE]: () => new Response(null, {status: 503})}
    });
    const region = await strip();

    await user.click(within(region).getAllByRole('button', {name: 'Acknowledge'})[1]!);

    expect(
      await screen.findByText(
        'The announcement wasn’t acknowledged. Beacon ran into a problem. Try again in a moment.'
      )
    ).toBeDefined();
    await waitFor(() =>
      expect(bannerTitles(region)).toEqual(['Announcement number 3', 'Announcement number 2'])
    );
  });

  it('leaves out an announcement that ended meanwhile, without an error', async () => {
    let ended = false;
    const {user} = renderHome([], {
      routes: {
        [PENDING]: () => json(pendingFixture(ended ? [] : [announcementFixture(3)])),
        [ACKNOWLEDGE]: () => {
          ended = true;
          return problem(409, 'announcement_ended');
        }
      }
    });

    await user.click(within(await strip()).getByRole('button', {name: 'Acknowledge'}));

    await waitFor(() => expect(screen.queryByRole('region', {name: 'Announcements'})).toBeNull());
    expect(screen.queryByText(/wasn’t acknowledged/)).toBeNull();
  });

  it('checks again when the window regains focus', async () => {
    let pending = [announcementFixture(2)];
    const {api} = renderHome([], {routes: {[PENDING]: () => json(pendingFixture(pending))}});
    const region = await strip();
    const before = api.calls(PENDING).length;
    pending = [announcementFixture(3), announcementFixture(2)];

    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });

    await waitFor(() =>
      expect(bannerTitles(region)).toEqual(['Announcement number 3', 'Announcement number 2'])
    );
    expect(api.calls(PENDING).length).toBeGreaterThan(before);
    // New arrivals aren't the reader's doing: nothing is said about them.
    expect(lastAnnouncement() ?? '').toBe('');
  });

  it('has no button on the reader’s own announcements', async () => {
    renderHome([announcementFixture(3, {viewer: {canAcknowledge: false}})]);

    const region = await strip();
    expect(within(region).queryByRole('button')).toBeNull();
  });

  it('links owners and admins to the list of announcements', async () => {
    renderHome([], {viewerCanPublish: true});

    const link = await screen.findByRole('link', {name: 'Announcements'});
    expect(link.getAttribute('href')).toBe('/announcements');
  });

  it('has no such link for anyone else', async () => {
    const {api} = renderHome([]);

    await waitFor(() => expect(api.calls(PENDING)).toHaveLength(1));
    await screen.findByRole('feed', {name: 'Home feed'});
    expect(screen.queryByRole('link', {name: 'Announcements'})).toBeNull();
  });
});
