import type {HashtagPostsPage} from '@beacon/core';
import {screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {design, groupRefOf, postFixture, postId, postsFixture} from '../test/fixtures';
import {json, noContent, problem} from '../test/mockApi';
import {renderApp} from '../test/renderApp';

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

  it('explains a post that was deleted or can’t be seen', async () => {
    renderApp(`/posts/${postId(1)}`, {
      routes: {'GET /api/v1/posts/:id': () => problem(404, 'not_found')}
    });

    expect(
      await screen.findByRole('heading', {level: 1, name: 'This post isn’t available'})
    ).toBeDefined();
    expect(screen.getByRole('link', {name: 'Go to Home'})).toBeDefined();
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
