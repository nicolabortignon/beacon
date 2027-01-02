import type {Post} from '@beacon/core';
import {useQuery} from '@tanstack/react-query';
import {act, screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';
import {postKeys, postQuery} from '../../lib/posts';
import {clearAccountData, sessionQueryKey, watchForSignOut} from '../../lib/session';
import {EDITOR_LOADS} from '../../test/editorLoads';
import {
  commentFixture,
  commentsPageFixture,
  pollFixture,
  pollOptionsFixture,
  postReactionsFixture,
  reactionsFixture
} from '../../test/engagementFixtures';
import {owner, postFixture, summaryOf} from '../../test/fixtures';
import {
  json,
  type MockRoutes,
  noContent,
  personPhoto,
  postWithFaces,
  problem
} from '../../test/mockApi';
import {renderComponent} from '../../test/renderComponent';
import {watchVisibility} from '../../test/visibility';
import {PostCard} from '../PostCard';
import {preloadCommentEditor} from './comments/LazyCommentEditor';

await preloadCommentEditor();

/** A post card as pages show one: from the query cache, so changes to it show. */
function CachedPostCard({postId}: {postId: string}) {
  const post = useQuery(postQuery(postId)).data;
  return post ? <PostCard post={post} /> : null;
}

function renderCard(post: Post, routes: MockRoutes = {}) {
  return renderComponent(<CachedPostCard postId={post.id} />, {
    routes: {'GET /api/v1/posts/:id': () => json(post), ...routes}
  });
}

const member = {canComment: true, canReact: true};

describe('post engagement', () => {
  it('shows nothing under a post nobody has engaged with and the reader can’t act on', async () => {
    renderCard(postFixture(1));

    const article = await screen.findByRole('article');
    // Only the post's menu, for the reader's own settings (save, follow, mute).
    const buttons = within(article).queryAllByRole('button');
    expect(buttons.map(button => button.getAttribute('aria-label'))).toEqual([
      'Actions for the post by Theo Mensah'
    ]);
  });

  it('shows the reactions, comment count and views under the post', async () => {
    renderCard(
      postFixture(1, {
        reactions: postReactionsFixture({like: 2, celebrate: 1}),
        commentCount: 4,
        seenCount: 9
      })
    );

    const article = await screen.findByRole('article');
    expect(
      within(article).getByRole('button', {name: '3 reactions: Like and Celebrate'})
    ).toBeDefined();
    expect(within(article).getByRole('button', {name: '4 comments'})).toBeDefined();
    expect(within(article).getByText('Seen by 9').tagName).toBe('SPAN');
    // A reader who isn't a member has nothing to press but these.
    expect(within(article).queryByRole('button', {name: 'Like'})).toBeNull();
    expect(within(article).queryByRole('button', {name: /^Comment on/})).toBeNull();
  });

  it('opens and closes the comments under the card', async () => {
    const {user, api} = renderCard(postFixture(1, {commentCount: 1}), {
      'GET /api/v1/posts/:id/comments': () => json(commentsPageFixture([commentFixture(1)]))
    });
    const toggle = await screen.findByRole('button', {name: '1 comment'});
    expect(toggle.getAttribute('aria-expanded')).toBe('false');

    await user.click(toggle);

    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const comments = await screen.findByRole('region', {name: 'Comments on the post by Theo Mensah'});
    expect(await within(comments).findByText('Comment number 1')).toBeDefined();
    expect(document.getElementById(toggle.getAttribute('aria-controls')!)?.contains(comments)).toBe(
      true
    );
    await user.click(toggle);
    expect(screen.queryByRole('region', {name: /^Comments on/})).toBeNull();
    expect(api.calls('GET /api/v1/posts/:id/comments')).toHaveLength(1);
  });

  it('takes the reader to the composer with Comment', async () => {
    const {user} = renderCard(postFixture(1, {viewer: member}), {
      'GET /api/v1/posts/:id/comments': () => json(commentsPageFixture([]))
    });

    await user.click(await screen.findByRole('button', {name: 'Comment on the post by Theo Mensah'}));

    const composer = await screen.findByRole('textbox', {name: 'Write a comment'}, EDITOR_LOADS);
    await waitFor(() => expect(document.activeElement).toBe(composer));
  });

  it('leaves focus on N comments when that opens them, even after Comment did', async () => {
    const {user} = renderCard(postFixture(1, {commentCount: 1, viewer: member}), {
      'GET /api/v1/posts/:id/comments': () => json(commentsPageFixture([commentFixture(1)]))
    });
    await user.click(await screen.findByRole('button', {name: 'Comment on the post by Theo Mensah'}));
    const composer = await screen.findByRole('textbox', {name: 'Write a comment'}, EDITOR_LOADS);
    await waitFor(() => expect(document.activeElement).toBe(composer));

    const toggle = screen.getByRole('button', {name: '1 comment'});
    await user.click(toggle);
    await user.click(toggle);

    await screen.findByRole('textbox', {name: 'Write a comment'}, EDITOR_LOADS);
    expect(document.activeElement).toBe(toggle);
  });

  it('reacts to the post at once, wherever the post is shown', async () => {
    const post = postFixture(1, {viewer: member, reactions: postReactionsFixture({love: 1})});
    const {user, api} = renderCard(post, {
      'PUT /api/v1/posts/:id/reaction': () => json(reactionsFixture({love: 1, like: 1}, 'like'))
    });

    await user.click(await screen.findByRole('button', {name: 'Like'}));

    expect(screen.getByRole('button', {name: '2 reactions: Like and Love'})).toBeDefined();
    expect(screen.getByRole('button', {name: 'Like'}).getAttribute('aria-pressed')).toBe('true');
    await waitFor(() => expect(api.calls('PUT /api/v1/posts/:id/reaction')).toHaveLength(1));
  });

  it('keeps a reaction when a refresh of the post that began before it lands', async () => {
    const post = postFixture(1, {viewer: member, reactions: postReactionsFixture({love: 1})});
    let gets = 0;
    let release: () => void = () => {};
    const {user, queryClient} = renderCard(post, {
      'GET /api/v1/posts/:id': () => {
        gets += 1;
        if (gets === 1) return json(post);
        return new Promise<Response>(resolve => {
          release = () => resolve(json(post));
        });
      },
      'PUT /api/v1/posts/:id/reaction': () => json(reactionsFixture({love: 1, like: 1}, 'like'))
    });
    const like = await screen.findByRole('button', {name: 'Like'});
    void queryClient.refetchQueries({queryKey: postKeys.detail(post.id)});
    await waitFor(() => expect(gets).toBe(2));

    await user.click(like);
    await waitFor(() =>
      expect(queryClient.getQueryData<Post>(postKeys.detail(post.id))?.reactions.total).toBe(2)
    );
    release();
    await new Promise(resolve => setTimeout(resolve, 20));

    expect(queryClient.getQueryData<Post>(postKeys.detail(post.id))?.reactions.viewerReaction).toBe(
      'like'
    );
    expect(screen.getByRole('button', {name: 'Like'}).getAttribute('aria-pressed')).toBe('true');
  });

  it('signs the reader out when a reaction finds their session has ended', async () => {
    const post = postFixture(1, {viewer: member});
    const {user, queryClient} = renderCard(post, {
      'PUT /api/v1/posts/:id/reaction': () => problem(401, 'unauthorized')
    });
    const signedOut = vi.fn();
    watchForSignOut(queryClient, signedOut);
    await waitFor(() => expect(queryClient.getQueryData(sessionQueryKey)).toBeDefined());

    await user.click(await screen.findByRole('button', {name: 'Like'}));

    await waitFor(() => expect(signedOut).toHaveBeenCalledTimes(1));
  });

  it('puts the post’s reactions back when the server refuses', async () => {
    const post = postFixture(1, {viewer: member, reactions: postReactionsFixture({love: 1})});
    const {user} = renderCard(post, {
      'PUT /api/v1/posts/:id/reaction': () => problem(403, 'forbidden')
    });

    await user.click(await screen.findByRole('button', {name: 'Like'}));

    await waitFor(() =>
      expect(screen.getByRole('button', {name: '1 reaction: Love'})).toBeDefined()
    );
    expect(screen.getByRole('button', {name: 'Like'}).getAttribute('aria-pressed')).toBe('false');
    expect(
      await screen.findByText('Your reaction wasn’t saved. Only members of the group can react.')
    ).toBeDefined();
  });

  it('lets those allowed open the list of who has seen the post', async () => {
    renderCard(postFixture(1, {seenCount: 2, viewer: {canSeeSeenBy: true}}));

    expect(await screen.findByRole('button', {name: 'Seen by 2'})).toBeDefined();
  });

  it('shows the last people to react, and to see it to those who may see who', async () => {
    renderCard(postWithFaces(1));

    const article = await screen.findByRole('article');
    const reactions = within(article).getByRole('button', {
      name: '14 reactions: Like, Celebrate and Love'
    });
    const seenBy = within(article).getByRole('button', {name: 'Seen by 57'});
    const faces = (button: HTMLElement) =>
      Array.from(button.querySelector('[role="group"]')?.children ?? []).map(
        person => person.querySelector('img')?.getAttribute('src') ?? person.textContent
      );
    // Maya's and Theo's photos and Priya's initial; two colleagues' photos and one's initial.
    expect(faces(reactions)).toEqual([personPhoto(11).thumb, 'P', personPhoto(13).thumb]);
    expect(faces(seenBy)).toEqual([personPhoto(21).thumb, 'C', personPhoto(23).thumb]);
  });

  it('shows everyone else the reactors’ faces, and “Seen by” as plain text', async () => {
    renderCard(postWithFaces(1, {photos: false, viewer: {canSeeSeenBy: false}}));

    const article = await screen.findByRole('article');
    const reactions = within(article).getByRole('button', {name: /^14 reactions/});
    expect(
      Array.from(reactions.querySelector('[role="group"]')?.children ?? []).map(
        person => person.textContent
      )
    ).toEqual(['M', 'P', 'T']);
    expect(within(article).getByText('Seen by 57').tagName).toBe('SPAN');
    // The faces are hidden from screen readers, so found by their role attribute.
    expect(article.querySelectorAll('[role="group"]')).toHaveLength(1);
  });

  it('shows no faces on a post kept from before them', async () => {
    const {recentlySeenBy: _seen, reactions, ...rest} = postWithFaces(1);
    const {recent: _recent, ...counts} = reactions;
    renderCard({...rest, reactions: counts} as Post);

    const article = await screen.findByRole('article');
    expect(within(article).getByRole('button', {name: /^14 reactions/})).toBeDefined();
    expect(within(article).getByRole('button', {name: 'Seen by 57'})).toBeDefined();
    expect(article.querySelector('[role="group"]')).toBeNull();
  });

  it('shows the faces the server answers a reaction with, the reader’s own first', async () => {
    const post = postWithFaces(1, {viewer: member});
    const answer = postReactionsFixture({like: 9, celebrate: 3, love: 2, insightful: 1}, 'like', [
      summaryOf(owner),
      ...post.reactions.recent.slice(0, 2)
    ]);
    const {user, queryClient} = renderCard(post, {
      'PUT /api/v1/posts/:id/reaction': () => json(answer)
    });

    await user.click(await screen.findByRole('button', {name: 'Like'}));

    await waitFor(() =>
      expect(queryClient.getQueryData<Post>(postKeys.detail(post.id))?.reactions).toEqual(answer)
    );
    const reactions = screen.getByRole('button', {name: /^15 reactions/});
    expect(
      Array.from(reactions.querySelector('[role="group"]')?.children ?? []).map(
        person => person.querySelector('img')?.getAttribute('src') ?? person.textContent
      )
    ).toEqual(['M', personPhoto(11).thumb, 'P']);
  });

  it('shows the poll, with the post’s text as its question', async () => {
    renderCard(
      postFixture(1, {
        body: 'Lunch?',
        viewer: member,
        poll: pollFixture({options: pollOptionsFixture([0, 0], ['Pizza', 'Salad'])})
      })
    );

    expect(await screen.findByRole('radiogroup', {name: 'Lunch?'})).toBeDefined();
  });

  it('offers Close poll to those allowed, and closes it after asking', async () => {
    const poll = pollFixture({options: pollOptionsFixture([1, 0]), viewer: {canClose: true}});
    const {user, api} = renderCard(postFixture(1, {poll}), {
      'POST /api/v1/posts/:id/poll/close': () =>
        json({...poll, closedAt: new Date().toISOString()})
    });

    await user.click(await screen.findByRole('button', {name: 'Actions for the post by Theo Mensah'}));
    await user.click(await screen.findByRole('menuitem', {name: 'Close poll…'}));
    const dialog = await screen.findByRole('alertdialog', {name: 'Close this poll?'});
    expect(api.calls('POST /api/v1/posts/:id/poll/close')).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', {name: 'Close poll'}));

    expect(await screen.findByText('Poll closed.')).toBeDefined();
    expect(await screen.findByText('1 vote · closed')).toBeDefined();
    // Closed polls can't be closed again.
    await user.click(screen.getByRole('button', {name: 'Actions for the post by Theo Mensah'}));
    expect(await screen.findByRole('menu')).toBeDefined();
    expect(screen.queryByRole('menuitem', {name: 'Close poll…'})).toBeNull();
  });

  it('keeps a poll closed when a refresh of the post that began before it lands', async () => {
    const poll = pollFixture({options: pollOptionsFixture([1, 0]), viewer: {canClose: true}});
    const post = postFixture(1, {poll});
    let gets = 0;
    let release: () => void = () => {};
    const {user, queryClient} = renderCard(post, {
      'GET /api/v1/posts/:id': () => {
        gets += 1;
        if (gets === 1) return json(post);
        // The poll as it was: still open.
        return new Promise<Response>(resolve => {
          release = () => resolve(json(post));
        });
      },
      'POST /api/v1/posts/:id/poll/close': () =>
        json({...poll, closedAt: new Date().toISOString()})
    });
    await user.click(await screen.findByRole('button', {name: 'Actions for the post by Theo Mensah'}));
    void queryClient.refetchQueries({queryKey: postKeys.detail(post.id)});
    await waitFor(() => expect(gets).toBe(2));

    await user.click(await screen.findByRole('menuitem', {name: 'Close poll…'}));
    const dialog = await screen.findByRole('alertdialog', {name: 'Close this poll?'});
    await user.click(within(dialog).getByRole('button', {name: 'Close poll'}));
    expect(await screen.findByText('1 vote · closed')).toBeDefined();
    release();
    await new Promise(resolve => setTimeout(resolve, 20));

    expect(screen.getByText('1 vote · closed')).toBeDefined();
    expect(queryClient.getQueryData<Post>(postKeys.detail(post.id))?.poll?.closedAt).not.toBeNull();
  });

  it('keeps Close poll from those who may not close it', async () => {
    const {user} = renderCard(postFixture(1, {poll: pollFixture(), viewer: {canDelete: true}}));

    await user.click(await screen.findByRole('button', {name: 'Actions for the post by Theo Mensah'}));

    const menu = await screen.findByRole('menu');
    const manage = within(menu).getByRole('group', {name: 'Manage the post'});
    expect(within(manage).getAllByRole('menuitem').map(item => item.textContent)).toEqual([
      'Delete…'
    ]);
  });
});

describe('view reporting', () => {
  it('reports a post once half of it has been on screen for a second, in the next batch', async () => {
    vi.useFakeTimers({shouldAdvanceTime: true});
    try {
      const visibility = watchVisibility();
      const post = postFixture(1);
      const {api} = renderCard(post, {'POST /api/v1/post-views': () => noContent()});
      const article = await screen.findByRole('article');
      await waitFor(() => expect(visibility.isWatched(article)).toBe(true));

      act(() => visibility.show(article, 0.6));
      act(() => void vi.advanceTimersByTime(1000));
      expect(api.calls('POST /api/v1/post-views')).toHaveLength(0);
      // Reported once a session, so it isn't watched any more.
      await waitFor(() => expect(visibility.isWatched(article)).toBe(false));
      await act(() => vi.advanceTimersByTimeAsync(5000));

      expect(api.calls('POST /api/v1/post-views').map(request => request.body)).toEqual([
        {postIds: [post.id]}
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('signs the reader out when a view report finds their session has ended', async () => {
    vi.useFakeTimers({shouldAdvanceTime: true});
    try {
      const visibility = watchVisibility();
      const {queryClient} = renderCard(postFixture(1), {
        'POST /api/v1/post-views': () => problem(401, 'unauthorized')
      });
      const signedOut = vi.fn();
      watchForSignOut(queryClient, signedOut);
      const article = await screen.findByRole('article');
      await waitFor(() => expect(visibility.isWatched(article)).toBe(true));

      act(() => visibility.show(article, 0.6));
      act(() => void vi.advanceTimersByTime(1000));
      await act(() => vi.advanceTimersByTimeAsync(5000));

      await waitFor(() => expect(signedOut).toHaveBeenCalledTimes(1));
    } finally {
      vi.useRealTimers();
    }
  });

  it('drops the views still waiting when the reader signs out', async () => {
    vi.useFakeTimers({shouldAdvanceTime: true});
    try {
      const visibility = watchVisibility();
      const {api, queryClient} = renderCard(postFixture(1), {
        'POST /api/v1/post-views': () => noContent()
      });
      const article = await screen.findByRole('article');
      await waitFor(() => expect(visibility.isWatched(article)).toBe(true));

      act(() => visibility.show(article, 0.6));
      act(() => void vi.advanceTimersByTime(1000));
      act(() => clearAccountData(queryClient));
      await act(() => vi.advanceTimersByTimeAsync(10_000));

      expect(api.calls('POST /api/v1/post-views')).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('never reports the reader’s own posts', async () => {
    vi.useFakeTimers({shouldAdvanceTime: true});
    try {
      const visibility = watchVisibility();
      const {api, queryClient} = renderCard(postFixture(1, {author: summaryOf(owner)}));
      const article = await screen.findByRole('article');
      // The reader (the owner) is known once the session has loaded.
      await waitFor(() => expect(queryClient.getQueryData(sessionQueryKey)).toBeDefined());

      act(() => visibility.show(article, 1));
      await act(() => vi.advanceTimersByTimeAsync(10_000));

      expect(visibility.isWatched(article)).toBe(false);
      expect(api.calls('POST /api/v1/post-views')).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
