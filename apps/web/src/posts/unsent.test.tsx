import {IDEMPOTENCY_KEY_HEADER} from '@beacon/core';
import {act, screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {EDITOR_LOADS} from '../test/editorLoads';
import {
  design,
  groupRefOf,
  groupSummaryOf,
  owner,
  postFixture,
  summaryOf
} from '../test/fixtures';
import {json, type MockHandler, type MockRequest, noContent, problem} from '../test/mockApi';
import {renderApp} from '../test/renderApp';

const CREATE = 'POST /api/v1/groups/:id/posts';
const sendShortcut = '{Control>}{Enter}{/Control}';

/** The server's answer to a new post. */
function created({body}: MockRequest, n = 50) {
  return json(
    postFixture(n, {
      body: (body as {body: string}).body,
      author: summaryOf(owner),
      group: groupRefOf(design),
      viewer: {canEdit: true, canDelete: true}
    }),
    {status: 201}
  );
}

/** A request the test answers when it chooses. */
function deferred() {
  const answers: ((response: Response) => void)[] = [];
  const handler: MockHandler = () => new Promise<Response>(resolve => answers.push(resolve));
  return {handler, answer: (index: number, response: Response) => answers[index]?.(response)};
}

function renderHome(create: MockHandler) {
  return renderApp('/', {
    routes: {
      'GET /api/v1/groups': () => json({items: [groupSummaryOf(design)], nextCursor: null}),
      'GET /api/v1/groups/:id': () => json(design),
      'GET /api/v1/feed': () => json({items: [postFixture(1)], nextCursor: null, seenPostId: null}),
      'POST /api/v1/feed/seen': () => noContent(),
      [CREATE]: create
    }
  });
}

const homeFeed = () => screen.findByRole('feed', {name: 'Home feed'});
const composer = () => screen.findByRole('textbox', {name: 'Write a post'}, EDITOR_LOADS);
const keysSent = (api: ReturnType<typeof renderApp>['api']) =>
  api.calls(CREATE).map(request => request.headers.get(IDEMPOTENCY_KEY_HEADER));

/** Answers each try as scripted, in order, then publishes. */
function scripted(answers: (() => Response)[]): MockHandler {
  let attempt = 0;
  return request => {
    const answer = answers[attempt++];
    return answer ? answer() : created(request);
  };
}

describe('a post whose earlier try may have been posted', () => {
  const unclear = () => new Response(null, {status: 503});

  // A refusal only says that try wasn't posted; the unclear one before it may still have been.
  for (const [status, code] of [
    [429, 'rate_limited'],
    [404, 'not_found'],
    [403, 'forbidden'],
    [409, 'group_archived']
  ] as const) {
    it(`keeps its key when a try after it is refused with ${status}`, async () => {
      const {api, user} = renderHome(scripted([unclear, () => problem(status, code)]));
      const feed = await homeFeed();
      await user.click(await composer());
      await user.keyboard(`Launch day!${sendShortcut}`);
      await user.click(await within(feed).findByRole('button', {name: 'Retry'}));
      await waitFor(() => expect(api.calls(CREATE)).toHaveLength(2));

      await user.click(await within(feed).findByRole('button', {name: 'Retry'}));

      await waitFor(() => expect(api.calls(CREATE)).toHaveLength(3));
      expect(new Set(keysSent(api)).size).toBe(1);
    });
  }

  it('still asks before sending changed text, after a refusal since', async () => {
    const {api, user} = renderHome(scripted([unclear, () => problem(429, 'rate_limited')]));
    const feed = await homeFeed();
    await user.click(await composer());
    await user.keyboard(`Launch day!${sendShortcut}`);
    await user.click(await within(feed).findByRole('button', {name: 'Retry'}));
    await waitFor(() => expect(api.calls(CREATE)).toHaveLength(2));

    await user.click(await within(feed).findByRole('button', {name: 'Edit'}));
    const editor = await within(feed).findByRole('textbox', {name: 'Edit post'}, EDITOR_LOADS);
    await waitFor(() => expect(document.activeElement).toBe(editor));
    await user.keyboard(' Doors open at 9.');
    await user.click(within(feed).getByRole('button', {name: 'Post'}));

    expect(await screen.findByRole('alertdialog', {name: /Send this version\?$/})).toBeDefined();
    expect(api.calls(CREATE)).toHaveLength(2);
  });

  it('keeps its key through a session that ended, for the same person', async () => {
    sessionStorage.clear();
    const {api, user} = renderHome(scripted([unclear, () => problem(401, 'unauthorized')]));
    const feed = await homeFeed();
    await user.click(await composer());
    await user.keyboard(`Launch day!${sendShortcut}`);
    api.setUser(null);
    await user.click(await within(feed).findByRole('button', {name: 'Retry'}));
    expect(await screen.findByRole('heading', {level: 1, name: 'Sign in'})).toBeDefined();

    api.on('POST /api/v1/auth/login', () => {
      api.setUser(owner);
      return json({user: owner});
    });
    await user.type(await screen.findByRole('textbox', {name: 'Email'}), owner.email);
    await user.type(screen.getByLabelText('Password'), 'correct horse battery staple');
    await user.click(screen.getByRole('button', {name: 'Sign in'}));
    await user.click(await within(await homeFeed()).findByRole('button', {name: 'Retry'}));

    await waitFor(() => expect(api.calls(CREATE)).toHaveLength(3));
    expect(new Set(keysSent(api)).size).toBe(1);
  });
});

describe('a post the server refused', () => {
  it('stays in the feed as “Not posted”, with the reason, and a toast says so', async () => {
    const {user} = renderHome(() => new Response(null, {status: 503}));
    const feed = await homeFeed();

    await user.click(await composer());
    await user.keyboard(`Launch day!${sendShortcut}`);

    const reason = 'Beacon ran into a problem. Try again in a moment.';
    expect(
      await screen.findByText(`Your post in Design wasn’t published. ${reason}`)
    ).toBeDefined();
    const [card] = within(feed).getAllByRole('article');
    expect(within(card!).getByText('Not posted')).toBeDefined();
    expect(within(card!).getByText('Launch day!')).toBeDefined();
    expect(within(card!).getByText(reason)).toBeDefined();
    expect(within(card!).getByRole('button', {name: 'Retry'})).toBeDefined();
    expect(within(card!).getByRole('button', {name: 'Edit'})).toBeDefined();
    expect(within(card!).getByRole('button', {name: 'Discard…'})).toBeDefined();
    expect((await composer()).textContent).toBe('');
  });

  it('shows the server’s reason word for word when it finds the post too deep', async () => {
    const tooDeep = 'Lists and quotes can nest at most 19 levels deep.';
    const {user} = renderHome(() =>
      problem(422, 'validation_failed', {errors: [{field: 'body', message: tooDeep}]})
    );
    const feed = await homeFeed();

    await user.click(await composer());
    await user.keyboard(`Launch day!${sendShortcut}`);

    expect(
      await screen.findByText(`Your post in Design wasn’t published. ${tooDeep}`)
    ).toBeDefined();
    const [card] = within(feed).getAllByRole('article');
    expect(within(card!).getByText(tooDeep)).toBeDefined();
  });

  it('is sent again with the same key, and replaced by the post once published', async () => {
    let attempts = 0;
    const {api, user} = renderHome(request =>
      ++attempts === 1 ? new Response(null, {status: 503}) : created(request)
    );
    const feed = await homeFeed();
    await user.click(await composer());
    await user.keyboard(`Launch day!${sendShortcut}`);
    const card = await within(feed).findByRole('button', {name: 'Retry'});

    await user.click(card);

    await waitFor(() =>
      expect(within(feed).getAllByRole('article')[0]?.getAttribute('data-post-id')).toBe(
        postFixture(50).id
      )
    );
    expect(within(feed).queryByText('Not posted')).toBeNull();
    expect(keysSent(api)).toHaveLength(2);
    expect(keysSent(api)[1]).toBe(keysSent(api)[0]);
  });

  it('keeps its text while the reader writes the next post', async () => {
    const request = deferred();
    const {user} = renderHome(request.handler);
    const feed = await homeFeed();
    const box = await composer();

    await user.click(box);
    await user.keyboard(`Launch day!${sendShortcut}`);
    await user.keyboard('Second thoughts');
    await act(async () => request.answer(0, new Response(null, {status: 503})));

    const [card] = within(feed).getAllByRole('article');
    expect(await within(card!).findByText('Not posted')).toBeDefined();
    expect(within(card!).getByText('Launch day!')).toBeDefined();
    expect(box.textContent).toBe('Second thoughts');
  });

  it('is still there after the reader leaves the page and comes back', async () => {
    const request = deferred();
    const {user, router} = renderHome(request.handler);
    await homeFeed();
    await user.click(await composer());
    await user.keyboard(`Launch day!${sendShortcut}`);

    await act(() => router.navigate({to: '/groups'}));
    await screen.findByRole('heading', {level: 1, name: 'Groups'});
    await act(async () => request.answer(0, new Response(null, {status: 503})));
    await act(() => router.navigate({to: '/'}));

    const [card] = within(await homeFeed()).getAllByRole('article');
    expect(within(card!).getByText('Not posted')).toBeDefined();
    expect(within(card!).getByText('Launch day!')).toBeDefined();
  });

  it('waits when the session ends, and is back once the same person signs in again', async () => {
    sessionStorage.clear();
    const {api, user} = renderHome(() => new Response(null, {status: 503}));
    await homeFeed();
    await user.click(await composer());
    await user.keyboard(`Launch day!${sendShortcut}`);
    expect(await screen.findByText('Not posted')).toBeDefined();

    // Revoked from another device: the next request is refused, and it's back to signing in.
    api.setUser(null);
    api.on('GET /api/v1/users', () => problem(401, 'unauthorized'));
    const nav = screen.getByRole('navigation', {name: 'Main'});
    await user.click(within(nav).getByRole('link', {name: 'People'}));
    expect(await screen.findByRole('heading', {level: 1, name: 'Sign in'})).toBeDefined();

    api.on('GET /api/v1/users', () => json({items: [], nextCursor: null}));
    api.on('POST /api/v1/auth/login', () => {
      api.setUser(owner);
      return json({user: owner});
    });
    await user.type(await screen.findByRole('textbox', {name: 'Email'}), owner.email);
    await user.type(screen.getByLabelText('Password'), 'correct horse battery staple');
    await user.click(screen.getByRole('button', {name: 'Sign in'}));
    await screen.findByRole('heading', {level: 1, name: 'People'});
    await user.click(
      within(screen.getByRole('navigation', {name: 'Main'})).getByRole('link', {name: 'Home'})
    );

    const [card] = within(await homeFeed()).getAllByRole('article');
    expect(within(card!).getByText('Not posted')).toBeDefined();
    expect(within(card!).getByText('Launch day!')).toBeDefined();
  });

  it('can be edited and sent again, with a new key for the new text', async () => {
    let attempts = 0;
    const {api, user} = renderHome(request =>
      ++attempts === 1
        ? problem(429, 'rate_limited', {}, {'Retry-After': '1'})
        : created(request)
    );
    const feed = await homeFeed();
    await user.click(await composer());
    await user.keyboard(`Launch day!${sendShortcut}`);

    await user.click(await within(feed).findByRole('button', {name: 'Edit'}));
    const editor = await within(feed).findByRole('textbox', {name: 'Edit post'}, EDITOR_LOADS);
    await waitFor(() => expect(document.activeElement).toBe(editor));
    await user.keyboard(' Doors open at 9.');
    await user.click(within(feed).getByRole('button', {name: 'Post'}));

    await waitFor(() =>
      expect(within(feed).getAllByRole('article')[0]?.getAttribute('data-post-id')).toBe(
        postFixture(50).id
      )
    );
    expect(api.calls(CREATE)[1]?.body).toEqual({body: 'Launch day! Doors open at 9.'});
    expect(keysSent(api)[1]).not.toBe(keysSent(api)[0]);
  });

  it('asks first when an earlier try may have been posted, then sends the new text', async () => {
    let attempts = 0;
    const {api, user} = renderHome(request =>
      ++attempts === 1 ? new Response(null, {status: 503}) : created(request)
    );
    const feed = await homeFeed();
    await user.click(await composer());
    await user.keyboard(`Launch day!${sendShortcut}`);

    await user.click(await within(feed).findByRole('button', {name: 'Edit'}));
    const editor = await within(feed).findByRole('textbox', {name: 'Edit post'}, EDITOR_LOADS);
    await waitFor(() => expect(document.activeElement).toBe(editor));
    await user.keyboard(' Doors open at 9.');
    await user.click(within(feed).getByRole('button', {name: 'Post'}));

    // A warning: S2 puts an icon labelled "Alert" before the title.
    const dialog = await screen.findByRole('alertdialog', {name: /Send this version\?$/});
    expect(dialog.textContent).toContain(
      'Your earlier try may have been posted in ‘Design’. If it was, both will be posted.'
    );
    expect(api.calls(CREATE)).toHaveLength(1);
    await user.click(within(dialog).getByRole('button', {name: 'Send'}));

    await waitFor(() => expect(api.calls(CREATE)).toHaveLength(2));
    expect(api.calls(CREATE)[1]?.body).toEqual({body: 'Launch day! Doors open at 9.'});
    expect(keysSent(api)[1]).not.toBe(keysSent(api)[0]);
  });

  it('goes back to editing when the reader would rather not risk two posts', async () => {
    const {api, user} = renderHome(() => {
      throw new TypeError('Failed to fetch');
    });
    const feed = await homeFeed();
    await user.click(await composer());
    await user.keyboard(`Launch day!${sendShortcut}`);

    await user.click(await within(feed).findByRole('button', {name: 'Edit'}));
    const editor = await within(feed).findByRole('textbox', {name: 'Edit post'}, EDITOR_LOADS);
    await waitFor(() => expect(document.activeElement).toBe(editor));
    await user.keyboard(' Doors open at 9.');
    await user.click(within(feed).getByRole('button', {name: 'Post'}));
    const dialog = await screen.findByRole('alertdialog', {name: /Send this version\?$/});
    await user.click(within(dialog).getByRole('button', {name: 'Cancel'}));

    await waitFor(() =>
      expect(screen.queryByRole('alertdialog', {name: /Send this version\?$/})).toBeNull()
    );
    expect(api.calls(CREATE)).toHaveLength(1);
    expect(within(feed).getByRole('textbox', {name: 'Edit post'}).textContent).toBe(
      'Launch day! Doors open at 9.'
    );
  });

  it('is discarded only after the reader confirms', async () => {
    const {user} = renderHome(() => new Response(null, {status: 503}));
    const feed = await homeFeed();
    await user.click(await composer());
    await user.keyboard(`Launch day!${sendShortcut}`);

    await user.click(await within(feed).findByRole('button', {name: 'Discard…'}));
    const dialog = await screen.findByRole('alertdialog', {name: 'Discard this post?'});
    await user.click(within(dialog).getByRole('button', {name: 'Discard'}));

    await waitFor(() => expect(within(feed).getAllByRole('article')).toHaveLength(1));
    expect(within(feed).queryByText('Launch day!')).toBeNull();
    await waitFor(() =>
      expect(document.activeElement?.getAttribute('data-post-id')).toBe(postFixture(1).id)
    );
  });
});

describe('idempotency keys', () => {
  it('differ for each post, even while another is still being sent', async () => {
    const request = deferred();
    const {api, user} = renderHome(request.handler);
    const feed = await homeFeed();

    await user.click(await composer());
    await user.keyboard(`First${sendShortcut}`);
    await user.keyboard(`Second${sendShortcut}`);

    await waitFor(() => expect(api.calls(CREATE)).toHaveLength(2));
    expect(keysSent(api)[1]).not.toBe(keysSent(api)[0]);
    expect(within(feed).getAllByText('Posting…')).toHaveLength(2);
  });

  it('are replaced once when the server refuses a reused one', async () => {
    let attempts = 0;
    const {api, user} = renderHome(request =>
      ++attempts === 1
        ? problem(422, 'validation_failed', {
            errors: [
              {field: IDEMPOTENCY_KEY_HEADER, message: 'This key was used for another post.'}
            ]
          })
        : created(request)
    );
    await homeFeed();

    await user.click(await composer());
    await user.keyboard(`Launch day!${sendShortcut}`);

    expect(await screen.findByText('Posted in Design.')).toBeDefined();
    expect(keysSent(api)).toHaveLength(2);
    expect(keysSent(api)[1]).not.toBe(keysSent(api)[0]);
  });

  it('never hide that the server answered with a different post', async () => {
    let attempts = 0;
    const earlier = postFixture(40, {body: 'An earlier post', author: summaryOf(owner)});
    const {api, user} = renderHome(request =>
      ++attempts === 1 ? json(earlier, {status: 201}) : created(request)
    );
    const feed = await homeFeed();

    await user.click(await composer());
    await user.keyboard(`Launch day!${sendShortcut}`);

    expect(
      await screen.findByText(
        'Your post in Design wasn’t published: Beacon answered with another post, ' +
          '“An earlier post”.'
      )
    ).toBeDefined();
    const articles = within(feed).getAllByRole('article');
    expect(within(articles[0]!).getByText('Not posted')).toBeDefined();
    expect(articles.some(article => article.getAttribute('data-post-id') === earlier.id)).toBe(
      true
    );

    await user.click(within(articles[0]!).getByRole('button', {name: 'Retry'}));
    await waitFor(() => expect(api.calls(CREATE)).toHaveLength(2));
    // That key belongs to the other post now.
    expect(keysSent(api)[1]).not.toBe(keysSent(api)[0]);
  });
});
