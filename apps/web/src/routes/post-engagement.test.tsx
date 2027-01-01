import {act, screen, within} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';
import {commentFixture, commentsPageFixture} from '../test/engagementFixtures';
import {owner, postFixture, summaryOf} from '../test/fixtures';
import {json, noContent} from '../test/mockApi';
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
