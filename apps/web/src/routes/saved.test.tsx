import type {Post} from '@beacon/core';
import {screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {postFixture} from '../test/fixtures';
import {json, type MockHandler, problem} from '../test/mockApi';
import {renderApp} from '../test/renderApp';

const SAVED = 'GET /api/v1/me/saved-posts';

const saved = (n: number): Post => postFixture(n, {body: `Saved post ${n}`, viewer: {saved: true}});

/** Pages of saved posts, `pageSize` at a time, the cursor being the next page's number. */
function pages(posts: Post[], pageSize = 20): MockHandler {
  return ({url}) => {
    const page = Number(url.searchParams.get('cursor') ?? '0');
    const items = posts.slice(page * pageSize, (page + 1) * pageSize);
    const more = (page + 1) * pageSize < posts.length;
    return json({items, nextCursor: more ? String(page + 1) : null});
  };
}

describe('Saved page', () => {
  it('lists the reader’s saved posts, most recently saved first', async () => {
    renderApp('/saved', {routes: {[SAVED]: pages([saved(3), saved(1), saved(2)])}});

    expect(await screen.findByRole('heading', {level: 1, name: 'Saved'})).toBeDefined();
    const feed = await screen.findByRole('feed', {name: 'Saved posts'});
    const articles = within(feed).getAllByRole('article');
    expect(articles.map(article => within(article).getByText(/Saved post/).textContent)).toEqual([
      'Saved post 3',
      'Saved post 1',
      'Saved post 2'
    ]);
    expect(articles[0]?.getAttribute('aria-setsize')).toBe('3');
    expect(within(articles[0]!).getByText('Saved')).toBeDefined();
    expect(screen.getByText('Only you can see what you’ve saved.', {exact: false})).toBeDefined();
    expect(screen.queryByRole('button', {name: 'Show more saved posts'})).toBeNull();
  });

  it('says how to save a post when there are none', async () => {
    renderApp('/saved', {routes: {[SAVED]: pages([])}});

    expect(await screen.findByRole('heading', {name: 'Nothing saved yet'})).toBeDefined();
    expect(screen.queryByRole('feed')).toBeNull();
  });

  it('shows more when asked, and takes focus to the first new post', async () => {
    const posts = Array.from({length: 25}, (_, index) => saved(100 - index));
    const {user} = renderApp('/saved', {routes: {[SAVED]: pages(posts)}});

    const feed = await screen.findByRole('feed', {name: 'Saved posts'});
    expect(within(feed).getAllByRole('article')).toHaveLength(20);
    expect(within(feed).getAllByRole('article')[0]?.getAttribute('aria-setsize')).toBe('-1');
    await user.click(screen.getByRole('button', {name: 'Show more saved posts'}));

    await waitFor(() => expect(within(feed).getAllByRole('article')).toHaveLength(25));
    const first = within(feed).getAllByRole('article')[20];
    await waitFor(() => expect(document.activeElement).toBe(first));
    expect(screen.queryByRole('button', {name: 'Show more saved posts'})).toBeNull();
  });

  it('moves between posts with Page Down and Page Up', async () => {
    const {user} = renderApp('/saved', {routes: {[SAVED]: pages([saved(2), saved(1)])}});

    const feed = await screen.findByRole('feed', {name: 'Saved posts'});
    const [first, second] = within(feed).getAllByRole('article');
    first?.focus();
    await user.keyboard('{PageDown}');
    expect(document.activeElement).toBe(second);
    await user.keyboard('{PageUp}');
    expect(document.activeElement).toBe(first);
  });

  it('explains when the list can’t be loaded, and tries again', async () => {
    let fail = true;
    const {user} = renderApp('/saved', {
      routes: {
        [SAVED]: args => (fail ? problem(500, 'busy') : pages([saved(1)])(args))
      }
    });

    expect(
      await screen.findByRole('heading', {name: 'Your saved posts couldn’t be loaded'})
    ).toBeDefined();
    fail = false;
    await user.click(screen.getByRole('button', {name: 'Try again'}));
    expect(await screen.findByRole('feed', {name: 'Saved posts'})).toBeDefined();
  });

  it('keeps a post removed from Saved in place until the page is opened again', async () => {
    const post = saved(1);
    const {user} = renderApp('/saved', {
      routes: {
        [SAVED]: pages([post]),
        'DELETE /api/v1/posts/:id/save': () =>
          json({saved: false, following: false, muted: false})
      }
    });

    const feed = await screen.findByRole('feed', {name: 'Saved posts'});
    await user.click(within(feed).getByRole('button', {name: /Actions for the post/}));
    await user.click(await screen.findByRole('menuitem', {name: 'Remove from saved'}));

    const article = within(feed).getByRole('article');
    await waitFor(() => expect(within(article).queryByText('Saved')).toBeNull());
    expect(within(feed).getAllByRole('article')).toHaveLength(1);
  });
});
