import type {Group, GroupMember, JoinRequest, Post} from '@beacon/core';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {act, screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';
import {EDITOR_LOADS} from '../test/editorLoads';
import {latestSocket} from '../test/fakeWebSocket';
import {
  admin,
  colleagues,
  design,
  everyone,
  groupFixture,
  groupRefOf,
  leadership,
  member,
  owner,
  postFixture,
  postId,
  postsFixture,
  summaryOf,
  viewerAs
} from '../test/fixtures';
import {type FeedData, type FeedPageData, feedKey} from '../lib/posts';
import {json, type MockRoutes, noContent, problem} from '../test/mockApi';
import {renderApp} from '../test/renderApp';
import {setScreenWidth} from '../test/screenWidth';
import {autoColumns, measure} from '../ui/layout' with {type: 'macro'};

function groupRoutes(group: Group, extra: MockRoutes = {}): MockRoutes {
  return {
    'GET /api/v1/groups/:id': () => json(group),
    'GET /api/v1/groups/:id/posts': () => json({pinned: [], items: [], nextCursor: null}),
    ...extra
  };
}

function renderGroup(group: Group, extra: MockRoutes = {}, path = `/groups/${group.id}`) {
  return renderApp(path, {routes: groupRoutes(group, extra)});
}

const groupHeading = (name: string) => screen.findByRole('heading', {level: 1, name});

async function openMoreActions(user: ReturnType<typeof renderApp>['user']) {
  await user.click(await screen.findByRole('button', {name: 'More group actions'}));
  return screen.findByRole('menu');
}

describe('group page', () => {
  it('shows the group’s name, privacy and size, and its posts', async () => {
    const {api} = renderGroup(design, {
      'GET /api/v1/groups/:id/posts': () =>
        json({pinned: [], items: postsFixture(2, 2), nextCursor: null})
    });

    await groupHeading('Design');
    expect(screen.getByText('Open group')).toBeDefined();
    expect(screen.getByText('8 members')).toBeDefined();
    const feed = await screen.findByRole('feed', {name: 'Posts in Design'});
    expect(within(feed).getAllByRole('article')).toHaveLength(2);
    // Inside the group, posts don't repeat its name.
    expect(within(feed).queryByRole('link', {name: 'Design'})).toBeNull();
    expect(api.calls('GET /api/v1/groups/:id/posts')[0]?.url.searchParams.get('limit')).toBe('20');
    await waitFor(() => expect(document.title).toBe('Design · Northwind'));
  });

  it('shows the group’s shape while it loads, then the group', async () => {
    let arrive = () => {};
    const arrived = new Promise<void>(resolve => (arrive = resolve));
    renderGroup(design, {
      'GET /api/v1/groups/:id': async () => {
        await arrived;
        return json(design);
      }
    });

    // The router shows it once the group has taken a second.
    const heading = await screen.findByRole(
      'heading',
      {level: 1, name: 'Loading group…'},
      {timeout: 3000}
    );
    expect(within(heading).getByRole('status').textContent).toBe('Loading group…');
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(screen.queryByRole('tab')).toBeNull();
    expect(document.title).toBe('Group · Northwind');

    arrive();

    await groupHeading('Design');
    expect(screen.getByRole('tab', {name: 'Posts'})).toBeDefined();
    expect(screen.queryByText('Loading group…')).toBeNull();
  });

  it('shows pinned posts first', async () => {
    const pinned = postsFixture(1, 1, {pinned: true});
    renderGroup(design, {
      'GET /api/v1/groups/:id/posts': () =>
        json({pinned, items: postsFixture(2, 3), nextCursor: null})
    });

    const articles = within(await screen.findByRole('feed')).getAllByRole('article');
    expect(articles).toHaveLength(3);
    expect(within(articles[0]!).getByText('Pinned')).toBeDefined();
  });

  it('lets members post, saying who will see the post', async () => {
    const {api, user} = renderGroup(design, {
      'POST /api/v1/groups/:id/posts': ({body}) =>
        json(postFixture(3, {body: (body as {body: string}).body}), {status: 201})
    });

    const box = await screen.findByRole('textbox', {name: 'Write a post'}, EDITOR_LOADS);
    expect(screen.queryByRole('button', {name: /Post in/})).toBeNull();
    expect(screen.getByText('Everyone at Northwind can see this post.')).toBeDefined();
    await user.click(box);
    await user.keyboard('Crit at 3pm{Control>}{Enter}{/Control}');

    const feed = await screen.findByRole('feed', {name: 'Posts in Design'});
    await waitFor(() =>
      expect(within(feed).getAllByRole('article')[0]?.textContent).toContain('Crit at 3pm')
    );
    expect(api.calls('POST /api/v1/groups/:id/posts')[0]?.params.id).toBe(design.id);
  });

  it('has no composer for people who can’t post in the group', async () => {
    renderGroup(everyone);

    await groupHeading('Everyone');
    expect(screen.queryByRole('status', {name: 'Loading the editor'})).toBeNull();
    expect(screen.queryByRole('textbox', {name: 'Write a post'})).toBeNull();
  });

  it('pins a post without offering it as a new one', async () => {
    const posts = postsFixture(3, 3, {viewer: {canPin: true}});
    const {user} = renderGroup(design, {
      'GET /api/v1/groups/:id/posts': () => json({pinned: [], items: posts, nextCursor: null}),
      'POST /api/v1/posts/:id/pin': ({params}) =>
        json({...posts.find(post => post.id === params.id), pinned: true})
    });
    const feed = await screen.findByRole('feed', {name: 'Posts in Design'});

    await user.click(within(within(feed).getAllByRole('article')[1]!).getByRole('button', {
      name: /Actions/
    }));
    await user.click(await screen.findByRole('menuitem', {name: 'Pin'}));

    await waitFor(() =>
      expect(within(feed).getAllByRole('article')[0]?.getAttribute('data-post-id')).toBe(
        posts[1]!.id
      )
    );
    expect(screen.queryByRole('button', {name: /new posts?$/})).toBeNull();
  });

  it('takes the reader to the first new post, past the pinned ones', async () => {
    // Checking for new posts waits a random part of two seconds (live/routing.ts): none here.
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const pinned = postsFixture(1, 1, {pinned: true});
    let newest = 3;
    const {user} = renderGroup(design, {
      'GET /api/v1/groups/:id/posts': () =>
        json({pinned, items: postsFixture(2, newest), nextCursor: null})
    });
    const feed = await screen.findByRole('feed', {name: 'Posts in Design'});
    latestSocket().ready();

    newest = 4;
    const authorId = member.id;
    latestSocket().send('post.created', {postId: postId(4), groupId: design.id, authorId});
    await user.click(await screen.findByRole('button', {name: '1 new post'}));

    await waitFor(() =>
      expect(document.activeElement?.getAttribute('data-post-id')).toBe(postId(4))
    );
    expect(within(feed).getAllByRole('article')[0]?.getAttribute('data-post-id')).toBe(postId(1));
  });

  it('explains a group that doesn’t exist or is secret', async () => {
    renderApp(`/groups/${design.id}`, {
      routes: {'GET /api/v1/groups/:id': () => problem(404, 'not_found')}
    });

    expect(await groupHeading('This group isn’t available')).toBeDefined();
    expect(
      screen.getByText('It may not exist, or it’s a secret group you’re not in.')
    ).toBeDefined();
  });

  it('joins an open group', async () => {
    const outsider = groupFixture(5, {
      name: 'Running club',
      viewerRole: null,
      viewer: viewerAs.outsider
    });
    const joined = {...outsider, viewerRole: 'member' as const, viewer: viewerAs.member};
    let current = outsider;
    const {user, api} = renderApp(`/groups/${outsider.id}`, {
      routes: groupRoutes(outsider, {
        'GET /api/v1/groups/:id': () => json(current),
        'POST /api/v1/groups/:id/join': () => {
          current = joined;
          return json({group: joined, request: null});
        }
      })
    });

    await user.click(await screen.findByRole('button', {name: 'Join group'}));

    expect(await screen.findByText('You joined Running club.')).toBeDefined();
    expect(api.calls('POST /api/v1/groups/:id/join')).toHaveLength(1);
    await waitFor(() => expect(screen.queryByRole('button', {name: 'Join group'})).toBeNull());
  });

  it('asks to join a closed group, and can cancel the request', async () => {
    const request: JoinRequest = {
      id: '0190a5d2-0000-7000-d000-000000000001',
      user: summaryOf(owner),
      createdAt: '2026-12-31T09:00:00Z'
    };
    const pending = {
      ...leadership,
      viewer: {...leadership.viewer, canRequest: false, pendingRequest: true}
    };
    let current: Group = leadership;
    const {user, api} = renderApp(`/groups/${leadership.id}`, {
      // Owners and admins join closed groups without asking.
      user: member,
      routes: groupRoutes(leadership, {
        'GET /api/v1/groups/:id': () => json(current),
        'GET /api/v1/groups/:id/posts': () => problem(403, 'forbidden'),
        'POST /api/v1/groups/:id/join': () => {
          current = pending;
          return json({group: pending, request});
        },
        'DELETE /api/v1/groups/:id/join-request': () => {
          current = leadership;
          return noContent();
        }
      })
    });

    expect(
      await screen.findByRole('heading', {name: 'You need to be a member to see posts in Leadership'})
    ).toBeDefined();
    await user.click(screen.getByRole('button', {name: 'Ask to join'}));

    expect(
      await screen.findByText('Request sent. An admin or moderator of Leadership will review it.')
    ).toBeDefined();
    expect(await screen.findByText('Request sent')).toBeDefined();
    await user.click(screen.getByRole('button', {name: 'Cancel request'}));

    expect(await screen.findByText('Request cancelled.')).toBeDefined();
    expect(api.calls('DELETE /api/v1/groups/:id/join-request')).toHaveLength(1);
    expect(await screen.findByRole('button', {name: 'Ask to join'})).toBeDefined();
  });

  describe('for org owners and admins outside a closed or secret group (Peacock)', () => {
    /** Board as the server shows it to an organisation owner or admin who isn't in it. */
    function boardOutside(
      privacy: 'closed' | 'secret',
      viewer: Partial<Group['viewer']> = {},
      fields: Partial<Omit<Group, 'viewer'>> = {}
    ): Group {
      return groupFixture(9, {
        name: 'Board',
        privacy,
        viewerRole: null,
        ...fields,
        viewer: {...viewerAs.outsider, canJoin: true, canRequest: false, ...viewer}
      });
    }

    /**
     * Routes where the reader reads Board's posts without being in it, as owners and admins do,
     * and joining makes them a member.
     */
    function joinableRoutes(outside: Group): MockRoutes {
      const joined: Group = {
        ...outside,
        viewerRole: 'member',
        memberCount: outside.memberCount + 1,
        viewer: viewerAs.member
      };
      let current = outside;
      return groupRoutes(outside, {
        'GET /api/v1/groups/:id': () => json(current),
        'GET /api/v1/groups/:id/posts': () =>
          json({
            pinned: [],
            items: postsFixture(1, 1, {group: groupRefOf(outside)}),
            nextCursor: null
          }),
        'POST /api/v1/groups/:id/join': () => {
          current = joined;
          return json({group: joined, request: null});
        }
      });
    }

    /** The notice telling an owner or admin they're reading a group they aren't in. */
    const outsiderNotice = async () =>
      (await screen.findByRole('heading', {name: 'You’re not in Board'})).closest<HTMLElement>(
        '[role="alert"]'
      )!;

    /** The header's Join, the page's first: the notice has its own after it. */
    const headerJoin = () => screen.getAllByRole('button', {name: 'Join group'})[0]!;

    it('says they’re reading a secret group as an owner or admin, above its posts', async () => {
      const board = boardOutside('secret');
      renderApp(`/groups/${board.id}`, {user: admin, routes: joinableRoutes(board)});

      const notice = await outsiderNotice();
      expect(notice.textContent).toContain(
        'As an organisation owner or admin you can read it. Join to post, comment, react or ' +
          'vote. Its members will be told.'
      );
      expect(within(notice).getByRole('button', {name: 'Join group'})).toBeDefined();
      const feed = await screen.findByRole('feed', {name: 'Posts in Board'});
      expect(within(feed).getAllByRole('article')).toHaveLength(1);
      expect(notice.compareDocumentPosition(feed) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      // Taking part needs joining: no composer until then.
      expect(screen.queryByRole('textbox', {name: 'Write a post'})).toBeNull();
    });

    it('says so in a closed group too, where nobody is told of their joining', async () => {
      const board = boardOutside('closed');
      renderApp(`/groups/${board.id}`, {routes: joinableRoutes(board)});

      const notice = await outsiderNotice();
      expect(notice.textContent).toContain(
        'As an organisation owner or admin you can read it. Join to post, comment, react or vote.'
      );
      expect(notice.textContent).not.toContain('Its members will be told.');
    });

    it('offers no joining in an archived group, which nobody can join', async () => {
      const board = boardOutside(
        'secret',
        {canJoin: false},
        {archivedAt: '2027-01-01T09:00:00Z'}
      );
      renderApp(`/groups/${board.id}`, {routes: joinableRoutes(board)});

      const notice = await outsiderNotice();
      expect(notice.textContent).toContain('As an organisation owner or admin you can read it.');
      expect(notice.textContent).not.toContain('Join to post');
      expect(within(notice).queryByRole('button')).toBeNull();
      expect(screen.queryByRole('button', {name: 'Join group'})).toBeNull();
    });

    it.each([
      [
        'a member of the organisation outside a closed group',
        member,
        groupFixture(9, {
          name: 'Board',
          privacy: 'closed',
          viewerRole: null,
          viewer: {...viewerAs.outsider, canJoin: false, canRequest: true}
        })
      ],
      [
        'an owner outside an open group',
        owner,
        groupFixture(9, {name: 'Board', viewerRole: null, viewer: viewerAs.outsider})
      ],
      ['an owner in a secret group', owner, groupFixture(9, {name: 'Board', privacy: 'secret'})]
    ])('isn’t shown to %s', async (_, reader, board) => {
      renderApp(`/groups/${board.id}`, {user: reader, routes: groupRoutes(board)});

      await groupHeading('Board');
      expect(screen.queryByRole('heading', {name: 'You’re not in Board'})).toBeNull();
    });

    it('joins a closed group straight away, without asking or confirming', async () => {
      const board = boardOutside('closed');
      const {user, api} = renderApp(`/groups/${board.id}`, {
        user: admin,
        routes: joinableRoutes(board)
      });

      await outsiderNotice();
      expect(screen.queryByRole('button', {name: 'Ask to join'})).toBeNull();
      await user.click(headerJoin());

      expect(await screen.findByText('You joined Board.')).toBeDefined();
      expect(screen.queryByRole('alertdialog', {name: 'Join Board?'})).toBeNull();
      expect(api.calls('POST /api/v1/groups/:id/join')).toHaveLength(1);
      await waitFor(() => expect(screen.getByText('13 members')).toBeDefined());
      expect(screen.queryByRole('button', {name: 'Join group'})).toBeNull();
      expect(screen.queryByRole('heading', {name: 'You’re not in Board'})).toBeNull();
    });

    it('confirms joining a secret group, saying its members are told and it’s recorded', async () => {
      const board = boardOutside('secret');
      const {user, api} = renderApp(`/groups/${board.id}`, {
        user: admin,
        routes: joinableRoutes(board)
      });
      await outsiderNotice();

      await user.click(headerJoin());
      let dialog = await screen.findByRole('alertdialog', {name: 'Join Board?'});
      expect(
        within(dialog).getByText(
          'Board is a secret group. Its members will be told you joined, and it’s recorded in ' +
            'the audit log.'
        )
      ).toBeDefined();
      await user.click(within(dialog).getByRole('button', {name: 'Cancel'}));

      await waitFor(() =>
        expect(screen.queryByRole('alertdialog', {name: 'Join Board?'})).toBeNull()
      );
      expect(api.calls('POST /api/v1/groups/:id/join')).toHaveLength(0);
      await waitFor(() => expect(document.activeElement).toBe(headerJoin()));

      await user.click(headerJoin());
      dialog = await screen.findByRole('alertdialog', {name: 'Join Board?'});
      const groupFetches = api.calls('GET /api/v1/groups/:id').length;
      await user.click(within(dialog).getByRole('button', {name: 'Join'}));

      expect(await screen.findByText('You joined Board.')).toBeDefined();
      expect(api.calls('POST /api/v1/groups/:id/join')).toHaveLength(1);
      await waitFor(() =>
        expect(api.calls('GET /api/v1/groups/:id').length).toBeGreaterThan(groupFetches)
      );
      await waitFor(() =>
        expect(screen.queryByRole('heading', {name: 'You’re not in Board'})).toBeNull()
      );
      expect(screen.queryByRole('button', {name: 'Join group'})).toBeNull();
    });

    it('confirms joining from the notice as from the header', async () => {
      const board = boardOutside('secret');
      const {user, api} = renderApp(`/groups/${board.id}`, {
        user: admin,
        routes: joinableRoutes(board)
      });

      await user.click(within(await outsiderNotice()).getByRole('button', {name: 'Join group'}));
      const dialog = await screen.findByRole('alertdialog', {name: 'Join Board?'});
      await user.click(within(dialog).getByRole('button', {name: 'Join'}));

      expect(await screen.findByText('You joined Board.')).toBeDefined();
      expect(api.calls('POST /api/v1/groups/:id/join')).toHaveLength(1);
    });

    it('offers Join beside a request they made before', async () => {
      const board = boardOutside('closed', {pendingRequest: true});
      const {user} = renderApp(`/groups/${board.id}`, {routes: joinableRoutes(board)});

      expect(await screen.findByText('Request sent')).toBeDefined();
      expect(screen.getByRole('button', {name: 'Cancel request'})).toBeDefined();
      await user.click(headerJoin());

      expect(await screen.findByText('You joined Board.')).toBeDefined();
      await waitFor(() => expect(screen.queryByText('Request sent')).toBeNull());
      expect(screen.queryByRole('button', {name: 'Cancel request'})).toBeNull();
    });

    it('keeps the group’s posts readable after they leave, but not in the home feed', async () => {
      const board = groupFixture(9, {name: 'Board', privacy: 'secret'});
      const boardPosts = postsFixture(2, 2, {group: groupRefOf(board)});
      const elsewhere = postFixture(9, {group: groupRefOf(design)});
      let isMember = true;
      const {user, queryClient} = renderApp(`/groups/${board.id}`, {
        user: admin,
        routes: groupRoutes(board, {
          'GET /api/v1/groups/:id': () =>
            json(isMember ? board : boardOutside('secret', {}, {memberCount: 11})),
          'GET /api/v1/groups/:id/posts': () =>
            json({pinned: [], items: boardPosts, nextCursor: null}),
          'DELETE /api/v1/groups/:id/members/:userId': () => {
            isMember = false;
            return noContent();
          },
          // Held back: whatever the home feed shows comes from the reader leaving.
          'GET /api/v1/feed': () => new Promise<Response>(() => {})
        })
      });
      const page = (items: Post[]) => ({items, nextCursor: null, seenPostId: null});
      const homeKey = feedKey({kind: 'home'});
      const hashtagKey = feedKey({kind: 'hashtag', tag: 'launch'});
      queryClient.setQueryData<FeedData>(homeKey, {
        pages: [page([...boardPosts, elsewhere])],
        pageParams: [null]
      });
      queryClient.setQueryData<FeedData>(hashtagKey, {
        pages: [page([boardPosts[0]!, elsewhere])],
        pageParams: [null]
      });
      await screen.findByRole('feed', {name: 'Posts in Board'});

      await user.click(
        within(await openMoreActions(user)).getByRole('menuitem', {name: 'Leave group…'})
      );
      await user.click(
        within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Leave'})
      );

      expect(await screen.findByText('You left Board.')).toBeDefined();
      const ids = (key: readonly unknown[]) =>
        queryClient
          .getQueryData<FeedData>(key)
          ?.pages.flatMap(feedPage => feedPage.items.map(post => post.id));
      expect(ids(homeKey)).toEqual([elsewhere.id]);
      expect(ids(hashtagKey)).toEqual([boardPosts[0]!.id, elsewhere.id]);
      await outsiderNotice();
      const feed = await screen.findByRole('feed', {name: 'Posts in Board'});
      expect(within(feed).getAllByRole('article')).toHaveLength(2);
    });
  });

  it.each([
    [
      'an org admin leaving a closed group',
      admin,
      'closed',
      'Its posts will stop appearing in your feed. As an owner or admin you can still open it ' +
        'and join again at any time.'
    ],
    [
      'an org owner leaving a secret group',
      owner,
      'secret',
      'Its posts will stop appearing in your feed. As an owner or admin you can still open it ' +
        'and join again at any time.'
    ],
    [
      'a member of the organisation leaving a closed group',
      member,
      'closed',
      'You’ll stop seeing its posts. To come back, ask to join or be added again.'
    ],
    [
      'a member of the organisation leaving a secret group',
      member,
      'secret',
      'You’ll stop seeing it. To come back, someone will need to add you.'
    ]
  ] as const)('tells %s what coming back takes', async (_, reader, privacy, message) => {
    const board = groupFixture(9, {name: 'Board', privacy});
    const {user} = renderApp(`/groups/${board.id}`, {user: reader, routes: groupRoutes(board)});

    await user.click(
      within(await openMoreActions(user)).getByRole('menuitem', {name: 'Leave group…'})
    );

    const dialog = await screen.findByRole('alertdialog', {name: 'Leave Board?'});
    expect(within(dialog).getByText(message)).toBeDefined();
  });

  it('shows Leave as unavailable, with why, to someone the organisation requires there', async () => {
    const safety = groupFixture(10, {name: 'Safety', viewer: {canLeave: false, isRequired: true}});
    const {user, api} = renderGroup(safety, {
      'DELETE /api/v1/groups/:id/members/:userId': () => noContent()
    });

    const menu = await openMoreActions(user);
    await user.click(within(menu).getByRole('menuitem', {name: 'Leave group…'}));

    expect(
      await screen.findByText(
        'Your organisation requires you to be in Safety. You can leave once an owner or admin stops requiring it.'
      )
    ).toBeDefined();
    expect(screen.getByRole('heading', {name: 'Required group'})).toBeDefined();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(api.calls('DELETE /api/v1/groups/:id/members/:userId')).toHaveLength(0);
  });

  it('leaves a group after confirming', async () => {
    const {user, api} = renderGroup(design, {
      'DELETE /api/v1/groups/:id/members/:userId': () => noContent()
    });

    const menu = await openMoreActions(user);
    expect(within(menu).getAllByRole('menuitem').map(item => item.textContent)).toEqual([
      'Leave group…'
    ]);
    await user.click(within(menu).getByRole('menuitem', {name: 'Leave group…'}));
    const dialog = await screen.findByRole('alertdialog', {name: 'Leave Design?'});
    await user.click(within(dialog).getByRole('button', {name: 'Leave'}));

    expect(await screen.findByText('You left Design.')).toBeDefined();
    expect(api.calls('DELETE /api/v1/groups/:id/members/:userId')[0]?.params.userId).toBe(owner.id);
  });

  describe('a closed group’s posts', () => {
    const board = groupFixture(7, {name: 'Board', privacy: 'closed'});
    const boardPosts = postsFixture(2, 2, {group: groupRefOf(board)});
    const elsewhere = postFixture(9, {group: groupRefOf(design)});
    const homeKey = feedKey({kind: 'home'});
    const hashtagKey = feedKey({kind: 'hashtag', tag: 'launch'});

    /** Home and hashtag feeds that already hold a group's posts, as after visiting them. */
    function cacheOtherFeeds(
      queryClient: ReturnType<typeof renderApp>['queryClient'],
      groupPosts: Post[] = boardPosts
    ) {
      const page = (items: Post[]) => ({items, nextCursor: null, seenPostId: null});
      queryClient.setQueryData<FeedData>(homeKey, {
        pages: [page([...groupPosts, elsewhere])],
        pageParams: [null]
      });
      queryClient.setQueryData<FeedData>(hashtagKey, {
        pages: [page([groupPosts[0]!, elsewhere])],
        pageParams: [null]
      });
      queryClient.setQueryData<FeedPageData>(
        ['feed-latest', 'home'],
        page([...groupPosts, elsewhere])
      );
    }

    function cachedIds(queryClient: ReturnType<typeof renderApp>['queryClient']) {
      const ids = (data: FeedData | undefined) =>
        data?.pages.flatMap(page => page.items.map(post => post.id));
      return {
        home: ids(queryClient.getQueryData<FeedData>(homeKey)),
        hashtag: ids(queryClient.getQueryData<FeedData>(hashtagKey)),
        latestHome: queryClient
          .getQueryData<FeedPageData>(['feed-latest', 'home'])
          ?.items.map(post => post.id)
      };
    }

    it('disappear once the reader leaves, here and in other feeds', async () => {
      let isMember = true;
      // Owners and admins keep reading it (Peacock).
      const {user, queryClient} = renderApp(`/groups/${board.id}`, {
        user: member,
        routes: groupRoutes(board, {
          'GET /api/v1/groups/:id': () =>
            json(
              isMember
                ? board
                : {...board, viewerRole: null, viewer: {...viewerAs.outsider, canJoin: false}}
            ),
          'GET /api/v1/groups/:id/posts': () =>
            isMember
              ? json({pinned: [], items: boardPosts, nextCursor: null})
              : problem(403, 'forbidden'),
          'DELETE /api/v1/groups/:id/members/:userId': () => {
            isMember = false;
            return noContent();
          }
        })
      });
      cacheOtherFeeds(queryClient);
      const feed = await screen.findByRole('feed', {name: 'Posts in Board'});
      expect(within(feed).getAllByRole('article')).toHaveLength(2);

      await user.click(
        within(await openMoreActions(user)).getByRole('menuitem', {name: 'Leave group…'})
      );
      await user.click(
        within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Leave'})
      );

      expect(
        await screen.findByRole('heading', {name: 'You need to be a member to see posts in Board'})
      ).toBeDefined();
      expect(screen.queryByRole('feed', {name: 'Posts in Board'})).toBeNull();
      expect(cachedIds(queryClient)).toEqual({
        home: [elsewhere.id],
        hashtag: [elsewhere.id],
        latestHome: [elsewhere.id]
      });
    });

    it('leave only the home feed when the group is open, at once and without the server', async () => {
      const lounge = groupFixture(8, {
        name: 'Lounge',
        privacy: 'open',
        viewerRole: 'member',
        viewer: viewerAs.member
      });
      const loungePosts = postsFixture(2, 2, {group: groupRefOf(lounge)});
      let isMember = true;
      const {user, queryClient} = renderGroup(lounge, {
        'GET /api/v1/groups/:id': () =>
          json(isMember ? lounge : {...lounge, viewerRole: null, viewer: viewerAs.outsider}),
        'GET /api/v1/groups/:id/posts': () =>
          json({pinned: [], items: loungePosts, nextCursor: null}),
        'DELETE /api/v1/groups/:id/members/:userId': () => {
          isMember = false;
          return noContent();
        },
        // Held back: whatever the home feed shows comes from the reader leaving.
        'GET /api/v1/feed': () => new Promise<Response>(() => {})
      });
      cacheOtherFeeds(queryClient, loungePosts);
      await screen.findByRole('feed', {name: 'Posts in Lounge'});

      await user.click(
        within(await openMoreActions(user)).getByRole('menuitem', {name: 'Leave group…'})
      );
      await user.click(
        within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Leave'})
      );

      expect(await screen.findByText('You left Lounge.')).toBeDefined();
      expect(cachedIds(queryClient)).toEqual({
        home: [elsewhere.id],
        hashtag: [loungePosts[0]!.id, elsewhere.id],
        latestHome: [elsewhere.id]
      });
      // Anyone can read an open group: its own feed stays.
      const feed = await screen.findByRole('feed', {name: 'Posts in Lounge'});
      expect(within(feed).getAllByRole('article')).toHaveLength(2);
    });

    it('aren’t available when the server no longer has them, and the page says why', async () => {
      renderGroup(board, {'GET /api/v1/groups/:id/posts': () => problem(404, 'not_found')});

      expect(
        await screen.findByRole('heading', {name: 'Posts in Board aren’t available'})
      ).toBeDefined();
      // Archived groups stay readable, so that's not offered as a reason.
      expect(screen.getByText('The group may have been made secret or deleted.')).toBeDefined();
    });

    it('disappear when the server refuses them on a refetch, as after being removed', async () => {
      let removed = false;
      const {queryClient} = renderGroup(board, {
        'GET /api/v1/groups/:id/posts': () =>
          removed
            ? problem(403, 'forbidden')
            : json({pinned: [], items: boardPosts, nextCursor: null})
      });
      cacheOtherFeeds(queryClient);
      await screen.findByRole('feed', {name: 'Posts in Board'});

      removed = true;
      await act(() =>
        queryClient.invalidateQueries({queryKey: feedKey({kind: 'group', groupId: board.id})})
      );

      expect(
        await screen.findByRole('heading', {name: 'You need to be a member to see posts in Board'})
      ).toBeDefined();
      expect(screen.queryByRole('feed', {name: 'Posts in Board'})).toBeNull();
      await waitFor(() =>
        expect(cachedIds(queryClient)).toEqual({
          home: [elsewhere.id],
          hashtag: [elsewhere.id],
          latestHome: [elsewhere.id]
        })
      );
    });
  });

  it('explains why the last admin can’t leave', async () => {
    const mine = groupFixture(6, {name: 'Ops', viewerRole: 'admin', viewer: viewerAs.admin});
    const {user} = renderGroup(mine, {
      'DELETE /api/v1/groups/:id/members/:userId': () => problem(409, 'last_admin')
    });

    await user.click(
      within(await openMoreActions(user)).getByRole('menuitem', {name: 'Leave group…'})
    );
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Leave'})
    );

    expect(
      await screen.findByText(
        'You didn’t leave the group. You’re its only admin: make someone else an admin first.'
      )
    ).toBeDefined();
  });

  it('offers no menu when the server allows none of its actions', async () => {
    const outsider = groupFixture(5, {viewerRole: null, viewer: viewerAs.outsider});
    renderGroup(outsider);

    await screen.findByRole('button', {name: 'Join group'});
    expect(screen.queryByRole('button', {name: 'More group actions'})).toBeNull();
  });

  it('lets group admins change the settings, sending only what changed', async () => {
    const mine = groupFixture(6, {name: 'Ops', viewerRole: 'admin', viewer: viewerAs.admin});
    const {user, api} = renderGroup(mine, {
      'PATCH /api/v1/groups/:id': () => json({...mine, name: 'Operations'})
    });

    const menu = await openMoreActions(user);
    expect(within(menu).getAllByRole('menuitem').map(item => item.textContent)).toEqual([
      'Group settings…',
      'Archive group…',
      'Leave group…'
    ]);
    await user.click(within(menu).getByRole('menuitem', {name: 'Group settings…'}));
    const dialog = await screen.findByRole('dialog', {name: 'Group settings'});
    const name = within(dialog).getByRole('textbox', {name: 'Name'});
    await user.clear(name);
    await user.type(name, 'Operations');
    await user.click(within(dialog).getByRole('button', {name: 'Save'}));

    expect(await screen.findByText('Group settings saved.')).toBeDefined();
    expect(api.calls('PATCH /api/v1/groups/:id')[0]?.body).toEqual({name: 'Operations'});
    expect(await groupHeading('Operations')).toBeDefined();
  });

  it('explains why a group with posts can’t become less private', async () => {
    const closed = groupFixture(6, {
      name: 'Ops',
      privacy: 'closed',
      viewerRole: 'admin',
      viewer: viewerAs.admin
    });
    const {user} = renderGroup(closed, {
      'PATCH /api/v1/groups/:id': () => problem(409, 'privacy_widening')
    });

    await user.click(
      within(await openMoreActions(user)).getByRole('menuitem', {name: 'Group settings…'})
    );
    const dialog = await screen.findByRole('dialog', {name: 'Group settings'});
    await user.click(within(dialog).getByRole('radio', {name: /^Open/}));
    await user.click(within(dialog).getByRole('button', {name: 'Save'}));

    expect(
      await within(dialog).findByText(/^A group with posts can’t become less private/)
    ).toBeDefined();
  });

  it('archives a group after confirming, and says so', async () => {
    const mine = groupFixture(6, {name: 'Ops', viewerRole: 'admin', viewer: viewerAs.admin});
    const archived = {...mine, archivedAt: '2026-12-31T10:00:00Z'};
    let current = mine;
    const {user, api} = renderGroup(mine, {
      'GET /api/v1/groups/:id': () => json(current),
      'POST /api/v1/groups/:id/archive': () => {
        current = archived;
        return json(archived);
      }
    });

    await user.click(
      within(await openMoreActions(user)).getByRole('menuitem', {name: 'Archive group…'})
    );
    await user.click(
      within(await screen.findByRole('alertdialog', {name: 'Archive Ops?'})).getByRole('button', {
        name: 'Archive'
      })
    );

    expect(await screen.findByText('Ops archived.')).toBeDefined();
    expect(api.calls('POST /api/v1/groups/:id/archive')).toHaveLength(1);
    expect(await screen.findByRole('heading', {name: 'This group is archived'})).toBeDefined();
  });

  it('describes the group on its About tab', async () => {
    const {user, router} = renderGroup(design);

    await user.click(await screen.findByRole('tab', {name: 'About'}));

    expect(await screen.findByText('Critiques, research and the design system.')).toBeDefined();
    expect(screen.getByText('All members')).toBeDefined();
    expect(router.state.location.search).toEqual({tab: 'about'});
  });

  it('says on its About tab who can find a secret group and read it', async () => {
    const {user} = renderGroup(groupFixture(12, {name: 'Board', privacy: 'secret'}));

    await user.click(await screen.findByRole('tab', {name: 'About'}));

    expect(
      await screen.findByText(
        'Secret. Only members and the organisation’s owners and admins can find the group, see who’s in it and read its posts.'
      )
    ).toBeDefined();
  });
});

describe('group page on wide screens', () => {
  const MEMBERS = 'GET /api/v1/groups/:id/members';
  // Its first member, and two posts.
  const firstMembers: MockRoutes = {
    [MEMBERS]: () =>
      json({
        items: [
          {user: summaryOf(owner), role: 'admin', joinedAt: '2026-12-01T09:00:00Z', isRequired: null}
        ],
        nextCursor: null
      }),
    'GET /api/v1/groups/:id/posts': () =>
      json({pinned: [], items: postsFixture(2, 2), nextCursor: null})
  };

  /** The page's structure, as it reports it for tests and screenshots. */
  const pageWidth = () =>
    document.querySelector<HTMLElement>('[data-page-width]')?.dataset.pageWidth;

  /** The classes a macro style sets, leaving out the marker each style() call adds. */
  const classesOf = (styles: string) =>
    styles.split(/\s+/).filter(name => name !== '' && !name.startsWith('-macro'));
  const MEASURE = classesOf(style({...measure()}));

  /** Whether `element`, or an element around it inside the page, has every class in `classes`. */
  function isWithin(element: HTMLElement | null, classes: string[]): boolean {
    while (element && !element.dataset.pageWidth) {
      if (classes.every(name => element!.classList.contains(name))) return true;
      element = element.parentElement;
    }
    return false;
  }

  it('spans the page, with what the group is about beside its posts from 1280px', async () => {
    setScreenWidth(1280);
    renderGroup(design, firstMembers);

    const feed = await screen.findByRole('feed', {name: 'Posts in Design'});
    expect(pageWidth()).toBe('full');
    const side = screen.getByRole('region', {name: 'About Design'});
    expect(within(side).getByRole('heading', {level: 2, name: 'About'})).toBeDefined();
    expect(within(side).getByRole('heading', {level: 2, name: 'Members'})).toBeDefined();
    expect(within(side).getByText('Critiques, research and the design system.')).toBeDefined();
    expect(
      within(side).getByRole('link', {name: 'See all 8 members'}).getAttribute('href')
    ).toBe(`/groups/${design.id}?tab=members`);
    // After the posts, in reading and focus order as on screen.
    expect(feed.compareDocumentPosition(side) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows only the posts below 1280px, without loading the side column', async () => {
    setScreenWidth(1024);
    const {api} = renderGroup(design, firstMembers);

    await screen.findByRole('feed', {name: 'Posts in Design'});
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(pageWidth()).toBe('full');
    expect(screen.queryByRole('region', {name: 'About Design'})).toBeNull();
    expect(screen.queryByRole('link', {name: 'More about this group'})).toBeNull();
    expect(api.calls(MEMBERS)).toHaveLength(0);
  });

  it('keeps the side column to the Posts tab: About and Members take the whole width', async () => {
    setScreenWidth(1280);
    const {user} = renderGroup(design, firstMembers);
    await screen.findByRole('region', {name: 'About Design'});

    await user.click(screen.getByRole('tab', {name: 'About'}));

    expect(await screen.findByText('Critiques, research and the design system.')).toBeDefined();
    expect(screen.queryByRole('region', {name: 'About Design'})).toBeNull();

    await user.click(screen.getByRole('tab', {name: 'Members'}));

    expect(await screen.findByRole('list', {name: 'Members'})).toBeDefined();
    expect(screen.queryByRole('region', {name: 'About Design'})).toBeNull();
  });

  it('keeps About’s description at a readable length, its facts as many across as fit', async () => {
    setScreenWidth(1280);
    renderGroup(design, firstMembers, `/groups/${design.id}?tab=about`);

    const text = await screen.findByText('Critiques, research and the design system.');
    expect(isWithin(text, MEASURE)).toBe(true);
    const columns = classesOf(style({...autoColumns(240)}));
    expect(isWithin(screen.getByText('Who can post'), columns)).toBe(true);
    expect(isWithin(text, columns)).toBe(false);
  });

  it('keeps an archived group’s notice at a readable length', async () => {
    setScreenWidth(1280);
    renderGroup(groupFixture(9, {name: 'Ops', archivedAt: '2026-12-01T00:00:00Z'}), firstMembers);

    const notice = await screen.findByRole('heading', {name: 'This group is archived'});
    expect(isWithin(notice, MEASURE)).toBe(true);
  });

  it('opens the About tab from the side column, with focus on its tab', async () => {
    setScreenWidth(1280);
    const {user, router} = renderGroup(design, firstMembers);
    const side = await screen.findByRole('region', {name: 'About Design'});

    await user.click(within(side).getByRole('link', {name: 'More about this group'}));

    await waitFor(() => expect(router.state.location.search).toEqual({tab: 'about'}));
    const about = screen.getByRole('tab', {name: 'About'});
    expect(about.getAttribute('aria-selected')).toBe('true');
    // The link went with the Posts tab; focus goes to the tab now showing, not to the page.
    await waitFor(() => expect(document.activeElement).toBe(about));
    expect(screen.queryByRole('region', {name: 'About Design'})).toBeNull();
  });
});

describe('group members', () => {
  function asMember(
    user: typeof owner,
    role: GroupMember['role'],
    isRequired: boolean | null = null
  ): GroupMember {
    return {user: summaryOf(user), role, joinedAt: '2026-12-01T09:00:00Z', isRequired};
  }

  const members = [
    asMember(owner, 'admin'),
    asMember(admin, 'moderator'),
    asMember(member, 'member')
  ];

  function membersRoute(items: GroupMember[] = members): MockRoutes {
    return {'GET /api/v1/groups/:id/members': () => json({items, nextCursor: null})};
  }

  it('lists members with their roles', async () => {
    renderGroup(design, membersRoute(), `/groups/${design.id}?tab=members`);

    const list = await screen.findByRole('list', {name: 'Members'});
    const rows = within(list).getAllByRole('listitem');
    expect(rows.map(row => row.textContent)).toEqual([
      'MLMaya Lindqvist (you)Chief Operating Officer · OperationsAdmin',
      'PRPriya RamanPeople Partner · PeopleModerator',
      'TMTheo MensahSoftware Engineer · Engineering'
    ]);
    // A plain member manages nobody.
    expect(within(list).queryByRole('button', {name: /Actions for/})).toBeNull();
  });

  it('lets a moderator remove members, but not admins or moderators', async () => {
    const moderated = groupFixture(7, {viewerRole: 'moderator', viewer: viewerAs.moderator});
    const {user} = renderGroup(
      moderated,
      {...membersRoute([asMember(admin, 'admin'), asMember(member, 'member')])},
      `/groups/${moderated.id}?tab=members`
    );

    const list = await screen.findByRole('list', {name: 'Members'});
    expect(within(list).queryByRole('button', {name: 'Actions for Priya Raman'})).toBeNull();
    await user.click(within(list).getByRole('button', {name: 'Actions for Theo Mensah'}));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getAllByRole('menuitem').map(item => item.textContent)).toEqual([
      'Remove from group…'
    ]);
  });

  it('shows admins who is required, and Remove as unavailable for them, with why', async () => {
    const mine = groupFixture(6, {name: 'Ops', viewerRole: 'admin', viewer: viewerAs.admin});
    const {user, api} = renderGroup(
      mine,
      {
        ...membersRoute([asMember(owner, 'admin', false), asMember(member, 'member', true)]),
        'DELETE /api/v1/groups/:id/members/:userId': () => noContent()
      },
      `/groups/${mine.id}?tab=members`
    );

    const list = await screen.findByRole('list', {name: 'Members'});
    const rows = within(list).getAllByRole('listitem');
    expect(rows[1]?.textContent).toContain('Required');
    expect(rows[0]?.textContent).not.toContain('Required');
    await user.click(within(list).getByRole('button', {name: 'Actions for Theo Mensah'}));
    await user.click(await screen.findByRole('menuitem', {name: 'Remove from group…'}));

    expect(
      await screen.findByText(
        'The organisation requires Theo Mensah to be in Ops. An owner or admin can stop requiring it.'
      )
    ).toBeDefined();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(api.calls('DELETE /api/v1/groups/:id/members/:userId')).toHaveLength(0);
  });

  it('lets an admin change a member’s role', async () => {
    const mine = groupFixture(6, {name: 'Ops', viewerRole: 'admin', viewer: viewerAs.admin});
    const {user, api} = renderGroup(
      mine,
      {
        ...membersRoute(),
        'PATCH /api/v1/groups/:id/members/:userId': ({body}) =>
          json({...asMember(member, 'member'), role: (body as {role: 'moderator'}).role})
      },
      `/groups/${mine.id}?tab=members`
    );

    const list = await screen.findByRole('list', {name: 'Members'});
    await user.click(within(list).getByRole('button', {name: 'Actions for Theo Mensah'}));
    await user.click(await screen.findByRole('menuitem', {name: 'Make moderator'}));

    expect(await screen.findByText('Theo Mensah is now a moderator.')).toBeDefined();
    const [call] = api.calls('PATCH /api/v1/groups/:id/members/:userId');
    expect(call?.params.userId).toBe(member.id);
    expect(call?.body).toEqual({role: 'moderator'});
  });

  it('removes a member after confirming', async () => {
    const mine = groupFixture(6, {name: 'Ops', viewerRole: 'admin', viewer: viewerAs.admin});
    const {user, api} = renderGroup(
      mine,
      {...membersRoute(), 'DELETE /api/v1/groups/:id/members/:userId': () => noContent()},
      `/groups/${mine.id}?tab=members`
    );

    const list = await screen.findByRole('list', {name: 'Members'});
    await user.click(within(list).getByRole('button', {name: 'Actions for Theo Mensah'}));
    await user.click(await screen.findByRole('menuitem', {name: 'Remove from group…'}));
    await user.click(
      within(await screen.findByRole('alertdialog', {name: 'Remove Theo Mensah?'})).getByRole(
        'button',
        {name: 'Remove'}
      )
    );

    expect(await screen.findByText('Theo Mensah removed from Ops.')).toBeDefined();
    expect(api.calls('DELETE /api/v1/groups/:id/members/:userId')[0]?.params.userId).toBe(
      member.id
    );
  });

  it('lets admins approve and decline requests to join', async () => {
    const closed = groupFixture(8, {
      name: 'Board',
      privacy: 'closed',
      viewerRole: 'admin',
      viewer: viewerAs.admin
    });
    const requests: JoinRequest[] = [
      {id: 'request-1', user: summaryOf(member), createdAt: '2026-12-30T09:00:00Z'},
      {id: 'request-2', user: summaryOf(admin), createdAt: '2026-12-30T10:00:00Z'}
    ];
    let pending = requests;
    const {user, api} = renderGroup(
      closed,
      {
        ...membersRoute(),
        'GET /api/v1/groups/:id/join-requests': () => json({items: pending}),
        'POST /api/v1/groups/:id/join-requests/:requestId/approve': ({params}) => {
          pending = pending.filter(request => request.id !== params.requestId);
          return noContent();
        },
        'POST /api/v1/groups/:id/join-requests/:requestId/decline': ({params}) => {
          pending = pending.filter(request => request.id !== params.requestId);
          return noContent();
        }
      },
      `/groups/${closed.id}?tab=members`
    );

    expect(await screen.findByRole('heading', {name: 'Requests to join (2)'})).toBeDefined();
    await user.click(screen.getByRole('button', {name: 'Approve Theo Mensah'}));
    expect(await screen.findByText('Theo Mensah joined Board.')).toBeDefined();
    await user.click(await screen.findByRole('button', {name: 'Decline Priya Raman'}));
    expect(await screen.findByText('Request from Priya Raman declined.')).toBeDefined();

    const [approval] = api.calls('POST /api/v1/groups/:id/join-requests/:requestId/approve');
    expect(approval?.params).toEqual({id: closed.id, requestId: 'request-1'});
    expect(await screen.findByText('No one is waiting to join.')).toBeDefined();
  });

  it('adds people found in the directory', async () => {
    const mine = groupFixture(6, {name: 'Ops', viewerRole: 'admin', viewer: viewerAs.admin});
    const [colleague] = colleagues(1);
    const {user, api} = renderGroup(
      mine,
      {
        ...membersRoute(),
        'GET /api/v1/users': () => json({items: [colleague], nextCursor: null}),
        'POST /api/v1/groups/:id/members': () => json({added: 1})
      },
      `/groups/${mine.id}?tab=members`
    );

    await user.click(await screen.findByRole('button', {name: 'Add people'}));
    const dialog = await screen.findByRole('dialog', {name: 'Add people to Ops'});
    const field = within(dialog).getByRole('searchbox', {name: 'Find people'});
    const matches = within(dialog).getByRole('grid', {name: 'Matching people'});
    await user.type(field, 'coll');
    const match = await within(matches).findByRole('row', {name: /Colleague 100/});
    expect(within(match).getByText('Analyst · Finance')).toBeDefined();
    await user.click(within(match).getByText('Colleague 100'));
    const chosen = await within(dialog).findByRole('grid', {name: 'People to add (1)'});
    expect(within(chosen).getByText('Colleague 100')).toBeDefined();
    // Choosing empties the field, and chosen people leave the matches.
    expect((field as HTMLInputElement).value).toBe('');
    await user.type(field, 'coll');
    expect(await within(matches).findByText('No one else matches “coll”.')).toBeDefined();
    await user.click(within(dialog).getByRole('button', {name: 'Add'}));

    expect(await screen.findByText('Added 1 person to Ops.')).toBeDefined();
    expect(api.calls('POST /api/v1/groups/:id/members')[0]?.body).toEqual({
      userIds: [colleague!.id]
    });
  });

  it('adds several people at once, and says who was in the group already', async () => {
    const mine = groupFixture(6, {name: 'Ops', viewerRole: 'admin', viewer: viewerAs.admin});
    const [first, second] = colleagues(2);
    const {user, api} = renderGroup(
      mine,
      {
        ...membersRoute(),
        'GET /api/v1/users': ({url}) =>
          json({
            items: [first, second].filter(person =>
              person!.displayName.endsWith(url.searchParams.get('q') ?? '')
            ),
            nextCursor: null
          }),
        'POST /api/v1/groups/:id/members': () => json({added: 1})
      },
      `/groups/${mine.id}?tab=members`
    );

    await user.click(await screen.findByRole('button', {name: 'Add people'}));
    const dialog = await screen.findByRole('dialog', {name: 'Add people to Ops'});
    const field = within(dialog).getByRole('searchbox', {name: 'Find people'});
    const matches = within(dialog).getByRole('grid', {name: 'Matching people'});
    for (const number of ['100', '101']) {
      await user.type(field, number);
      await within(matches).findByRole('row', {name: new RegExp(`Colleague ${number}`)});
      await user.keyboard('{Enter}');
    }
    expect(await within(dialog).findByRole('grid', {name: 'People to add (2)'})).toBeDefined();
    await user.click(within(dialog).getByRole('button', {name: 'Add 2 people'}));

    expect(await screen.findByText('Added 1 person to Ops. 1 was already in it.')).toBeDefined();
    expect(api.calls('POST /api/v1/groups/:id/members')[0]?.body).toEqual({
      userIds: [first!.id, second!.id]
    });
  });

  it('says why people couldn’t be added, and stays open', async () => {
    const mine = groupFixture(6, {name: 'Ops', viewerRole: 'admin', viewer: viewerAs.admin});
    const [colleague] = colleagues(1);
    const {user} = renderGroup(
      mine,
      {
        ...membersRoute(),
        'GET /api/v1/users': () => json({items: [colleague], nextCursor: null}),
        'POST /api/v1/groups/:id/members': () => problem(409, 'group_archived')
      },
      `/groups/${mine.id}?tab=members`
    );

    await user.click(await screen.findByRole('button', {name: 'Add people'}));
    const dialog = await screen.findByRole('dialog', {name: 'Add people to Ops'});
    await user.type(within(dialog).getByRole('searchbox', {name: 'Find people'}), 'coll');
    const matches = within(dialog).getByRole('grid', {name: 'Matching people'});
    await user.click(await within(matches).findByText('Colleague 100'));
    await user.click(within(dialog).getByRole('button', {name: 'Add'}));

    expect(
      await within(dialog).findByText('This group is archived, so nobody can be added.')
    ).toBeDefined();
    expect(screen.getByRole('dialog', {name: 'Add people to Ops'})).toBeDefined();
  });
});
