import type {HashtagPostsPage} from '@beacon/core';
import {act, screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {commentFixture, commentId, commentsPageFixture} from '../test/engagementFixtures';
import {design, groupRefOf, postFixture, postId, postsFixture} from '../test/fixtures';
import {json, noContent, problem, removedByModerator} from '../test/mockApi';
import {renderApp} from '../test/renderApp';
import {setScreenWidth} from '../test/screenWidth';

describe('a single post', () => {
  it('shows the post, with a way to the rest of its group', async () => {
    const post = postFixture(7, {body: 'Kick-off at ten'});
    renderApp(`/posts/${post.id}`, {routes: {'GET /api/v1/posts/:id': () => json(post)}});

    expect(
      await screen.findByRole('heading', {level: 1, name: 'Post by Theo Mensah'})
    ).toBeDefined();
    expect(within(screen.getByRole('article')).getByText('Kick-off at ten')).toBeDefined();
    expect(screen.getByRole('link', {name: 'More from Design'}).getAttribute('href')).toBe(
      `/groups/${design.id}`
    );
  });

  it('shows the post’s shape while it loads, then the post, keeping focus on the heading', async () => {
    const post = postFixture(7, {body: 'Kick-off at ten'});
    let arrive = () => {};
    const arrived = new Promise<void>(resolve => (arrive = resolve));
    const {router} = renderApp('/', {
      routes: {
        'GET /api/v1/posts/:id': async () => {
          await arrived;
          return json(post);
        }
      }
    });
    await screen.findByRole('heading', {level: 1, name: 'Home'});

    await act(() => router.navigate({to: '/posts/$id', params: {id: post.id}}));

    // One status line, the heading's text, for screen readers; placeholders for the eye.
    const heading = await screen.findByRole('heading', {level: 1, name: 'Loading post…'});
    expect(within(heading).getByRole('status').textContent).toBe('Loading post…');
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(screen.queryByRole('article')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect(document.title).toBe('Post · Northwind');

    arrive();

    expect(await screen.findByRole('heading', {level: 1, name: 'Post by Theo Mensah'})).toBe(
      heading
    );
    expect(document.activeElement).toBe(heading);
    expect(within(screen.getByRole('article')).getByText('Kick-off at ten')).toBeDefined();
    expect(screen.queryByText('Loading post…')).toBeNull();
  });

  it('explains a post that was deleted or can’t be seen', async () => {
    renderApp(`/posts/${postId(1)}`, {
      routes: {'GET /api/v1/posts/:id': () => problem(404, 'not_found')}
    });

    expect(
      await screen.findByRole('heading', {level: 1, name: 'This post isn’t available'})
    ).toBeDefined();
    expect(screen.getByRole('link', {name: 'Go to Home'})).toBeDefined();
  });

  it('says a moderator removed the post, with a way back', async () => {
    renderApp(`/posts/${postId(1)}`, {
      routes: {'GET /api/v1/posts/:id': () => removedByModerator()}
    });

    expect(
      await screen.findByRole('heading', {level: 1, name: 'Removed by a moderator'})
    ).toBeDefined();
    expect(
      screen.getByText('A moderator removed this post, so it’s no longer available.')
    ).toBeDefined();
    expect(screen.getByRole('link', {name: 'Go to Home'}).getAttribute('href')).toBe('/');
    expect(screen.queryByRole('article')).toBeNull();
    await waitFor(() => expect(document.title).toBe('Post removed · Northwind'));
  });

  it('keeps focus on the page’s heading when the post turns out to be removed', async () => {
    const {router} = renderApp('/', {
      routes: {'GET /api/v1/posts/:id': () => removedByModerator()}
    });
    await screen.findByRole('heading', {level: 1, name: 'Home'});

    await act(() => router.navigate({to: '/posts/$id', params: {id: postId(1)}}));

    const heading = await screen.findByRole('heading', {level: 1, name: 'Removed by a moderator'});
    await waitFor(() => expect(document.activeElement).toBe(heading));
  });

  it('offers to try again when the post couldn’t be loaded, as before', async () => {
    renderApp(`/posts/${postId(1)}`, {
      routes: {'GET /api/v1/posts/:id': () => problem(503, 'busy')}
    });

    expect(
      await screen.findByRole('heading', {level: 1, name: 'This post couldn’t be loaded'})
    ).toBeDefined();
    expect(screen.getByRole('button', {name: 'Try again'})).toBeDefined();
    expect(screen.queryByText('Removed by a moderator')).toBeNull();
  });

  it('goes to the group once the reader deletes the post', async () => {
    const post = postFixture(7, {group: groupRefOf(design), viewer: {canDelete: true}});
    const {user, router} = renderApp(`/posts/${post.id}`, {
      routes: {
        'GET /api/v1/posts/:id': () => json(post),
        'DELETE /api/v1/posts/:id': () => noContent()
      }
    });

    await user.click(await screen.findByRole('button', {name: /Actions/}));
    await user.click(await screen.findByRole('menuitem', {name: 'Delete…'}));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Delete'})
    );

    await waitFor(() => expect(router.state.location.pathname).toBe(`/groups/${design.id}`));
  });
});

describe('a single post on wide screens', () => {
  const GROUP = 'GET /api/v1/groups/:id';

  it('has its group beside it from 1280px, with the way to the group there', async () => {
    setScreenWidth(1280);
    const post = postFixture(7, {body: 'Kick-off at ten'});
    const {api} = renderApp(`/posts/${post.id}`, {
      routes: {'GET /api/v1/posts/:id': () => json(post), [GROUP]: () => json(design)}
    });

    const side = await screen.findByRole('region', {name: 'About Design'});
    expect(
      await within(side).findByText('Critiques, research and the design system.')
    ).toBeDefined();
    expect(within(side).getByRole('link', {name: 'Go to Design'}).getAttribute('href')).toBe(
      `/groups/${design.id}`
    );
    // The side column's link takes the place of the one under the post.
    expect(screen.queryByRole('link', {name: 'More from Design'})).toBeNull();
    const article = screen.getByRole('article');
    expect(article.compareDocumentPosition(side) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(api.calls(GROUP)[0]?.params.id).toBe(design.id);
    expect(document.querySelector<HTMLElement>('[data-page-width]')?.dataset.pageWidth).toBe(
      'columns'
    );
  });

  it('keeps “More from” under the post below 1280px, without loading its group', async () => {
    setScreenWidth(1024);
    // A reader who may comment: the comments ask for the group only to say why someone can't.
    const post = postFixture(7, {body: 'Kick-off at ten', viewer: {canComment: true}});
    const {api} = renderApp(`/posts/${post.id}`, {
      routes: {'GET /api/v1/posts/:id': () => json(post), [GROUP]: () => json(design)}
    });

    expect(await screen.findByRole('link', {name: 'More from Design'})).toBeDefined();
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(screen.queryByRole('region', {name: 'About Design'})).toBeNull();
    expect(api.calls(GROUP)).toHaveLength(0);
  });

  it('keeps the heading, and focus on it, when the post arrives beside its group', async () => {
    setScreenWidth(1280);
    const post = postFixture(7, {body: 'Kick-off at ten'});
    let arrive = () => {};
    const arrived = new Promise<void>(resolve => (arrive = resolve));
    const {router} = renderApp('/', {
      routes: {
        'GET /api/v1/posts/:id': async () => {
          await arrived;
          return json(post);
        },
        [GROUP]: () => json(design)
      }
    });
    await screen.findByRole('heading', {level: 1, name: 'Home'});

    await act(() => router.navigate({to: '/posts/$id', params: {id: post.id}}));

    const heading = await screen.findByRole('heading', {level: 1, name: 'Loading post…'});
    await waitFor(() => expect(document.activeElement).toBe(heading));
    // A place for the group's panel, for the eye only, until the post says which group.
    expect(screen.queryByRole('region')).toBeNull();
    expect(screen.queryByText('More from the group')).toBeNull();

    arrive();

    expect(await screen.findByRole('heading', {level: 1, name: 'Post by Theo Mensah'})).toBe(
      heading
    );
    expect(document.activeElement).toBe(heading);
    expect(await screen.findByRole('region', {name: 'About Design'})).toBeDefined();
  });
});

describe('a comment’s address', () => {
  it('shows the post with that comment in view and focused', async () => {
    const post = postFixture(7, {commentCount: 2});
    renderApp(`/posts/${post.id}?comment=${commentId(1)}`, {
      routes: {
        'GET /api/v1/posts/:id': () => json(post),
        'GET /api/v1/posts/:id/comments': () =>
          json(commentsPageFixture([commentFixture(1), commentFixture(2)]))
      }
    });

    await waitFor(() => expect(document.activeElement?.id).toBe(`comment-${commentId(1)}`));
    expect(document.activeElement?.textContent).toContain('Comment number 1');
  });

  it('opens the thread for a reply’s address', async () => {
    const post = postFixture(7, {commentCount: 1});
    const top = commentFixture(1, {replyCount: 1});
    renderApp(`/posts/${post.id}?comment=${top.id}&reply=${commentId(2)}`, {
      routes: {
        'GET /api/v1/posts/:id': () => json(post),
        'GET /api/v1/posts/:id/comments': () => json(commentsPageFixture([top])),
        'GET /api/v1/comments/:id/replies': () =>
          json({items: [commentFixture(2, {parentId: top.id})], nextCursor: null})
      }
    });

    await waitFor(() => expect(document.activeElement?.id).toBe(`comment-${commentId(2)}`));
  });

  it('ignores a comment that isn’t an ID', async () => {
    const post = postFixture(7);
    const {router} = renderApp(`/posts/${post.id}?comment=nonsense&reply=${commentId(2)}`, {
      routes: {'GET /api/v1/posts/:id': () => json(post)}
    });

    await screen.findByRole('heading', {level: 1, name: 'Post by Theo Mensah'});
    expect(router.state.location.search).toEqual({});
  });
});

describe('a hashtag’s feed', () => {
  it('lists the posts with the hashtag', async () => {
    const {api} = renderApp('/hashtags/launch', {
      routes: {
        'GET /api/v1/hashtags/:tag/posts': () =>
          json({
            tag: 'launch',
            items: postsFixture(2, 2),
            nextCursor: null
          } satisfies HashtagPostsPage)
      }
    });

    expect(await screen.findByRole('heading', {level: 1, name: '#launch'})).toBeDefined();
    const feed = await screen.findByRole('feed', {name: 'Posts with #launch'});
    expect(within(feed).getAllByRole('article')).toHaveLength(2);
    expect(api.calls('GET /api/v1/hashtags/:tag/posts')[0]?.params.tag).toBe('launch');
  });

  it('goes by the normalised tag: in the address, the cache and the title', async () => {
    const {api, router} = renderApp('/hashtags/LAUNCH', {
      routes: {
        'GET /api/v1/hashtags/:tag/posts': () =>
          json({tag: 'launch', items: postsFixture(1, 1), nextCursor: null})
      }
    });

    expect(await screen.findByRole('heading', {level: 1, name: '#launch'})).toBeDefined();
    expect(router.state.location.pathname).toBe('/hashtags/launch');
    expect(api.calls('GET /api/v1/hashtags/:tag/posts').map(request => request.params.tag)).toEqual(
      ['launch']
    );
  });

  it('says an address without a hashtag in it is not found, without asking the server', async () => {
    const {api} = renderApp('/hashtags/2026');

    expect(await screen.findByRole('heading', {level: 1, name: 'Page not found'})).toBeDefined();
    expect(screen.getByRole('navigation', {name: 'Main'})).toBeDefined();
    expect(api.calls('GET /api/v1/hashtags/:tag/posts')).toHaveLength(0);
  });

  it('says when no posts use it yet', async () => {
    renderApp('/hashtags/quiet', {
      routes: {
        'GET /api/v1/hashtags/:tag/posts': () => json({tag: 'quiet', items: [], nextCursor: null})
      }
    });

    expect(await screen.findByRole('heading', {name: 'No posts with #quiet yet'})).toBeDefined();
  });
});
