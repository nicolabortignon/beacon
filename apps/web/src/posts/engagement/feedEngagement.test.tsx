import type {Post} from '@beacon/core';
import {screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {
  pollFixture,
  pollOptionId,
  pollOptionsFixture,
  postReactionsFixture,
  reactionsFixture
} from '../../test/engagementFixtures';
import {postFixture} from '../../test/fixtures';
import {json, type MockRoutes} from '../../test/mockApi';
import {renderApp} from '../../test/renderApp';

const REACT = 'PUT /api/v1/posts/:id/reaction';
const VOTE = 'PUT /api/v1/posts/:id/poll/votes';

const settle = () => new Promise(resolve => setTimeout(resolve, 20));

/**
 * The home feed with `post` in it, whose next request can be held (`refreshSlowly`) until
 * `release`, as a refresh the server is slow to answer.
 */
function renderFeed(post: Post, routes: MockRoutes) {
  const page = () => json({items: [post], nextCursor: null, seenPostId: null});
  let hold = false;
  let release: () => void = () => {};
  const rendered = renderApp('/', {
    routes: {
      'GET /api/v1/groups': () => json({items: [], nextCursor: null}),
      'GET /api/v1/feed': () => {
        if (!hold) return page();
        hold = false;
        return new Promise<Response>(resolve => {
          release = () => resolve(page());
        });
      },
      ...routes
    }
  });
  return {
    ...rendered,
    async refreshSlowly() {
      hold = true;
      void rendered.queryClient.refetchQueries({queryKey: ['feed']});
      await waitFor(() => expect(hold).toBe(false));
    },
    release: () => release()
  };
}

describe('engagement in a feed', () => {
  it('keeps a reaction when a refresh of the feed that began before it lands', async () => {
    const post = postFixture(1, {
      viewer: {canComment: true, canReact: true},
      reactions: postReactionsFixture({love: 1})
    });
    const {api, user, refreshSlowly, release} = renderFeed(post, {
      [REACT]: () => json(reactionsFixture({love: 1, like: 1}, 'like'))
    });
    const like = await screen.findByRole('button', {name: 'Like'});
    await refreshSlowly();

    await user.click(like);
    await waitFor(() => expect(api.calls(REACT)).toHaveLength(1));
    await settle();
    release();
    await settle();

    expect(screen.getByRole('button', {name: 'Like'}).getAttribute('aria-pressed')).toBe('true');
  });

  it('keeps a vote when a refresh of the feed that began before it lands', async () => {
    const poll = pollFixture({options: pollOptionsFixture([1, 0], ['Park', 'Rooftop'])});
    const voted = {
      ...poll,
      options: pollOptionsFixture([1, 1], ['Park', 'Rooftop']),
      voterCount: 2,
      viewerVotes: [pollOptionId(2)]
    };
    const post = postFixture(1, {body: 'Where should the party be?', poll});
    const {api, user, refreshSlowly, release} = renderFeed(post, {[VOTE]: () => json(voted)});
    await user.click(await screen.findByRole('radio', {name: 'Rooftop'}));
    await refreshSlowly();

    await user.click(screen.getByRole('button', {name: 'Vote'}));
    await waitFor(() => expect(api.calls(VOTE)).toHaveLength(1));
    await waitFor(() => expect(screen.queryByRole('radiogroup')).toBeNull());
    release();
    await settle();

    expect(screen.queryByRole('radiogroup')).toBeNull();
    const results = screen.getByRole('list', {name: 'Results'});
    expect(within(results).getAllByRole('listitem')[1]?.textContent).toContain('your vote');
  });
});
