import type {AnnouncementPage, Conversation, GroupSummary} from '@beacon/core';
import {screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {announcementFixture, pendingFixture} from '../test/announcementFixtures';
import {conversationsPageFixture, directFixture, groupChatFixture} from '../test/chatFixtures';
import {
  design,
  everyone,
  groupFixture,
  groupSummaryOf,
  leadership,
  postId
} from '../test/fixtures';
import {json, type MockRoutes, problem} from '../test/mockApi';
import {renderComponent} from '../test/renderComponent';
import {FeedAside} from './FeedAside';

const LATEST = 'GET /api/v1/announcements';
const PENDING = 'GET /api/v1/announcements/pending';
const GROUPS = 'GET /api/v1/groups';
const CONVERSATIONS = 'GET /api/v1/conversations';

function announcementPage(items: AnnouncementPage['items']): AnnouncementPage {
  return {items, nextCursor: null, viewerCanPublish: false};
}

const groupsPage = (items: GroupSummary[]) => json({items, nextCursor: null});

/**
 * A reader with one announcement, two groups and one conversation, unless `routes` say otherwise;
 * beside Home's pinned announcements with `isBesidePinned`.
 */
function renderAside(routes: MockRoutes = {}, isBesidePinned = false) {
  return renderComponent(<FeedAside besidePinnedAnnouncements={isBesidePinned} />, {
    routes: {
      [LATEST]: () => json(announcementPage([announcementFixture(1)])),
      [GROUPS]: () => groupsPage([groupSummaryOf(everyone), groupSummaryOf(design)]),
      [CONVERSATIONS]: () => json(conversationsPageFixture([directFixture()])),
      ...routes
    }
  });
}

/** The panel under the level-2 heading `name`: the heading's section. */
async function panel(name: string): Promise<HTMLElement> {
  const heading = await screen.findByRole('heading', {level: 2, name});
  return heading.closest('section')!;
}

/** Waits until every panel has loaded: no list shows its spinner. */
async function loaded() {
  await waitFor(() => expect(screen.queryAllByRole('progressbar')).toHaveLength(0));
}

describe('Announcements', () => {
  it('lists the three latest announcements, each opening its post', async () => {
    const {api} = renderAside({
      [LATEST]: () =>
        json(
          announcementPage([
            announcementFixture(5),
            announcementFixture(4, {endedAt: '2026-12-31T10:00:00Z'}),
            announcementFixture(3),
            announcementFixture(2)
          ])
        )
    });

    const announcements = await panel('Announcements');
    const list = within(announcements).getByRole('grid', {name: 'Latest announcements'});
    await within(list).findAllByRole('row');
    const rows = within(list).getAllByRole('row');
    expect(rows.map(row => row.getAttribute('aria-label'))).toEqual([
      'Announcement number 5',
      'Announcement number 4',
      'Announcement number 3'
    ]);
    expect(rows[0]?.getAttribute('data-href')).toBe(`/posts/${postId(5)}`);
    // Announcements are all in the company group: who published it says more.
    expect(rows[0]?.textContent).toMatch(/^Announcement number 5Maya Lindqvist · /);
    expect(rows[1]?.textContent).toMatch(/ · Ended$/);
    expect(rows[0]?.textContent).not.toContain('Ended');
    expect(api.calls(LATEST)[0]?.url.searchParams.get('limit')).toBe('6');
  });

  it('leaves out those pinned for the reader above the feed', async () => {
    renderAside(
      {
        [LATEST]: () =>
          json(
            announcementPage([announcementFixture(3), announcementFixture(2), announcementFixture(1)])
          ),
        [PENDING]: () => json(pendingFixture([announcementFixture(3)]))
      },
      true
    );

    const list = within(await panel('Announcements')).getByRole('grid');
    await within(list).findAllByRole('row');
    expect(within(list).getAllByRole('row').map(row => row.getAttribute('aria-label'))).toEqual([
      'Announcement number 2',
      'Announcement number 1'
    ]);
  });

  it('keeps the ones waiting for the reader where nothing pins them (Saved, hashtags)', async () => {
    const {api} = renderAside({
      [LATEST]: () => json(announcementPage([announcementFixture(2), announcementFixture(1)])),
      [PENDING]: () => json(pendingFixture([announcementFixture(2)]))
    });

    const list = within(await panel('Announcements')).getByRole('grid');
    await within(list).findAllByRole('row');
    expect(within(list).getAllByRole('row').map(row => row.getAttribute('aria-label'))).toEqual([
      'Announcement number 2',
      'Announcement number 1'
    ]);
    expect(api.calls(PENDING)).toHaveLength(0);
  });

  it('isn’t there when there’s nothing beyond what’s pinned', async () => {
    renderAside(
      {
        [LATEST]: () => json(announcementPage([announcementFixture(1)])),
        [PENDING]: () => json(pendingFixture([announcementFixture(1)]))
      },
      true
    );

    await panel('Your groups');
    await loaded();
    expect(screen.queryByRole('heading', {name: 'Announcements'})).toBeNull();
  });

  it('explains when they can’t be loaded, and tries again', async () => {
    const {user, api} = renderAside({[LATEST]: () => problem(503, 'busy')});

    const announcements = await panel('Announcements');
    const alert = await within(announcements).findByRole('alert');
    expect(within(alert).getByText('Announcements couldn’t be loaded')).toBeDefined();
    api.on(LATEST, () => json(announcementPage([announcementFixture(1)])));
    await user.click(within(alert).getByRole('button', {name: 'Try again'}));

    expect(
      await within(announcements).findByRole('row', {name: /^Announcement number 1 /})
    ).toBeDefined();
    expect(within(announcements).queryByRole('alert')).toBeNull();
  });
});

describe('Your groups', () => {
  it('lists the six with the latest posts, with privacy and size, then all of them', async () => {
    const groups = [
      groupSummaryOf(everyone),
      ...Array.from({length: 6}, (_, index) =>
        groupSummaryOf(
          groupFixture(10 + index, {lastPostAt: `2026-12-2${index}T09:00:00Z`, memberCount: 2})
        )
      ),
      groupSummaryOf(groupFixture(20, {lastPostAt: null})),
      {...groupSummaryOf(leadership), viewerRole: 'member' as const}
    ];
    renderAside({[GROUPS]: () => groupsPage(groups)});

    const yours = await panel('Your groups');
    const list = within(yours).getByRole('grid', {name: 'Your groups'});
    await within(list).findAllByRole('row');
    const rows = within(list).getAllByRole('row');
    // Everyone and Leadership posted on 30 December, after the others.
    expect(rows.map(row => row.getAttribute('aria-label'))).toEqual([
      'Everyone',
      'Leadership',
      'Group 15',
      'Group 14',
      'Group 13',
      'Group 12'
    ]);
    expect(rows[1]?.textContent).toBe('LeadershipClosed · 5 members');
    expect(rows[2]?.getAttribute('data-href')).toBe(`/groups/${groupFixture(15).id}`);
    expect(within(yours).getByRole('link', {name: 'All your groups'}).getAttribute('href')).toBe(
      '/groups'
    );
  });

  it('points to groups to join when the reader is in none', async () => {
    renderAside({[GROUPS]: () => groupsPage([])});

    const yours = await panel('Your groups');
    expect(await within(yours).findByText('You’re not in any groups yet.')).toBeDefined();
    expect(within(yours).getByRole('link', {name: 'Find groups'}).getAttribute('href')).toBe(
      '/groups'
    );
    expect(within(yours).queryByRole('grid')).toBeNull();
  });

  it('explains when they can’t be loaded, and tries again', async () => {
    const {user, api} = renderAside({[GROUPS]: () => problem(503, 'busy')});

    const yours = await panel('Your groups');
    const alert = await within(yours).findByRole('alert');
    expect(within(alert).getByText('Your groups couldn’t be loaded')).toBeDefined();
    api.on(GROUPS, () => groupsPage([groupSummaryOf(design)]));
    await user.click(within(alert).getByRole('button', {name: 'Try again'}));

    expect(await within(yours).findByRole('row', {name: /^Design /})).toBeDefined();
  });
});

describe('Chats', () => {
  it('lists the five latest conversations with what’s unread, then Chat', async () => {
    const conversations: Conversation[] = [
      groupChatFixture(2, {unreadCount: 3}),
      ...Array.from({length: 5}, (_, index) => directFixture(10 + index))
    ];
    renderAside({[CONVERSATIONS]: () => json(conversationsPageFixture(conversations))});

    const chats = await panel('Chats');
    const list = within(chats).getByRole('grid', {name: 'Chats'});
    await within(list).findAllByRole('row');
    const rows = within(list).getAllByRole('row');
    expect(rows).toHaveLength(5);
    expect(rows[0]?.getAttribute('aria-label')).toMatch(/^Design team, 3 people, 3 unread, /);
    expect(within(chats).getByRole('link', {name: 'Open Chat'}).getAttribute('href')).toBe(
      '/chat'
    );
    expect(within(chats).queryByRole('button', {name: 'New chat'})).toBeNull();
  });

  it('isn’t there when the reader has no conversations', async () => {
    renderAside({[CONVERSATIONS]: () => json(conversationsPageFixture([]))});

    await panel('Your groups');
    await loaded();
    expect(screen.queryByRole('heading', {name: 'Chats'})).toBeNull();
    expect(screen.queryByText('No conversations yet')).toBeNull();
  });

  it('explains when they can’t be loaded, and tries again', async () => {
    const {user, api} = renderAside({[CONVERSATIONS]: () => problem(503, 'busy')});

    const chats = await panel('Chats');
    const alert = await within(chats).findByRole('alert');
    expect(within(alert).getByText('Your conversations couldn’t be loaded')).toBeDefined();
    api.on(CONVERSATIONS, () => json(conversationsPageFixture([directFixture()])));
    await user.click(within(alert).getByRole('button', {name: 'Try again'}));

    expect(await within(chats).findByRole('row', {name: /^Theo Mensah, /})).toBeDefined();
  });
});

describe('the panels', () => {
  it('show that they’re loading, each on its own', async () => {
    const never = () => new Promise<Response>(() => {});
    renderAside({[LATEST]: never, [GROUPS]: never, [CONVERSATIONS]: never});

    for (const name of ['Announcements', 'Your groups', 'Chats']) {
      expect(within(await panel(name)).getByRole('progressbar')).toBeDefined();
    }
  });

  it('are headed sections in a fixed order, adding no landmarks and saying nothing aloud', async () => {
    const {container} = renderAside();

    await within(await panel('Chats')).findAllByRole('row');
    await loaded();
    expect(
      screen.getAllByRole('heading', {level: 2}).map(heading => heading.textContent)
    ).toEqual(['Announcements', 'Your groups', 'Chats']);
    // The pinned strip above the feed is the region named Announcements, and speaks for itself.
    expect(screen.queryByRole('region')).toBeNull();
    expect(container.querySelector('[aria-live], [role="status"], [role="alert"]')).toBeNull();
  });
});
