import type {FeedPage, Post} from '@beacon/core';
import {focusManager} from '@tanstack/react-query';
import {act, fireEvent, screen, waitFor, within} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {LIVE_FALLBACK_POLL_MS} from '../live';
import {FEED_POLL_MS} from '../lib/posts';
import {lastAnnouncement} from '../test/announcements';
import {announcementFixture} from '../test/announcementFixtures';
import {conversationsPageFixture, directFixture} from '../test/chatFixtures';
import {EDITOR_LOADS} from '../test/editorLoads';
import {latestSocket} from '../test/fakeWebSocket';
import {
  design,
  everyone,
  groupFixture,
  groupSummaryOf,
  member,
  owner,
  postFixture,
  postId,
  postsFixture,
  summaryOf
} from '../test/fixtures';
import {watchIntersections} from '../test/intersection';
import {json, type MockRoutes, noContent} from '../test/mockApi';
import {renderApp} from '../test/renderApp';
import {setScreenWidth} from '../test/screenWidth';

function feedPage(
  items: Post[],
  {
    nextCursor = null,
    seenPostId = null
  }: {nextCursor?: string | null; seenPostId?: string | null} = {}
): Response {
  return json({items, nextCursor, seenPostId} satisfies FeedPage);
}

function renderHome(routes: MockRoutes) {
  return renderApp('/', {routes: {'POST /api/v1/feed/seen': () => noContent(), ...routes}});
}

const homeFeed = () => screen.findByRole('feed', {name: 'Home feed'});

/** The notice of new posts at the top of a feed, whatever its count. */
const NEW_POSTS = /new posts?$/;

afterEach(() => {
  focusManager.setFocused(undefined);
});

describe('home feed', () => {
  it('lists posts from the reader’s groups as articles, newest first', async () => {
    const {api} = renderHome({'GET /api/v1/feed': () => feedPage(postsFixture(3, 3))});

    const feed = await homeFeed();
    const articles = within(feed).getAllByRole('article');
    expect(articles.map(article => article.getAttribute('data-post-id'))).toEqual([
      postId(3),
      postId(2),
      postId(1)
    ]);
    expect(articles[0]?.getAttribute('aria-posinset')).toBe('1');
    expect(articles[0]?.getAttribute('aria-setsize')).toBe('3');
    expect(articles[0]?.tabIndex).toBe(0);
    expect(api.calls('GET /api/v1/feed')[0]?.url.search).toBe('?limit=20');
    expect(screen.getByText('You’re all caught up.')).toBeDefined();
    await waitFor(() => expect(document.title).toBe('Home · Northwind'));
  });

  it('says so when the feed is empty, and points to groups', async () => {
    renderHome({'GET /api/v1/feed': () => feedPage([])});

    expect(await screen.findByRole('heading', {name: 'Your feed is empty'})).toBeDefined();
    expect(screen.getByRole('link', {name: 'Find groups'}).getAttribute('href')).toBe('/groups');
  });

  it('explains a failure and tries again', async () => {
    let fail = true;
    renderHome({
      'GET /api/v1/feed': () =>
        fail ? new Response(null, {status: 503}) : feedPage(postsFixture(1, 1))
    });

    expect(await screen.findByRole('heading', {name: 'Posts couldn’t be loaded'})).toBeDefined();
    fail = false;
    await act(async () => screen.getByRole('button', {name: 'Try again'}).click());

    expect(await homeFeed()).toBeDefined();
  });

  it('loads older posts as the end comes into view, with an unknown total', async () => {
    const scrolling = watchIntersections();
    const {api} = renderHome({
      'GET /api/v1/feed': ({url}) =>
        url.searchParams.get('cursor') === 'page-2'
          ? feedPage(postsFixture(2, 20))
          : feedPage(postsFixture(20, 40), {nextCursor: 'page-2'})
    });
    const feed = await homeFeed();
    expect(within(feed).getAllByRole('article')[0]?.getAttribute('aria-setsize')).toBe('-1');

    act(() => scrolling.scrollEverywhere());

    await waitFor(() => expect(within(feed).getAllByRole('article')).toHaveLength(22));
    expect(api.calls('GET /api/v1/feed')[1]?.url.searchParams.get('cursor')).toBe('page-2');
  });

  it('moves between posts with Page Down and Page Up, and leaves with Control+Home', async () => {
    const {user} = renderHome({'GET /api/v1/feed': () => feedPage(postsFixture(3, 3))});
    const articles = within(await homeFeed()).getAllByRole('article');

    act(() => articles[0]!.focus());
    await user.keyboard('{PageDown}');
    expect(document.activeElement).toBe(articles[1]);
    await user.keyboard('{PageDown}');
    expect(document.activeElement).toBe(articles[2]);
    await user.keyboard('{PageUp}');
    expect(document.activeElement).toBe(articles[1]);

    await user.keyboard('{Control>}{Home}{/Control}');
    expect(document.activeElement).not.toBe(document.body);
    expect(articles.some(article => article.contains(document.activeElement))).toBe(false);
  });

  it('leaves those keys to a post being edited', async () => {
    const {user} = renderHome({
      'GET /api/v1/feed': () => feedPage(postsFixture(2, 2, {viewer: {canEdit: true}}))
    });
    const [first] = within(await homeFeed()).getAllByRole('article');

    await user.click(within(first!).getByRole('button', {name: /Actions/}));
    await user.click(await screen.findByRole('menuitem', {name: 'Edit'}));
    const editor = await within(first!).findByRole('textbox', {name: 'Edit post'}, EDITOR_LOADS);
    await waitFor(() => expect(document.activeElement).toBe(editor));

    await user.keyboard('{PageDown}');
    expect(document.activeElement).toBe(editor);
    // user-event can't move a caret through editable content, so the key is sent directly.
    fireEvent.keyDown(editor, {key: 'Home', ctrlKey: true});
    expect(document.activeElement).toBe(editor);
  });

  it('marks where the reader last looked', async () => {
    renderHome({
      'GET /api/v1/feed': () => feedPage(postsFixture(4, 4), {seenPostId: postId(2)})
    });
    const articles = within(await homeFeed()).getAllByRole('article');

    // Above the first post at or below the marker: posts 4 and 3 are new.
    expect(within(articles[2]!).getByText('New since you last looked')).toBeDefined();
    expect(screen.getAllByText('New since you last looked')).toHaveLength(1);
    // Screen readers moving from post to post hear it with the post.
    const description = (articles[2]!.getAttribute('aria-describedby') ?? '')
      .split(' ')
      .map(id => document.getElementById(id)?.textContent)
      .join(' ');
    expect(description).toBe('New since you last looked Post number 2');
  });

  it('draws no divider when nothing is new', async () => {
    renderHome({
      'GET /api/v1/feed': () => feedPage(postsFixture(3, 3), {seenPostId: postId(3)})
    });
    await homeFeed();

    expect(screen.queryByText('New since you last looked')).toBeNull();
  });

  it('doesn’t count the reader’s own posts as new, even after a reload', async () => {
    const mine = postsFixture(2, 4, {author: summaryOf(owner)});
    renderHome({
      'GET /api/v1/feed': () =>
        feedPage([...mine, ...postsFixture(2, 2)], {seenPostId: postId(2)})
    });
    await homeFeed();

    expect(screen.queryByText('New since you last looked')).toBeNull();
  });

  it('doesn’t offer the reader’s own new posts as new ones', async () => {
    let withMine = false;
    const {api} = renderHome({
      'GET /api/v1/feed': () =>
        feedPage(
          withMine
            ? [postFixture(4, {author: summaryOf(owner)}), ...postsFixture(3, 3)]
            : postsFixture(3, 3),
          {seenPostId: postId(3)}
        )
    });
    await homeFeed();
    withMine = true;

    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });

    await waitFor(() => expect(api.calls('GET /api/v1/feed')).toHaveLength(2));
    await act(async () => {});
    expect(screen.queryByRole('button', {name: NEW_POSTS})).toBeNull();
  });

  it('moves the marker to the newest post once it has been shown', async () => {
    const scrolling = watchIntersections();
    const {api} = renderHome({
      'GET /api/v1/feed': () => feedPage(postsFixture(3, 3), {seenPostId: postId(1)})
    });
    const [newest] = within(await homeFeed()).getAllByRole('article');
    expect(api.calls('POST /api/v1/feed/seen')).toHaveLength(0);

    act(() => scrolling.scrollIntoView(newest!));

    await waitFor(() => expect(api.calls('POST /api/v1/feed/seen')).toHaveLength(1));
    expect(api.calls('POST /api/v1/feed/seen')[0]?.body).toEqual({postId: postId(3)});
    act(() => scrolling.scrollIntoView(newest!));
    expect(api.calls('POST /api/v1/feed/seen')).toHaveLength(1);
  });

  it('leaves the marker alone when the newest post was already seen', async () => {
    const scrolling = watchIntersections();
    const {api} = renderHome({
      'GET /api/v1/feed': () => feedPage(postsFixture(3, 3), {seenPostId: postId(3)})
    });
    const [newest] = within(await homeFeed()).getAllByRole('article');

    act(() => scrolling.scrollIntoView(newest!));

    expect(api.calls('POST /api/v1/feed/seen')).toHaveLength(0);
  });

  it('offers new posts when the window regains focus, without moving the feed', async () => {
    let newest = 3;
    const {user} = renderHome({
      'GET /api/v1/feed': () => feedPage(postsFixture(3, newest), {seenPostId: postId(3)})
    });
    const feed = await homeFeed();
    newest = 5;

    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });

    const button = await screen.findByRole('button', {name: '2 new posts'});
    await waitFor(() => expect(lastAnnouncement()).toBe('2 new posts are available.'));
    expect(within(feed).getAllByRole('article')[0]?.getAttribute('data-post-id')).toBe(postId(3));

    await user.click(button);

    await waitFor(() =>
      expect(within(feed).getAllByRole('article')[0]?.getAttribute('data-post-id')).toBe(
        postId(5)
      )
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(within(feed).getAllByRole('article')[0])
    );
    expect(screen.queryByRole('button', {name: NEW_POSTS})).toBeNull();
    expect(within(feed).getAllByRole('article')[2]?.textContent).toContain(
      'New since you last looked'
    );
  });

  it('checks for new posts every five minutes while the realtime stream is live', async () => {
    vi.useFakeTimers({shouldAdvanceTime: true});
    try {
      const {api} = renderHome({'GET /api/v1/feed': () => feedPage(postsFixture(3, 3))});
      await homeFeed();
      latestSocket().ready();
      const checks = () => api.calls('GET /api/v1/feed').length;
      const before = checks();
      const stayLive = async (ms: number) => {
        for (let left = ms; left > 0; left -= 20_000) {
          await act(() => vi.advanceTimersByTimeAsync(Math.min(left, 20_000)));
          latestSocket().send('heartbeat', {});
        }
      };

      await stayLive(FEED_POLL_MS);
      expect(checks()).toBe(before);
      await stayLive(LIVE_FALLBACK_POLL_MS - FEED_POLL_MS);
      await waitFor(() => expect(checks()).toBe(before + 1));
    } finally {
      vi.useRealTimers();
    }
  });

  it('moves focus to the next post after deleting one', async () => {
    const posts = postsFixture(3, 3, {viewer: {canDelete: true}});
    const {user} = renderHome({
      'GET /api/v1/feed': () => feedPage(posts),
      'DELETE /api/v1/posts/:id': () => noContent()
    });
    const feed = await homeFeed();
    const second = within(feed).getAllByRole('article')[1]!;

    await user.click(within(second).getByRole('button', {name: /Actions/}));
    await user.click(await screen.findByRole('menuitem', {name: 'Delete…'}));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Delete'})
    );

    await waitFor(() => expect(within(feed).getAllByRole('article')).toHaveLength(2));
    await waitFor(() =>
      expect(document.activeElement?.getAttribute('data-post-id')).toBe(postId(1))
    );
    // The background check still has the deleted post; it isn't a new one.
    expect(screen.queryByRole('button', {name: NEW_POSTS})).toBeNull();
  });

  it('shows a post’s group and links to it', async () => {
    renderHome({'GET /api/v1/feed': () => feedPage([postFixture(1)])});

    const [article] = within(await homeFeed()).getAllByRole('article');
    expect(within(article!).getByRole('link', {name: 'Design'})).toBeDefined();
  });
  it('offers to post in the groups the reader can post in', async () => {
    const leadership = groupFixture(3, {name: 'Leadership', privacy: 'closed'});
    const archived = groupFixture(4, {name: 'Old projects', archivedAt: '2026-12-01T09:00:00Z'});
    const groups = [everyone, design, leadership, archived];
    const {api, user} = renderHome({
      'GET /api/v1/groups': () => json({items: groups.map(groupSummaryOf), nextCursor: null}),
      'GET /api/v1/groups/:id': ({params}) => json(groups.find(group => group.id === params.id))
    });

    await user.click(await screen.findByRole('button', {name: /Post in/}));

    const options = within(await screen.findByRole('listbox')).getAllByRole('option');
    expect(options.map(option => option.textContent)).toEqual(['Design', 'Leadership']);
    // The group list says where the reader can post: no group is asked about.
    expect(api.calls('GET /api/v1/groups/:id')).toHaveLength(0);
  });

  it('has no composer for readers who can’t post anywhere', async () => {
    const {api} = renderHome({
      'GET /api/v1/groups': () => json({items: [groupSummaryOf(everyone)], nextCursor: null})
    });

    await screen.findByRole('heading', {name: 'Your feed is empty'});
    await waitFor(() => expect(api.calls('GET /api/v1/groups')).toHaveLength(1));
    await act(async () => {});
    expect(screen.queryByRole('status', {name: 'Loading the editor'})).toBeNull();
    expect(screen.queryByRole('textbox', {name: 'Write a post'})).toBeNull();
  });

  it('shows a new post at the top of the feed at once', async () => {
    let answer: (response: Response) => void = () => {};
    const {api, user} = renderHome({
      'GET /api/v1/feed': () => feedPage(postsFixture(2, 2)),
      'GET /api/v1/groups': () => json({items: [groupSummaryOf(design)], nextCursor: null}),
      'GET /api/v1/groups/:id': () => json(design),
      'POST /api/v1/groups/:id/posts': () =>
        new Promise<Response>(resolve => {
          answer = resolve;
        })
    });
    const feed = await homeFeed();

    await user.click(await screen.findByRole('textbox', {name: 'Write a post'}, EDITOR_LOADS));
    await user.keyboard('Launch day!{Control>}{Enter}{/Control}');

    await waitFor(() => expect(within(feed).getAllByRole('article')).toHaveLength(3));
    const [pending] = within(feed).getAllByRole('article');
    expect(pending?.getAttribute('aria-busy')).toBe('true');
    expect(within(pending!).getByText('Posting…')).toBeDefined();
    expect(within(pending!).getByText('Launch day!')).toBeDefined();

    await waitFor(() => expect(api.calls('POST /api/v1/groups/:id/posts')).toHaveLength(1));
    answer(json(postFixture(3, {body: 'Launch day!', author: summaryOf(owner)}), {status: 201}));
    await waitFor(() =>
      expect(within(feed).getAllByRole('article')[0]?.getAttribute('data-post-id')).toBe(postId(3))
    );
    expect(within(feed).getAllByRole('article')).toHaveLength(3);
  });
});

describe('home feed, beside it', () => {
  const SIDE = 'Announcements, groups and chats';

  /** The reader's groups, an announcement they've acknowledged and a conversation. */
  const sideRoutes: MockRoutes = {
    'GET /api/v1/feed': () => feedPage(postsFixture(2, 2)),
    'GET /api/v1/groups': () =>
      json({items: [groupSummaryOf(everyone), groupSummaryOf(design)], nextCursor: null}),
    'GET /api/v1/announcements': () =>
      json({items: [announcementFixture(1)], nextCursor: null, viewerCanPublish: false}),
    'GET /api/v1/conversations': () => json(conversationsPageFixture([directFixture()]))
  };

  /** Whether `first` comes before `second` in the document, as reading and focus order go. */
  const comesBefore = (first: Node, second: Node) =>
    Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);

  it('shows announcements, the reader’s groups and chats after the feed from 1280px', async () => {
    setScreenWidth(1280);
    renderHome(sideRoutes);

    const feed = await homeFeed();
    const side = await screen.findByRole('region', {name: SIDE});
    expect(document.querySelector('[data-page-width]')?.getAttribute('data-page-width')).toBe(
      'columns'
    );
    expect(comesBefore(feed, side)).toBe(true);
    expect(await within(side).findByRole('row', {name: /^Announcement number 1 /})).toBeDefined();
    expect(await within(side).findByRole('row', {name: /^Design /})).toBeDefined();
    expect(await within(side).findByRole('row', {name: /^Theo Mensah, /})).toBeDefined();
    expect(
      within(side)
        .getAllByRole('heading', {level: 2})
        .map(heading => heading.textContent)
    ).toEqual(['Announcements', 'Your groups', 'Chats']);
    // One h1, the page's, and the composer still above the feed.
    expect(screen.getAllByRole('heading', {level: 1}).map(heading => heading.textContent)).toEqual(
      ['Home']
    );
  });

  it('leaves the side column out below 1280px, asking for none of it', async () => {
    const {api} = renderHome(sideRoutes);

    await homeFeed();
    await waitFor(() => expect(api.calls('GET /api/v1/groups')).toHaveLength(1));
    expect(document.querySelector('[data-page-width]')?.getAttribute('data-page-width')).toBe(
      'columns'
    );
    expect(screen.queryByRole('region', {name: SIDE})).toBeNull();
    expect(api.calls('GET /api/v1/announcements')).toHaveLength(0);
    expect(api.calls('GET /api/v1/conversations')).toHaveLength(0);
  });

  it('takes Control+End from the feed into the side column', async () => {
    setScreenWidth(1280);
    const {user} = renderHome(sideRoutes);
    const [first] = within(await homeFeed()).getAllByRole('article');
    const side = await screen.findByRole('region', {name: SIDE});
    await within(side).findByRole('row', {name: /^Announcement number 1 /});

    act(() => first!.focus());
    await user.keyboard('{Control>}{End}{/Control}');

    expect(side.contains(document.activeElement)).toBe(true);
  });
});

describe('home feed, live', () => {
  // Tabs wait a random part of two seconds before checking for new posts, so that everyone's
  // don't ask at once (live/routing.ts). Here they check at once.
  beforeEach(() => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
  });

  /** The reader is in Design, where the posts are: its posts are for their home feed. */
  const inDesign: MockRoutes = {
    'GET /api/v1/groups': () => json({items: [groupSummaryOf(design)], nextCursor: null})
  };

  /** The home feed with posts up to `newest()`, and the realtime stream live. */
  async function renderLive(newest: () => number) {
    const rendered = renderHome({
      ...inDesign,
      'GET /api/v1/feed': () => feedPage(postsFixture(3, newest()), {seenPostId: postId(3)})
    });
    const feed = await homeFeed();
    latestSocket().ready();
    return {...rendered, feed};
  }

  const created = (n: number, authorId = member.id) =>
    latestSocket().send('post.created', {postId: postId(n), groupId: design.id, authorId});

  it('offers new posts as soon as they’re written, and announces them once', async () => {
    let newest = 3;
    const {feed} = await renderLive(() => newest);

    newest = 4;
    created(4);

    expect(await screen.findByRole('button', {name: '1 new post'})).toBeDefined();
    await waitFor(() => expect(lastAnnouncement()).toBe('1 new post is available.'));
    expect(within(feed).getAllByRole('article')[0]?.getAttribute('data-post-id')).toBe(postId(3));

    newest = 5;
    created(5);

    expect(await screen.findByRole('button', {name: '2 new posts'})).toBeDefined();
    expect(lastAnnouncement()).toBe('1 new post is available.');
    expect(within(feed).getAllByRole('article')[0]?.getAttribute('data-post-id')).toBe(postId(3));
  });

  it('shows the new posts and takes the reader to the first of them', async () => {
    let newest = 3;
    const {feed, user} = await renderLive(() => newest);
    newest = 5;
    created(5);

    await user.click(await screen.findByRole('button', {name: '2 new posts'}));

    await waitFor(() =>
      expect(document.activeElement?.getAttribute('data-post-id')).toBe(postId(5))
    );
    expect(within(feed).getAllByRole('article')).toHaveLength(3);
    expect(screen.queryByRole('button', {name: NEW_POSTS})).toBeNull();
  });

  it('says “20+” when there are more new posts than a page', async () => {
    let newest = 3;
    renderHome({
      ...inDesign,
      'GET /api/v1/feed': () =>
        newest === 3
          ? feedPage(postsFixture(3, 3))
          : feedPage(postsFixture(20, newest), {nextCursor: 'older'})
    });
    await homeFeed();
    latestSocket().ready();

    newest = 40;
    created(40);

    expect(await screen.findByRole('button', {name: '20+ new posts'})).toBeDefined();
    await waitFor(() => expect(lastAnnouncement()).toBe('20 or more new posts are available.'));
  });

  it('keeps counts up to date on the posts it shows, without moving them', async () => {
    const {feed} = await renderLive(() => 3);
    const third = () => within(feed).getAllByRole('article')[0]!;

    latestSocket().send('comment.created', {
      commentId: 'c1',
      postId: postId(3),
      groupId: design.id,
      parentId: null,
      authorId: member.id,
      commentCount: 3
    });
    latestSocket().send('seen.changed', {postId: postId(3), groupId: design.id, seenCount: 4});

    expect(await within(third()).findByRole('button', {name: '3 comments'})).toBeDefined();
    expect(within(third()).getByText('Seen by 4')).toBeDefined();
    expect(third().getAttribute('data-post-id')).toBe(postId(3));
  });

  it('takes away a post someone deleted, and focus goes to the next', async () => {
    const {feed} = await renderLive(() => 3);
    const second = within(feed).getAllByRole('article')[1]!;
    act(() => second.focus());

    latestSocket().send('post.deleted', {postId: postId(2), groupId: design.id});

    await waitFor(() => expect(within(feed).getAllByRole('article')).toHaveLength(2));
    await waitFor(() =>
      expect(document.activeElement?.getAttribute('data-post-id')).toBe(postId(1))
    );
  });
});
