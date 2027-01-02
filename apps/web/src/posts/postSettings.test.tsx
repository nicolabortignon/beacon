import type {Post, PostSettings} from '@beacon/core';
import {useQuery} from '@tanstack/react-query';
import {screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {notificationKeys} from '../lib/notifications';
import {postQuery} from '../lib/posts';
import {lastAnnouncement} from '../test/announcements';
import {postFixture} from '../test/fixtures';
import {json, type MockHandler, problem} from '../test/mockApi';
import {renderComponent} from '../test/renderComponent';
import {PostCard} from './PostCard';

/** The post as the query cache has it, as pages show it: changes show as they're written. */
function CachedPost({id}: {id: string}) {
  const {data} = useQuery({...postQuery(id), staleTime: Infinity});
  return data ? <PostCard post={data} /> : null;
}

function renderPost(post: Post, routes: Record<string, MockHandler> = {}) {
  return renderComponent(<CachedPost id={post.id} />, {
    routes: {'GET /api/v1/posts/:id': () => json(post), ...routes}
  });
}

const settings = (fields: Partial<PostSettings> = {}): PostSettings => ({
  saved: false,
  following: false,
  muted: false,
  ...fields
});

/** A request that answers only when `answer` is called. */
function held() {
  let answer: (response: Response) => void = () => {};
  const handler: MockHandler = () =>
    new Promise<Response>(resolve => {
      answer = resolve;
    });
  return {handler, answer: (response: Response) => answer(response)};
}

async function openMenu(user: ReturnType<typeof renderComponent>['user']) {
  await user.click(await screen.findByRole('button', {name: /Actions for the post/}));
  return screen.findByRole('menu');
}

/**
 * Each item's name, as screen readers hear it: its label (its description is read after). The
 * reader's settings and what they may manage: "Report…", last on others' posts once the reader is
 * known, is PostCard.test.tsx's.
 */
const labels = (menu: HTMLElement) =>
  within(menu)
    .getAllByRole('menuitem')
    .filter(item => item.closest('[role="group"][aria-label="Report the post"]') === null)
    .map(item => {
      const ids = item.getAttribute('aria-labelledby')?.split(' ') ?? [];
      const named = ids.map(id => document.getElementById(id)?.textContent ?? '').join(' ');
      return named || item.textContent;
    });

describe('the post menu’s own settings', () => {
  it('gives every reader a menu to save, follow and mute, before what they may manage', async () => {
    const {user, unmount} = renderPost(postFixture(1));
    let menu = await openMenu(user);
    expect(labels(menu)).toEqual(['Save post', 'Follow post', 'Mute post']);
    expect(within(menu).getByRole('menuitem', {name: 'Mute post'}).textContent).toContain(
      'No notifications about this post, even mentions'
    );
    await user.keyboard('{Escape}');
    unmount();

    const {user: author} = renderPost(postFixture(2, {viewer: {canEdit: true, canDelete: true}}));
    menu = await openMenu(author);
    expect(labels(menu)).toEqual([
      'Save post',
      'Follow post',
      'Mute post',
      'Edit',
      'Delete…'
    ]);
  });

  it('words each item by what pressing it does, from the post’s state', async () => {
    const {user, unmount} = renderPost(postFixture(1, {viewer: {saved: true, following: true}}));
    expect(labels(await openMenu(user))).toEqual([
      'Remove from saved',
      'Unfollow post',
      'Mute post'
    ]);
    await user.keyboard('{Escape}');
    unmount();

    // While muted, only "Unmute post" speaks for notifications.
    const {user: again} = renderPost(postFixture(2, {viewer: {muted: true}}));
    expect(labels(await openMenu(again))).toEqual(['Save post', 'Unmute post']);
  });

  it('saves at once, and tells screen readers once the server has it', async () => {
    const save = held();
    const post = postFixture(1);
    const {api, user} = renderPost(post, {'PUT /api/v1/posts/:id/save': save.handler});

    await user.click(within(await openMenu(user)).getByRole('menuitem', {name: 'Save post'}));

    const card = await screen.findByRole('article');
    await waitFor(() => expect(within(card).getByText('Saved')).toBeDefined());
    expect(api.calls('PUT /api/v1/posts/:id/save')).toHaveLength(1);
    expect(lastAnnouncement() ?? '').not.toBe('Post saved.');
    save.answer(json(settings({saved: true})));
    await waitFor(() => expect(lastAnnouncement()).toBe('Post saved.'));
    expect(labels(await openMenu(user))[0]).toBe('Remove from saved');
  });

  it('puts it back and explains when the change fails', async () => {
    const post = postFixture(1);
    const {user} = renderPost(post, {
      'PUT /api/v1/posts/:id/save': () => problem(409, 'saved_limit')
    });

    await user.click(within(await openMenu(user)).getByRole('menuitem', {name: 'Save post'}));

    expect(
      await screen.findByText(
        'The post wasn’t saved. You’ve saved 5,000 posts, the most Beacon keeps. Remove some from Saved first.'
      )
    ).toBeDefined();
    const card = screen.getByRole('article');
    expect(within(card).queryByText('Saved')).toBeNull();
    expect(labels(await openMenu(user))[0]).toBe('Save post');
  });

  it('mutes, which unfollows, and takes the server’s answer when unmuting', async () => {
    const post = postFixture(1, {viewer: {following: true}});
    const {api, user} = renderPost(post, {
      'PUT /api/v1/posts/:id/mute': () => json(settings({muted: true})),
      // They wrote it or commented on it, so the server follows it again.
      'DELETE /api/v1/posts/:id/mute': () => json(settings({following: true}))
    });

    await user.click(within(await openMenu(user)).getByRole('menuitem', {name: 'Mute post'}));
    await waitFor(() =>
      expect(lastAnnouncement()).toBe('Post muted. You won’t be notified about it.')
    );
    expect(labels(await openMenu(user))).toEqual(['Save post', 'Unmute post']);

    await user.click(screen.getByRole('menuitem', {name: 'Unmute post'}));
    await waitFor(() => expect(lastAnnouncement()).toBe('Post unmuted.'));
    expect(labels(await openMenu(user))).toEqual(['Save post', 'Unfollow post', 'Mute post']);
    expect(api.calls('PUT /api/v1/posts/:id/mute')).toHaveLength(1);
    expect(api.calls('DELETE /api/v1/posts/:id/mute')).toHaveLength(1);
  });

  it('marks a muted post “Muted”, saying what that means and where to undo it', async () => {
    const post = postFixture(1);
    const {user} = renderPost(post, {
      'PUT /api/v1/posts/:id/mute': () => json(settings({muted: true})),
      'DELETE /api/v1/posts/:id/mute': () => json(settings())
    });
    const card = await screen.findByRole('article');
    expect(within(card).queryByText('Muted')).toBeNull();

    await user.click(within(await openMenu(user)).getByRole('menuitem', {name: 'Mute post'}));
    const marker = await within(card).findByText('Muted');
    expect(marker.parentElement?.textContent).toBe(
      'Muted: you won’t be notified about this post. Unmute it from the post’s actions.'
    );

    await user.click(within(await openMenu(user)).getByRole('menuitem', {name: 'Unmute post'}));
    await waitFor(() => expect(within(card).queryByText('Muted')).toBeNull());
  });

  it('refreshes the notifications and their badges once muting or unmuting is made', async () => {
    const mute = held();
    const post = postFixture(1, {viewer: {following: true}});
    const {queryClient, user} = renderPost(post, {
      'PUT /api/v1/posts/:id/mute': mute.handler,
      'DELETE /api/v1/posts/:id/mute': () => json(settings({following: true})),
      'PUT /api/v1/posts/:id/save': () => json(settings({saved: true, following: true}))
    });
    const counts = notificationKeys.unreadCounts();
    const list = notificationKeys.list();
    const stale = () =>
      [counts, list].map(key => queryClient.getQueryState(key)?.isInvalidated ?? false);
    const fresh = () => {
      queryClient.setQueryData(counts, {notifications: 3, chat: 0});
      queryClient.setQueryData(list, {pages: [], pageParams: []});
    };
    fresh();

    // Saving changes nothing about notifications.
    await user.click(within(await openMenu(user)).getByRole('menuitem', {name: 'Save post'}));
    await waitFor(() => expect(lastAnnouncement()).toBe('Post saved.'));
    expect(stale()).toEqual([false, false]);

    // Muting hides what the post told: only once the server has it.
    await user.click(within(await openMenu(user)).getByRole('menuitem', {name: 'Mute post'}));
    expect(stale()).toEqual([false, false]);
    mute.answer(json(settings({saved: true, muted: true})));
    await waitFor(() => expect(stale()).toEqual([true, true]));

    // Unmuting shows it again.
    fresh();
    await user.click(within(await openMenu(user)).getByRole('menuitem', {name: 'Unmute post'}));
    await waitFor(() => expect(stale()).toEqual([true, true]));
  });

  it('still explains a failure when a change to another setting follows it', async () => {
    const save = held();
    const post = postFixture(1);
    const {user} = renderPost(post, {
      'PUT /api/v1/posts/:id/save': save.handler,
      'PUT /api/v1/posts/:id/follow': () => json(settings({following: true}))
    });

    await user.click(within(await openMenu(user)).getByRole('menuitem', {name: 'Save post'}));
    await user.click(within(await openMenu(user)).getByRole('menuitem', {name: 'Follow post'}));
    save.answer(problem(409, 'saved_limit'));

    expect(
      await screen.findByText(
        'The post wasn’t saved. You’ve saved 5,000 posts, the most Beacon keeps. Remove some from Saved first.'
      )
    ).toBeDefined();
    await waitFor(() =>
      expect(lastAnnouncement()).toBe('Following this post. You’ll be notified about new comments.')
    );
    const card = screen.getByRole('article');
    expect(within(card).queryByText('Saved')).toBeNull();
    expect(labels(await openMenu(user))).toEqual(['Save post', 'Unfollow post', 'Mute post']);
  });

  it('says nothing of a failure the person already undid', async () => {
    const save = held();
    const post = postFixture(1);
    const {user} = renderPost(post, {
      'PUT /api/v1/posts/:id/save': save.handler,
      'DELETE /api/v1/posts/:id/save': () => json(settings())
    });

    await user.click(within(await openMenu(user)).getByRole('menuitem', {name: 'Save post'}));
    await user.click(
      within(await openMenu(user)).getByRole('menuitem', {name: 'Remove from saved'})
    );
    save.answer(problem(409, 'saved_limit'));

    await waitFor(() => expect(lastAnnouncement()).toBe('Removed from saved.'));
    expect(screen.queryByText(/The post wasn’t saved/)).toBeNull();
    expect(labels(await openMenu(user))[0]).toBe('Save post');
  });

  it('follows and unfollows, saying what still reaches the reader', async () => {
    const post = postFixture(1);
    const {user} = renderPost(post, {
      'PUT /api/v1/posts/:id/follow': () => json(settings({following: true})),
      'DELETE /api/v1/posts/:id/follow': () => json(settings())
    });

    await user.click(within(await openMenu(user)).getByRole('menuitem', {name: 'Follow post'}));
    await waitFor(() =>
      expect(lastAnnouncement()).toBe(
        'Following this post. You’ll be notified about new comments.'
      )
    );
    await user.click(
      within(await openMenu(user)).getByRole('menuitem', {name: 'Unfollow post'})
    );
    await waitFor(() =>
      expect(lastAnnouncement()).toBe(
        'Unfollowed. You’ll still be notified about replies and mentions.'
      )
    );
  });
});
