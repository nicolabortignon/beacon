import type {Comment} from '@beacon/core';
import {act, screen, waitFor, within} from '@testing-library/react';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {commentFixture, commentsPageFixture} from '../test/engagementFixtures';
import {latestSocket} from '../test/fakeWebSocket';
import {design, member, owner, postFixture, summaryOf} from '../test/fixtures';
import {json, noContent, problem} from '../test/mockApi';
import {renderApp} from '../test/renderApp';

describe('a single post’s engagement', () => {
  it('shows the comments expanded, without waiting to be asked', async () => {
    const post = postFixture(7, {commentCount: 1, viewer: {canComment: true}});
    renderApp(`/posts/${post.id}`, {
      routes: {
        'GET /api/v1/posts/:id': () => json(post),
        'GET /api/v1/posts/:id/comments': () =>
          json(commentsPageFixture([commentFixture(1, {postId: post.id, body: 'First!'})]))
      }
    });

    const comments = await screen.findByRole('region', {
      name: 'Comments on the post by Theo Mensah'
    });
    expect(await within(comments).findByText('First!')).toBeDefined();
    expect(screen.getByRole('button', {name: '1 comment'}).getAttribute('aria-expanded')).toBe(
      'true'
    );
  });

  it('reports the post as seen when its page opens', async () => {
    vi.useFakeTimers({shouldAdvanceTime: true});
    try {
      const post = postFixture(7);
      const {api} = renderApp(`/posts/${post.id}`, {
        routes: {
          'GET /api/v1/posts/:id': () => json(post),
          'POST /api/v1/post-views': () => noContent()
        }
      });

      await screen.findByRole('article');
      await act(() => vi.advanceTimersByTimeAsync(5000));

      expect(api.calls('POST /api/v1/post-views').map(request => request.body)).toEqual([
        {postIds: [post.id]}
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('doesn’t report the reader’s own post', async () => {
    vi.useFakeTimers({shouldAdvanceTime: true});
    try {
      const post = postFixture(7, {author: summaryOf(owner)});
      const {api} = renderApp(`/posts/${post.id}`, {
        routes: {'GET /api/v1/posts/:id': () => json(post)}
      });

      await screen.findByRole('article');
      await act(() => vi.advanceTimersByTimeAsync(10_000));

      expect(api.calls('POST /api/v1/post-views')).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('a single post, live', () => {
  // Tabs wait a random part of a second before loading comments again, so that everyone's don't
  // ask at once (live/routing.ts). Here they load at once.
  beforeEach(() => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
  });

  const post = postFixture(7, {commentCount: 2, viewer: {canComment: true}});

  /** The post's page with `comments()` under it, and the realtime stream live. */
  async function renderLive(comments: () => Comment[]) {
    const rendered = renderApp(`/posts/${post.id}`, {
      routes: {
        'GET /api/v1/posts/:id': () => json(post),
        'GET /api/v1/posts/:id/comments': () => json(commentsPageFixture(comments()))
      }
    });
    const region = await screen.findByRole('region', {
      name: 'Comments on the post by Theo Mensah'
    });
    await within(region).findByText('First!');
    latestSocket().ready();
    return {...rendered, region};
  }

  const first = commentFixture(1, {postId: post.id, body: 'First!'});
  const second = commentFixture(2, {postId: post.id, body: 'Second!'});
  const third = commentFixture(3, {postId: post.id, body: 'Third!'});

  it('shows a comment in the open thread as it’s written, leaving focus where it is', async () => {
    let comments = [first, second];
    const {region} = await renderLive(() => comments);
    const count = screen.getByRole('button', {name: '2 comments'});
    act(() => count.focus());

    comments = [first, second, third];
    latestSocket().send('comment.created', {
      commentId: third.id,
      postId: post.id,
      groupId: design.id,
      parentId: null,
      authorId: member.id,
      commentCount: 3
    });

    expect(await within(region).findByText('Third!')).toBeDefined();
    const bodies = within(within(region).getByRole('list', {name: 'Comments'}))
      .getAllByRole('listitem')
      .map(item => item.textContent);
    expect(bodies.at(-1)).toContain('Third!');
    expect(screen.getByRole('button', {name: '3 comments'})).toBe(count);
    expect(document.activeElement).toBe(count);
  });

  it('takes away a comment someone deleted, and focus goes to the next', async () => {
    const {region} = await renderLive(() => [first, second]);
    const [firstItem, secondItem] = within(
      within(region).getByRole('list', {name: 'Comments'})
    ).getAllByRole('listitem');
    act(() => within(firstItem!).getAllByRole('link')[0]!.focus());

    latestSocket().send('comment.deleted', {
      commentId: first.id,
      postId: post.id,
      groupId: design.id,
      commentCount: 1,
      removedByModerator: false
    });

    await waitFor(() => expect(within(region).queryByText('First!')).toBeNull());
    await waitFor(() => expect(secondItem!.contains(document.activeElement)).toBe(true));
    expect(screen.getByRole('button', {name: '1 comment'})).toBeDefined();
  });

  it('turns a comment a moderator removed into its tombstone, which takes focus', async () => {
    const {region} = await renderLive(() => [first, second]);
    const [firstItem] = within(
      within(region).getByRole('list', {name: 'Comments'})
    ).getAllByRole('listitem');
    act(() => within(firstItem!).getAllByRole('link')[0]!.focus());

    latestSocket().send('comment.deleted', {
      commentId: first.id,
      postId: post.id,
      groupId: design.id,
      commentCount: 1,
      removedByModerator: true
    });

    await waitFor(() => expect(within(region).queryByText('First!')).toBeNull());
    expect(within(firstItem!).getByText('Removed by a moderator')).toBeDefined();
    await waitFor(() =>
      expect(document.activeElement).toBe(firstItem!.querySelector('[data-comment-tombstone]'))
    );
    expect(screen.getByRole('button', {name: '1 comment'})).toBeDefined();
  });

  it('says so when someone deletes the post', async () => {
    const {api} = await renderLive(() => [first, second]);
    api.on('GET /api/v1/posts/:id', () => problem(404, 'not_found'));

    latestSocket().send('post.deleted', {postId: post.id, groupId: design.id});

    expect(
      await screen.findByRole('heading', {level: 1, name: 'This post isn’t available'})
    ).toBeDefined();
  });
});
