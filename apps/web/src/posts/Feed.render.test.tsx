import {act, screen, within} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';
import {postHref} from '../lib/links';
import {storePost} from '../lib/posts';
import {postsFixture} from '../test/fixtures';
import {json, noContent} from '../test/mockApi';
import {renderApp} from '../test/renderApp';

/** How often each post's time was rendered, by the post's address: once per render of its card. */
const renders = vi.hoisted(() => new Map<string, number>());

vi.mock('./RelativeTime', async importOriginal => {
  const actual = await importOriginal<typeof import('./RelativeTime')>();
  return {
    ...actual,
    RelativeTime: (props: Parameters<typeof actual.RelativeTime>[0]) => {
      renders.set(props.href, (renders.get(props.href) ?? 0) + 1);
      return actual.RelativeTime(props);
    }
  };
});

describe('a feed', () => {
  it('re-renders only the post that changed', async () => {
    const posts = postsFixture(3, 3);
    const {queryClient} = renderApp('/', {
      routes: {
        'GET /api/v1/feed': () => json({items: posts, nextCursor: null, seenPostId: null}),
        'POST /api/v1/feed/seen': () => noContent()
      }
    });
    const feed = await screen.findByRole('feed', {name: 'Home feed'});
    expect(within(feed).getAllByRole('article')).toHaveLength(3);
    renders.clear();

    act(() => storePost(queryClient, {...posts[1]!, body: 'Edited text'}));

    expect(await within(feed).findByText('Edited text')).toBeDefined();
    expect(renders.get(postHref(posts[1]!.id))).toBeGreaterThan(0);
    expect(renders.get(postHref(posts[0]!.id)) ?? 0).toBe(0);
    expect(renders.get(postHref(posts[2]!.id)) ?? 0).toBe(0);
  });
});
