// @vitest-environment jsdom
// useFeed against fake page loads: React runs it for real (jsdom), React Native's AppState and Expo
// Router's focus effect are small stand-ins, and each test answers requests when it chooses to.

import type { Post } from '@beacon/core';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiResult } from './api';
import { appEvents, type FeedScope } from './events';
import type { FeedPageData } from './feed';
import { useFeed, type UseFeedOptions } from './useFeed';
import { postPlaceholders, postViewer } from '../test/fixtures';

/** Screens the hook is focused on; `refocus()` blurs and focuses them again, as navigating back does. */
const focus = vi.hoisted(() => ({ screens: new Set<() => void>() }));

vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => undefined }) },
}));

vi.mock('expo-router', async () => {
  const React = await import('react');
  return {
    useFocusEffect(effect: () => undefined | (() => void)) {
      const [visit, setVisit] = React.useState(0);
      React.useEffect(() => {
        const refocus = () => setVisit((count) => count + 1);
        focus.screens.add(refocus);
        return () => {
          focus.screens.delete(refocus);
        };
      }, []);
      React.useEffect(() => effect(), [effect, visit]);
    },
  };
});

/** UUIDv7-shaped IDs that sort by `n`, like real post IDs sort by time. */
const pid = (n: number) => `01900000-0000-7000-8000-${String(n).padStart(12, '0')}`;

const post = (n: number, overrides: Partial<Post> = {}): Post => ({
  id: pid(n),
  group: { id: 'g-1', name: 'Design', privacy: 'open' },
  author: { id: 'u-1', displayName: 'Ada Lovelace', jobTitle: null, department: null },
  body: `Post ${n}`,
  createdAt: '2026-12-31T09:00:00Z',
  editedAt: null,
  pinned: false,
  ...postPlaceholders(),
  viewer: postViewer(),
  ...overrides,
});

const ids = (posts: readonly Post[]) => posts.map((p) => Number(p.id.slice(-12)));

const page = (posts: readonly Post[], extra: Partial<FeedPageData> = {}): ApiResult<FeedPageData> => ({
  ok: true,
  data: { items: posts, nextCursor: null, ...extra },
});

const forbidden: ApiResult<FeedPageData> = {
  ok: false,
  error: { kind: 'http', status: 403, code: 'forbidden', title: null, detail: null, fieldErrors: [], retryAfterSeconds: null },
};

interface Request {
  readonly cursor: string | null;
  readonly signal: AbortSignal;
  /** Answers the request, as the server would. */
  answer(result: ApiResult<FeedPageData>): Promise<void>;
}

/** A page loader whose requests wait until the test answers them; aborting one answers `aborted`. */
function createServer() {
  const requests: Request[] = [];
  const load = vi.fn(
    (cursor: string | null, signal: AbortSignal) =>
      new Promise<ApiResult<FeedPageData>>((resolve) => {
        signal.addEventListener('abort', () => resolve({ ok: false, error: { kind: 'aborted' } }));
        requests.push({
          cursor,
          signal,
          answer: (result) =>
            act(async () => {
              resolve(result);
            }),
        });
      }),
  );
  return {
    load,
    requests,
    /** The latest request, which is the one still waiting in most tests. */
    get last(): Request {
      const request = requests[requests.length - 1];
      if (request === undefined) throw new Error('No request was made');
      return request;
    },
  };
}

function renderFeed(options: Partial<UseFeedOptions> & { scope?: FeedScope } = {}) {
  const server = createServer();
  const markSeen = vi.fn();
  const hook = renderHook((props: Partial<UseFeedOptions>) => useFeed({ scope: { kind: 'home' }, load: server.load, markSeen, ...options, ...props }), {
    initialProps: {},
  });
  return { server, markSeen, hook, feed: () => hook.result.current };
}

/** Blurs and focuses the screen again, which checks for new posts. */
const refocus = () =>
  act(() => {
    for (const screen of focus.screens) screen();
  });

// Hooks from earlier tests would otherwise stay subscribed to the app-wide event bus.
afterEach(() => {
  cleanup();
  focus.screens.clear();
});

describe('useFeed', () => {
  it('loads the first page, then the next one near the end', async () => {
    const { server, feed } = renderFeed();
    expect(server.requests).toHaveLength(1);
    await server.last.answer(page([post(5), post(4)], { nextCursor: 'c2', seenPostId: null }));
    expect(ids(feed().state.items)).toEqual([5, 4]);

    act(() => feed().loadMore());
    expect(server.last.cursor).toBe('c2');
    await server.last.answer(page([post(3)]));
    expect(ids(feed().state.items)).toEqual([5, 4, 3]);
    expect(feed().state.status).toBe('done');
  });

  it('asks for the next page once when two calls arrive together, and finishes loading', async () => {
    const { server, feed } = renderFeed();
    await server.last.answer(page([post(5), post(4)], { nextCursor: 'c2' }));
    act(() => {
      feed().loadMore();
      feed().loadMore();
    });
    expect(server.requests.filter((request) => request.cursor === 'c2')).toHaveLength(1);
    await server.last.answer(page([post(3)]));
    expect(feed().state.status).toBe('done');
    expect(ids(feed().state.items)).toEqual([5, 4, 3]);
  });

  it('keeps a refresh going when the end of the list asks for more in the same moment', async () => {
    const { server, feed } = renderFeed();
    await server.last.answer(page([post(5), post(4)], { nextCursor: 'c2' }));
    act(() => {
      feed().refresh();
      feed().loadMore();
    });
    expect(server.last.cursor).toBeNull();
    await server.last.answer(page([post(6), post(5), post(4)], { nextCursor: 'c2' }));
    expect(feed().state.status).toBe('done');
    expect(ids(feed().state.items)).toEqual([6, 5, 4]);
  });

  describe('moving the home feed’s marker', () => {
    it('sends the newest post from the server once it has been shown', async () => {
      const { server, feed, markSeen } = renderFeed();
      await server.last.answer(page([post(10), post(9)], { seenPostId: pid(8) }));
      act(() => feed().postsShown([pid(9)]));
      expect(markSeen).not.toHaveBeenCalled();
      act(() => feed().postsShown([pid(10), pid(9)]));
      expect(markSeen).toHaveBeenCalledWith(pid(10));
    });

    it('never passes posts that haven’t loaded yet because the person’s own new post is on top', async () => {
      const { server, feed, markSeen } = renderFeed();
      await server.last.answer(page([post(10)], { seenPostId: pid(9) }));
      // A colleague posts 11, which this feed hasn't loaded; then the person posts 12.
      act(() => appEvents.emit({ type: 'post-created', post: post(12) }));
      act(() => feed().postsShown([pid(12)]));
      expect(markSeen).not.toHaveBeenCalled();
      act(() => feed().postsShown([pid(12), pid(10)]));
      expect(markSeen).toHaveBeenCalledTimes(1);
      expect(markSeen).toHaveBeenCalledWith(pid(10));
    });
  });

  it('loads nothing while disabled', () => {
    const { server } = renderFeed({ enabled: false });
    expect(server.requests).toHaveLength(0);
  });

  it('checks for new posts when the screen comes back into focus, and holds them behind "New posts"', async () => {
    const { server, feed } = renderFeed();
    await server.last.answer(page([post(5), post(4)]));
    await refocus();
    expect(server.requests).toHaveLength(2);
    await server.last.answer(page([post(6), post(5), post(4)]));
    expect(ids(feed().state.items)).toEqual([5, 4]);
    expect(feed().state.pending).not.toBeNull();
  });

  describe('a check still running when something changes is dropped', () => {
    it('so a post the person deleted doesn’t come back behind "New posts"', async () => {
      const { server, feed } = renderFeed();
      await server.last.answer(page([post(5), post(4), post(3)]));
      await refocus();
      const check = server.last;
      act(() => appEvents.emit({ type: 'post-removed', postId: pid(4) }));
      await check.answer(page([post(5), post(4), post(3)]));
      expect(feed().state.pending).toBeNull();
      expect(ids(feed().state.items)).toEqual([5, 3]);
    });

    it('so a post the person pinned stays pinned', async () => {
      const { server, feed } = renderFeed();
      await server.last.answer(page([post(5), post(4)]));
      await refocus();
      const check = server.last;
      act(() => appEvents.emit({ type: 'post-updated', post: post(4, { pinned: true }) }));
      await check.answer(page([post(5), post(4)]));
      expect(feed().state.items.find((item) => item.id === pid(4))?.pinned).toBe(true);
    });

    it('so a refresh that started after it has the last word', async () => {
      const { server, feed } = renderFeed();
      await server.last.answer(page([post(6), post(5), post(4)]));
      await refocus();
      const check = server.last;
      act(() => {
        feed().refresh();
      });
      await server.last.answer(page([post(6), post(4)]));
      await check.answer(page([post(6), post(5), post(4)]));
      expect(feed().state.pending).toBeNull();
      expect(ids(feed().state.items)).toEqual([6, 4]);
    });
  });

  it('starts again when a check finds the feed can no longer be read', async () => {
    const { server, feed } = renderFeed({ scope: { kind: 'group', groupId: 'g-1' }, pinnedSection: true, markSeen: undefined });
    await server.last.answer(page([post(5), post(4)], { pinned: [post(3, { pinned: true })] }));
    await refocus();
    await server.last.answer(forbidden);
    expect(server.requests).toHaveLength(3);
    expect(server.last.cursor).toBeNull();
    expect(feed().state).toMatchObject({ loaded: false, items: [], pinned: [] });
    await server.last.answer(forbidden);
    expect(feed().state).toMatchObject({ loaded: false, status: 'error', error: { status: 403 } });
  });

  it('leaves the feed alone when a check is answered 403 by something other than Beacon', async () => {
    const onUnreadable = vi.fn();
    const { server, feed } = renderFeed({ scope: { kind: 'group', groupId: 'g-1' }, markSeen: undefined, onUnreadable });
    await server.last.answer(page([post(5), post(4)]));
    await refocus();
    await server.last.answer({ ok: false, error: { kind: 'http', status: 403, code: null, title: null, detail: null, fieldErrors: [], retryAfterSeconds: null } });
    expect(server.requests).toHaveLength(2);
    expect(ids(feed().state.items)).toEqual([5, 4]);
    expect(onUnreadable).not.toHaveBeenCalled();
  });

  it('leaves a group’s own feed alone when the person leaves: the screen reloads it once, when the role changes', async () => {
    const { server, feed } = renderFeed({ scope: { kind: 'group', groupId: 'g-1' }, pinnedSection: true, markSeen: undefined });
    await server.last.answer(page([post(5), post(4)]));
    act(() => appEvents.emit({ type: 'group-left', groupId: 'g-1' }));
    expect(server.requests).toHaveLength(1);
    expect(ids(feed().state.items)).toEqual([5, 4]);
  });

  it('doesn’t start the first page again while one is already loading', async () => {
    const { server, feed } = renderFeed();
    await server.last.answer(page([post(5), post(4)]));
    act(() => {
      feed().refresh();
    });
    act(() => {
      feed().reload();
    });
    expect(server.requests).toHaveLength(2);
    expect(server.last.signal.aborted).toBe(false);
  });

  it('tells the screen when a check finds the feed can no longer be read, so it can update the rest', async () => {
    const onUnreadable = vi.fn();
    const { server } = renderFeed({ scope: { kind: 'group', groupId: 'g-1' }, markSeen: undefined, onUnreadable });
    await server.last.answer(page([post(5), post(4)]));
    await refocus();
    await server.last.answer(forbidden);
    expect(onUnreadable).toHaveBeenCalledTimes(1);
  });

  it('applies the person’s own changes from other screens', async () => {
    const { server, feed } = renderFeed();
    await server.last.answer(page([post(5), post(4)]));
    act(() => appEvents.emit({ type: 'post-removed', postId: pid(4) }));
    expect(ids(feed().state.items)).toEqual([5]);
  });

  it('checks nothing in the background for Saved, whose order isn’t the posts’ order, and still takes changes', async () => {
    const { server, feed } = renderFeed({ scope: { kind: 'saved' }, backgroundChecks: false, markSeen: undefined });
    // Most recently saved first: an older post saved last comes first.
    await server.last.answer(page([post(2), post(9)]));
    await refocus();
    expect(server.requests).toHaveLength(1);
    const viewer = postViewer({ saved: false });
    act(() => appEvents.emit({ type: 'post-patched', postId: pid(2), patch: { viewer } }));
    expect(feed().state.items[0]?.viewer.saved).toBe(false);
    expect(ids(feed().state.items)).toEqual([2, 9]);
  });
});

