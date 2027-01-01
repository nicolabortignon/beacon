import type {Post, PublishAnnouncementRequest, User} from '@beacon/core';
import {act, screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {authorsAnnouncementFixture, pendingFixture} from '../test/announcementFixtures';
import {
  admin,
  design,
  everyone,
  groupRefOf,
  groupSummaryOf,
  member,
  postFixture,
  postId,
  summaryOf
} from '../test/fixtures';
import {json, type MockRoutes, problem} from '../test/mockApi';
import {renderApp} from '../test/renderApp';

const PUBLISH = 'POST /api/v1/announcements';

/** The admin's own post in the company group, unless `fields` say otherwise. */
const ownPost = (fields: Parameters<typeof postFixture>[1] = {}) =>
  postFixture(1, {author: summaryOf(admin), group: groupRefOf(everyone), ...fields});

function renderPost(
  post: Post,
  {
    user = admin,
    viewerCanPublish = true,
    routes = {}
  }: {user?: User; viewerCanPublish?: boolean; routes?: MockRoutes} = {}
) {
  return renderApp(`/posts/${post.id}`, {
    user,
    routes: {
      'GET /api/v1/posts/:id': () => json(post),
      'GET /api/v1/posts/:id/comments': () => json({items: [], nextCursor: null}),
      'GET /api/v1/groups': () =>
        json({items: [everyone, design].map(groupSummaryOf), nextCursor: null}),
      'GET /api/v1/announcements/pending': () => json(pendingFixture([], viewerCanPublish)),
      'GET /api/v1/announcements/:id': () => json(authorsAnnouncementFixture(1)),
      'GET /api/v1/announcements/:id/acknowledgements': () =>
        json({items: [], nextCursor: null, total: 0}),
      ...routes
    }
  });
}

/** Resolves when `release` is called: a request still on its way. */
function held() {
  let release: () => void = () => {};
  const until = new Promise<void>(resolve => {
    release = resolve;
  });
  return {until, release};
}

const menuButton = () => screen.findByRole('button', {name: /^Actions for the post/});

async function openDialog(user: ReturnType<typeof renderPost>['user']) {
  await user.click(await menuButton());
  await user.click(await screen.findByRole('menuitem', {name: 'Make an announcement…'}));
  return screen.findByRole('dialog', {name: 'Make an announcement'});
}

describe('making an announcement', () => {
  it('is offered on the reader’s own company group posts, when they may publish', async () => {
    const {user} = renderPost(ownPost());

    await user.click(await menuButton());

    expect(await screen.findByRole('menuitem', {name: 'Make an announcement…'})).toBeDefined();
  });

  it('isn’t offered on someone else’s post', async () => {
    const {user, api} = renderPost(ownPost({author: summaryOf(member), viewer: {canDelete: true}}));

    await user.click(await menuButton());

    await screen.findByRole('menuitem', {name: 'Delete…'});
    expect(screen.queryByRole('menuitem', {name: 'Make an announcement…'})).toBeNull();
    expect(api.calls('GET /api/v1/announcements/pending')).toHaveLength(0);
  });

  it('isn’t offered outside the company group', async () => {
    const {user} = renderPost(ownPost({group: groupRefOf(design), viewer: {canDelete: true}}));

    await user.click(await menuButton());

    await screen.findByRole('menuitem', {name: 'Delete…'});
    expect(screen.queryByRole('menuitem', {name: 'Make an announcement…'})).toBeNull();
  });

  it('isn’t offered to those the server says may not publish', async () => {
    const {user, api} = renderPost(ownPost({viewer: {canDelete: true}}), {
      viewerCanPublish: false
    });

    await waitFor(() => expect(api.calls('GET /api/v1/announcements/pending')).toHaveLength(1));
    await user.click(await menuButton());

    await screen.findByRole('menuitem', {name: 'Delete…'});
    expect(screen.queryByRole('menuitem', {name: 'Make an announcement…'})).toBeNull();
  });

  it('publishes with a title, asking everyone to acknowledge, then opens the report', async () => {
    const published = authorsAnnouncementFixture(1, {title: 'Office move'});
    const {user, api, router} = renderPost(ownPost(), {
      routes: {
        [PUBLISH]: () => json(published, {status: 201}),
        'GET /api/v1/announcements/:id': () => json(published)
      }
    });
    const dialog = await openDialog(user);
    const acknowledge = within(dialog).getByRole('switch', {name: 'Ask everyone to acknowledge'});
    expect((acknowledge as HTMLInputElement).checked).toBe(true);

    await user.type(within(dialog).getByRole('textbox', {name: 'Title'}), '  Office move ');
    await user.click(within(dialog).getByRole('button', {name: 'Publish'}));

    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/announcements/${published.id}`)
    );
    expect(api.calls(PUBLISH).map(request => request.body)).toEqual([
      {postId: postId(1), title: 'Office move', requiresAcknowledgement: true}
    ] satisfies PublishAnnouncementRequest[]);
    expect(await screen.findByText('Announcement published.')).toBeDefined();
    expect(await screen.findByRole('heading', {level: 1, name: 'Office move'})).toBeDefined();
  });

  it('publishes one that people dismiss instead', async () => {
    const {user, api} = renderPost(ownPost(), {
      routes: {[PUBLISH]: () => json(authorsAnnouncementFixture(1), {status: 201})}
    });
    const dialog = await openDialog(user);

    await user.type(within(dialog).getByRole('textbox', {name: 'Title'}), 'Office move');
    await user.click(within(dialog).getByRole('switch', {name: 'Ask everyone to acknowledge'}));
    await user.click(within(dialog).getByRole('button', {name: 'Publish'}));

    await waitFor(() => expect(api.calls(PUBLISH)).toHaveLength(1));
    expect(api.calls(PUBLISH)[0]?.body).toMatchObject({requiresAcknowledgement: false});
  });

  it('asks for a title of at most 120 characters before sending', async () => {
    const {user, api} = renderPost(ownPost());
    const dialog = await openDialog(user);
    const title = within(dialog).getByRole('textbox', {name: 'Title'});

    await user.click(within(dialog).getByRole('button', {name: 'Publish'}));

    expect(await within(dialog).findByText('Enter a title.')).toBeDefined();
    expect(document.activeElement).toBe(title);

    await user.type(title, 'a'.repeat(121));
    await user.click(within(dialog).getByRole('button', {name: 'Publish'}));

    expect(await within(dialog).findByText('Use 120 characters or fewer.')).toBeDefined();
    expect(api.calls(PUBLISH)).toHaveLength(0);
  });

  it.each([
    {
      code: 'announcement_exists',
      answer: () => problem(409, 'announcement_exists'),
      message:
        'This post is already an announcement. To publish it again, unpublish the current one first.'
    },
    {
      code: 'announcement_limit',
      answer: () => problem(409, 'announcement_limit'),
      message: 'There are already 3 live announcements. End one before publishing another.'
    },
    {
      code: 'rate_limited',
      answer: () => problem(429, 'rate_limited', {}, {'Retry-After': '1200'}),
      message: 'You can publish 10 announcements an hour. Try again in 20 minutes.'
    },
    {
      code: 'forbidden',
      answer: () => problem(403, 'forbidden'),
      message:
        'Only your organisation’s owners and admins can make announcements, from their own posts in the company group.'
    }
  ])('explains $code in an alert that takes focus', async ({answer, message}) => {
    const {user} = renderPost(ownPost(), {routes: {[PUBLISH]: answer}});
    const dialog = await openDialog(user);

    await user.type(within(dialog).getByRole('textbox', {name: 'Title'}), 'Office move');
    await user.click(within(dialog).getByRole('button', {name: 'Publish'}));

    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toBe(message);
    await waitFor(() => expect(document.activeElement).toBe(alert));
    // The dialog stays, with what was typed.
    expect(
      (within(dialog).getByRole('textbox', {name: 'Title'}) as HTMLInputElement).value
    ).toBe('Office move');
  });

  it('can’t be cancelled while it’s being published', async () => {
    const answer = held();
    const published = authorsAnnouncementFixture(1, {title: 'Office move'});
    const {user, router} = renderPost(ownPost(), {
      routes: {
        [PUBLISH]: async () => {
          await answer.until;
          return json(published, {status: 201});
        },
        'GET /api/v1/announcements/:id': () => json(published)
      }
    });
    const dialog = await openDialog(user);
    await user.type(within(dialog).getByRole('textbox', {name: 'Title'}), 'Office move');

    await user.click(within(dialog).getByRole('button', {name: 'Publish'}));

    const cancel = within(dialog).getByRole('button', {name: 'Cancel'}) as HTMLButtonElement;
    await waitFor(() => expect(cancel.disabled).toBe(true));
    answer.release();
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/announcements/${published.id}`)
    );
  });

  it('stays on the post if the dialog was closed while publishing', async () => {
    const answer = held();
    const {user, router} = renderPost(ownPost(), {
      routes: {
        [PUBLISH]: async () => {
          await answer.until;
          return json(authorsAnnouncementFixture(1), {status: 201});
        }
      }
    });
    const dialog = await openDialog(user);
    await user.type(within(dialog).getByRole('textbox', {name: 'Title'}), 'Office move');
    await user.click(within(dialog).getByRole('button', {name: 'Publish'}));

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    answer.release();

    expect(await screen.findByText('Announcement published.')).toBeDefined();
    expect(router.state.location.pathname).toBe(`/posts/${postId(1)}`);
  });

  it('describes the title’s limit and what the switch means', async () => {
    const {user} = renderPost(ownPost());
    const dialog = await openDialog(user);
    const description = (element: HTMLElement) =>
      (element.getAttribute('aria-describedby') ?? '')
        .split(' ')
        .map(id => document.getElementById(id)?.textContent ?? '')
        .join(' ');
    const acknowledge = within(dialog).getByRole('switch', {name: 'Ask everyone to acknowledge'});

    expect(description(within(dialog).getByRole('textbox', {name: 'Title'}))).toContain(
      'up to 120 characters'
    );
    expect(description(acknowledge)).toBe(
      'Everyone sees “Acknowledge”, and you can see who has and who hasn’t.'
    );

    await user.click(acknowledge);

    expect(description(acknowledge)).toBe(
      'Everyone sees “Dismiss” instead, and you can see who has dismissed it.'
    );
  });

  it('doesn’t ask for the pending list again when a post’s menu appears after Home', async () => {
    const post = ownPost();
    const {api, router} = renderApp('/', {
      user: admin,
      routes: {
        'GET /api/v1/feed': () => json({items: [post], nextCursor: null, seenPostId: null}),
        'POST /api/v1/feed/seen': () => new Response(null, {status: 204}),
        'GET /api/v1/posts/:id': () => json(post),
        'GET /api/v1/posts/:id/comments': () => json({items: [], nextCursor: null}),
        'GET /api/v1/groups': () =>
          json({items: [everyone, design].map(groupSummaryOf), nextCursor: null}),
        'GET /api/v1/announcements/pending': () => json(pendingFixture([], true))
      }
    });
    await screen.findByRole('feed', {name: 'Home feed'});
    await waitFor(() => expect(api.calls('GET /api/v1/announcements/pending')).toHaveLength(1));

    await act(() => router.navigate({href: `/posts/${post.id}`}));

    // The post's menu offers publishing, from what Home already fetched.
    await menuButton();
    await act(() => new Promise(resolve => setTimeout(resolve, 20)));
    expect(api.calls('GET /api/v1/announcements/pending')).toHaveLength(1);
  });

  it('shows the server’s verdict on the title on the field', async () => {
    const {user} = renderPost(ownPost(), {
      routes: {
        [PUBLISH]: () =>
          problem(422, 'validation_failed', {
            errors: [{field: 'title', message: 'Remove invisible formatting characters.'}]
          })
      }
    });
    const dialog = await openDialog(user);
    const title = within(dialog).getByRole('textbox', {name: 'Title'});

    await user.type(title, 'Office move');
    await user.click(within(dialog).getByRole('button', {name: 'Publish'}));

    expect(
      await within(dialog).findByText('Remove invisible formatting characters.')
    ).toBeDefined();
    await waitFor(() => expect(document.activeElement).toBe(title));
  });

  it('starts afresh each time it opens', async () => {
    const {user} = renderPost(ownPost(), {
      routes: {[PUBLISH]: () => problem(409, 'announcement_limit')}
    });
    let dialog = await openDialog(user);
    await user.type(within(dialog).getByRole('textbox', {name: 'Title'}), 'Office move');
    await user.click(within(dialog).getByRole('button', {name: 'Publish'}));
    await within(dialog).findByRole('alert');
    await user.click(within(dialog).getByRole('button', {name: 'Cancel'}));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    dialog = await openDialog(user);

    expect((within(dialog).getByRole('textbox', {name: 'Title'}) as HTMLInputElement).value).toBe(
      ''
    );
    expect(within(dialog).queryByRole('alert')).toBeNull();
  });

  it('closes on Cancel without publishing', async () => {
    const {user, api} = renderPost(ownPost());
    const dialog = await openDialog(user);

    await user.click(within(dialog).getByRole('button', {name: 'Cancel'}));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.calls(PUBLISH)).toHaveLength(0);
  });
});
