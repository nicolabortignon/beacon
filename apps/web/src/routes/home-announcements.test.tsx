import type {Announcement} from '@beacon/core';
import {focusManager, onlineManager, type QueryClient} from '@tanstack/react-query';
import {act, screen, waitFor, within} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {lastAnnouncement} from '../test/announcements';
import {announcementFixture, pendingFixture} from '../test/announcementFixtures';
import {latestSocket} from '../test/fakeWebSocket';
import {everyone, member, postFixture, postId} from '../test/fixtures';
import {announcementKeys} from '../lib/announcements';
import {json, type MockApi, type MockRoutes, noContent, problem} from '../test/mockApi';
import {renderApp} from '../test/renderApp';
import {setScreenWidth} from '../test/screenWidth';

const PENDING = 'GET /api/v1/announcements/pending';
const ACKNOWLEDGE = 'POST /api/v1/announcements/:id/acknowledge';

interface Server {
  /** Records an acknowledgement, so it's no longer pending, and answers as the server does. */
  acknowledge: (id: string) => Response;
  /** Ends an announcement: it's no longer pending for anyone. */
  end: (id: string) => void;
}

/**
 * The home page for a member, with one post in the feed and `announcements` pending until
 * acknowledged. `checks` holds back the pending list's answers while it's closed, `hold` the
 * answer to an acknowledgement, and `answer` replaces what the server does with one.
 */
function renderHome(
  announcements: Announcement[],
  {
    routes = {},
    checks,
    hold,
    answer = (id, server) => server.acknowledge(id)
  }: {
    routes?: MockRoutes;
    checks?: Gate;
    hold?: (id: string) => Promise<void>;
    answer?: (id: string, server: Server) => Response;
  } = {}
) {
  let pending = announcements;
  const server: Server = {
    acknowledge(id) {
      const acknowledged = pending.find(item => item.id === id);
      pending = pending.filter(item => item.id !== id);
      return acknowledged
        ? json({
            ...acknowledged,
            viewer: {...acknowledged.viewer, acknowledgedAt: '2027-01-01T10:00:00Z'}
          })
        : problem(404, 'not_found');
    },
    end(id) {
      pending = pending.filter(item => item.id !== id);
    }
  };
  return renderApp('/', {
    user: member,
    routes: {
      'GET /api/v1/feed': () => json({items: [postFixture(1)], nextCursor: null, seenPostId: null}),
      'POST /api/v1/feed/seen': () => noContent(),
      // The list as it is when asked, answered once `checks` (if any) lets answers through.
      [PENDING]: async () => {
        const answer = pendingFixture(pending);
        await checks?.passed();
        return json(answer);
      },
      [ACKNOWLEDGE]: async ({params}) => {
        await hold?.(params.id!);
        return answer(params.id!, server);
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

/** Holds answers back while closed; open at first. */
interface Gate {
  close: () => void;
  open: () => void;
  /** Resolves once the gate is open. */
  passed: () => Promise<void>;
}

function gate(): Gate {
  let current: ReturnType<typeof held> | null = null;
  return {
    close: () => {
      current = held();
    },
    open: () => {
      current?.release();
      current = null;
    },
    passed: () => current?.until ?? Promise.resolve()
  };
}

const acknowledgeButton = (banner: HTMLElement) =>
  within(banner).getByRole('button', {name: /^(Acknowledge|Dismiss)/});

/** Whether the pending list is being fetched. */
const isChecking = (queryClient: QueryClient) =>
  queryClient.getQueryState(announcementKeys.pending())?.fetchStatus === 'fetching';

/** Checks the pending list again, as the window regaining focus does, and waits for the answer. */
async function checkAgain(api: MockApi, queryClient: QueryClient) {
  const before = api.calls(PENDING).length;
  act(() => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });
  await waitFor(() => expect(api.calls(PENDING).length).toBeGreaterThan(before));
  await waitFor(() => expect(isChecking(queryClient)).toBe(false));
}

afterEach(() => {
  focusManager.setFocused(undefined);
  onlineManager.setOnline(true);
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

  it('shows progress while acknowledging, then removes it once the server says so', async () => {
    const answer = held();
    const {api, user} = renderHome([announcementFixture(3), announcementFixture(2)], {
      hold: () => answer.until
    });
    const region = await strip();
    const [first] = within(region).getAllByRole('article');

    await user.click(within(first!).getByRole('button', {name: 'Acknowledge'}));

    // Still there, showing progress, until the server answers; nothing is said yet.
    expect(api.calls(ACKNOWLEDGE).map(request => request.params.id)).toEqual([
      announcementFixture(3).id
    ]);
    await waitFor(() =>
      expect(acknowledgeButton(first!).hasAttribute('data-pending')).toBe(true)
    );
    expect(bannerTitles(region)).toEqual(['Announcement number 3', 'Announcement number 2']);
    expect(lastAnnouncement() ?? '').toBe('');

    answer.release();

    await waitFor(() => expect(bannerTitles(region)).toEqual(['Announcement number 2']));
    await waitFor(() => expect(lastAnnouncement()).toBe('Announcement acknowledged'));
    expect(document.activeElement).toBe(within(region).getAllByRole('article')[0]);
    // Still gone once the pending list is checked again.
    await waitFor(() => expect(api.calls(PENDING).length).toBeGreaterThan(1));
    expect(bannerTitles(region)).toEqual(['Announcement number 2']);
  });

  it('keeps it gone when a check of the list lands while it’s being acknowledged', async () => {
    const answer = held();
    const checks = gate();
    const {api, user, queryClient} = renderHome(
      [announcementFixture(3), announcementFixture(2)],
      {checks, hold: () => answer.until}
    );
    const region = await strip();

    await user.click(within(region).getAllByRole('button', {name: 'Acknowledge'})[0]!);
    // A check made meanwhile still has it.
    await checkAgain(api, queryClient);
    expect(bannerTitles(region)).toEqual(['Announcement number 3', 'Announcement number 2']);
    checks.close();

    answer.release();

    // Gone as soon as the server says so, not when the next check comes back.
    await waitFor(() => expect(bannerTitles(region)).toEqual(['Announcement number 2']));
    checks.open();
    await waitFor(() => expect(isChecking(queryClient)).toBe(false));
    expect(bannerTitles(region)).toEqual(['Announcement number 2']);
  });

  it('keeps both gone when a check lands while two are being acknowledged', async () => {
    const answers = new Map([
      [announcementFixture(3).id, held()],
      [announcementFixture(2).id, held()]
    ]);
    const checks = gate();
    const {api, user, queryClient} = renderHome(
      [announcementFixture(3), announcementFixture(2)],
      {checks, hold: id => answers.get(id)!.until}
    );
    const region = await strip();
    const [first, second] = within(region).getAllByRole('button', {name: 'Acknowledge'});

    await user.click(first!);
    await user.click(second!);
    await checkAgain(api, queryClient);
    expect(bannerTitles(region)).toEqual(['Announcement number 3', 'Announcement number 2']);
    checks.close();

    answers.get(announcementFixture(3).id)!.release();
    await waitFor(() => expect(bannerTitles(region)).toEqual(['Announcement number 2']));
    // The check that follows is still on its way when the second answer comes.
    answers.get(announcementFixture(2).id)!.release();

    await waitFor(() => expect(screen.queryByRole('region', {name: 'Announcements'})).toBeNull());
    checks.open();
    await waitFor(() => expect(isChecking(queryClient)).toBe(false));
    expect(screen.queryByRole('region', {name: 'Announcements'})).toBeNull();
  });

  it('dismisses announcements that don’t ask to be acknowledged', async () => {
    const {api, user} = renderHome([announcementFixture(3, {requiresAcknowledgement: false})]);

    await user.click(within(await strip()).getByRole('button', {name: 'Dismiss'}));

    await waitFor(() => expect(screen.queryByRole('region', {name: 'Announcements'})).toBeNull());
    expect(api.calls(ACKNOWLEDGE)).toHaveLength(1);
    await waitFor(() => expect(lastAnnouncement()).toBe('Announcement dismissed'));
    expect(document.activeElement).toBe(screen.getByRole('heading', {level: 1, name: 'Home'}));
  });

  it('keeps the announcement and says so when acknowledging fails', async () => {
    const {user} = renderHome([announcementFixture(3), announcementFixture(2)], {
      routes: {[ACKNOWLEDGE]: () => new Response(null, {status: 503})}
    });
    const region = await strip();
    const second = within(region).getAllByRole('article')[1]!;

    await user.click(acknowledgeButton(second));

    expect(
      await screen.findByText(
        'The announcement wasn’t acknowledged. Beacon ran into a problem. Try again in a moment.'
      )
    ).toBeDefined();
    expect(bannerTitles(region)).toEqual(['Announcement number 3', 'Announcement number 2']);
    await waitFor(() => expect(acknowledgeButton(second).hasAttribute('data-pending')).toBe(false));
    expect(lastAnnouncement() ?? '').toBe('');
  });

  it('fails at once while offline, keeping the announcement', async () => {
    const {api, user} = renderHome([announcementFixture(3)], {
      routes: {
        [ACKNOWLEDGE]: () => {
          throw new TypeError('Failed to fetch');
        }
      }
    });
    const region = await strip();
    onlineManager.setOnline(false);

    await user.click(within(region).getByRole('button', {name: 'Acknowledge'}));

    expect(
      await screen.findByText(
        'The announcement wasn’t acknowledged. Beacon couldn’t be reached. Check your connection and try again.'
      )
    ).toBeDefined();
    expect(api.calls(ACKNOWLEDGE)).toHaveLength(1);
    expect(bannerTitles(region)).toEqual(['Announcement number 3']);
  });

  it('removes an announcement that ended meanwhile at once, without an error', async () => {
    const checks = gate();
    const {user, queryClient} = renderHome([announcementFixture(3)], {
      checks,
      answer: (id, server) => {
        server.end(id);
        return problem(409, 'announcement_ended');
      }
    });
    const region = await strip();
    checks.close();

    await user.click(within(region).getByRole('button', {name: 'Acknowledge'}));

    // Gone before the pending list is checked again.
    await waitFor(() => expect(screen.queryByRole('region', {name: 'Announcements'})).toBeNull());
    expect(screen.queryByText(/wasn’t acknowledged/)).toBeNull();
    checks.open();
    await waitFor(() => expect(isChecking(queryClient)).toBe(false));
    expect(screen.queryByRole('region', {name: 'Announcements'})).toBeNull();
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
});

describe('announcements on a wide home feed', () => {
  it('keeps them pinned at the top of the feed’s column from 1280px, with nothing beside it', async () => {
    setScreenWidth(1920);
    const {api} = renderHome([announcementFixture(3)], {
      routes: {
        'GET /api/v1/announcements': () =>
          json({
            items: [announcementFixture(3), announcementFixture(2)],
            nextCursor: null,
            viewerCanPublish: false
          })
      }
    });

    const region = await strip();
    const feed = await screen.findByRole('feed', {name: 'Home feed'});
    expect(bannerTitles(region)).toEqual(['Announcement number 3']);
    // Above the feed, in the page's one column.
    expect(region.compareDocumentPosition(feed) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const page = document.querySelector<HTMLElement>('[data-page-width]')!;
    expect(page.dataset.pageWidth).toBe('reading');
    const column = [...page.children].find(child => child.contains(feed));
    expect(column?.contains(region)).toBe(true);
    // The strip is the one region named Announcements, and nothing lists the rest beside the feed.
    expect(screen.getAllByRole('region', {name: 'Announcements'})).toHaveLength(1);
    expect(screen.queryByText('Announcement number 2')).toBeNull();
    expect(api.calls('GET /api/v1/announcements')).toHaveLength(0);
  });
});

describe('announcements on the home feed, live', () => {
  // Tabs wait a random part of a few seconds before checking, so that everyone's don't ask at
  // once (live/routing.ts). Here they check at once.
  beforeEach(() => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
  });

  it('pins an announcement as soon as it’s published', async () => {
    let published = [announcementFixture(2)];
    const {api} = renderHome([], {
      routes: {[PENDING]: () => json(pendingFixture(published))}
    });
    await screen.findByRole('feed', {name: 'Home feed'});
    await waitFor(() => expect(api.calls(PENDING)).toHaveLength(1));
    latestSocket().ready();

    published = [announcementFixture(3), announcementFixture(2)];
    latestSocket().send('announcement.published', {
      announcementId: announcementFixture(3).id,
      postId: postId(3),
      groupId: everyone.id
    });

    const region = await strip();
    await waitFor(() =>
      expect(bannerTitles(region)).toEqual(['Announcement number 3', 'Announcement number 2'])
    );
    expect(api.calls(PENDING)).toHaveLength(2);
  });

  it('keeps a banner being acknowledged, with progress, when the stream says it’s done', async () => {
    const answer = held();
    const {api, user} = renderHome([announcementFixture(3), announcementFixture(2)], {
      hold: () => answer.until
    });
    const region = await strip();
    latestSocket().ready();
    const [first] = within(region).getAllByRole('article');
    await user.click(within(first!).getByRole('button', {name: 'Acknowledge'}));
    const checks = api.calls(PENDING).length;

    // This tab's own acknowledgement, heard back from the server before its answer.
    latestSocket().send('announcement.acknowledged', {announcementId: announcementFixture(3).id});
    await act(() => new Promise(resolve => setTimeout(resolve, 20)));

    expect(api.calls(PENDING)).toHaveLength(checks);
    expect(acknowledgeButton(first!).hasAttribute('data-pending')).toBe(true);
    expect(bannerTitles(region)).toEqual(['Announcement number 3', 'Announcement number 2']);

    answer.release();

    await waitFor(() => expect(bannerTitles(region)).toEqual(['Announcement number 2']));
  });
});
