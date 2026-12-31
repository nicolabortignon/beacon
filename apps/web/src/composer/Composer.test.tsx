import {IDEMPOTENCY_KEY_HEADER, type Post} from '@beacon/core';
import {screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';
import {type FeedData, feedKey} from '../lib/posts';
import {
  colleagues,
  design,
  groupRefOf,
  leadership,
  owner,
  postFixture,
  summaryOf
} from '../test/fixtures';
import {json, type MockRequest, type MockRoutes, problem} from '../test/mockApi';
import {renderComponent} from '../test/renderComponent';
import {bodyProblem, PostComposer, PostEditor} from './Composer';

const CREATE = 'POST /api/v1/groups/:id/posts';
const EDIT = 'PATCH /api/v1/posts/:id';

/** The server's answer to a new post. */
function created({params, body}: MockRequest): Response {
  const group = params.id === leadership.id ? leadership : design;
  return json(
    postFixture(50, {
      body: (body as {body: string}).body,
      author: summaryOf(owner),
      group: groupRefOf(group),
      viewer: {canEdit: true, canDelete: true}
    }),
    {status: 201}
  );
}

function renderComposer(routes: MockRoutes = {}, groups = [groupRefOf(design)]) {
  const rendered = renderComponent(
    <PostComposer groups={groups} showPicker={groups.length > 1} />,
    {routes: {[CREATE]: created, ...routes}}
  );
  return {...rendered, editor: () => screen.findByRole('textbox', {name: 'Write a post'})};
}

/** The text that describes `element`, through aria-describedby. */
function descriptionOf(element: Element): string {
  return (element.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .map(id => document.getElementById(id)?.textContent ?? '')
    .join(' ');
}

const postButton = () => screen.getByRole('button', {name: 'Post'});
const sendShortcut = '{Control>}{Enter}{/Control}';

describe('PostComposer', () => {
  it('says who will see the post, and posts it with Control+Enter', async () => {
    const {api, user, editor} = renderComposer();
    const box = await editor();

    await waitFor(() =>
      expect(descriptionOf(box)).toBe('Everyone at Northwind can see this post. Ctrl+Enter to post')
    );
    expect(postButton().hasAttribute('disabled')).toBe(true);

    await user.click(box);
    await user.keyboard('Launch day!');
    expect(postButton().hasAttribute('disabled')).toBe(false);
    await user.keyboard(sendShortcut);

    await waitFor(() => expect(api.calls(CREATE)).toHaveLength(1));
    const [request] = api.calls(CREATE);
    expect(request?.params.id).toBe(design.id);
    expect(request?.body).toEqual({body: 'Launch day!'});
    expect(request?.headers.get(IDEMPOTENCY_KEY_HEADER)).toMatch(/^[0-9a-f]{32}$/);
    expect(box.textContent).toBe('');
    expect(await screen.findByText('Posted in Design.')).toBeDefined();
  });

  it('shows the post in the feeds before the server answers', async () => {
    let answer: (response: Response) => void = () => {};
    let request: MockRequest | undefined;
    const {queryClient, user, editor} = renderComposer({
      [CREATE]: sent => {
        request = sent;
        return new Promise<Response>(resolve => {
          answer = resolve;
        });
      }
    });
    queryClient.setQueryData<FeedData>(feedKey({kind: 'home'}), {
      pages: [{items: [postFixture(1)], nextCursor: null, seenPostId: null}],
      pageParams: [null]
    });
    const homeFeed = () => queryClient.getQueryData<FeedData>(feedKey({kind: 'home'}))!;
    const newest = (): Post | undefined => homeFeed().pages[0]?.items[0];

    await user.click(await editor());
    await user.keyboard(`Launch day!${sendShortcut}`);

    await waitFor(() => expect(newest()?.body).toBe('Launch day!'));
    expect(newest()?.id).toMatch(/^pending:/);
    expect(newest()?.author.id).toBe(owner.id);

    await waitFor(() => expect(request).toBeDefined());
    answer(created(request!));
    await waitFor(() => expect(newest()?.id).toBe(postFixture(50).id));
    expect(homeFeed().pages[0]?.items).toHaveLength(2);
  });

  it('restores the text and says why when posting fails; a retry keeps the key', async () => {
    let attempts = 0;
    const {api, user, editor} = renderComposer({
      [CREATE]: request => (++attempts === 1 ? new Response(null, {status: 503}) : created(request))
    });
    const box = await editor();

    await user.click(box);
    await user.keyboard('Launch day!');
    await user.click(postButton());

    expect(
      await screen.findByText(
        'Your post wasn’t published. Beacon ran into a problem. Try again in a moment.'
      )
    ).toBeDefined();
    await waitFor(() => expect(box.textContent).toBe('Launch day!'));

    await user.click(postButton());
    expect(await screen.findByText('Posted in Design.')).toBeDefined();
    expect(screen.queryByText(/Your post wasn’t published/)).toBeNull();

    await user.click(box);
    await user.keyboard(`Doors open at 9.${sendShortcut}`);
    await waitFor(() => expect(api.calls(CREATE)).toHaveLength(3));
    const keys = api.calls(CREATE).map(request => request.headers.get(IDEMPOTENCY_KEY_HEADER));
    // A retry is the same post; the next one is new.
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it('explains when the server asks to slow down', async () => {
    const {user, editor} = renderComposer({
      [CREATE]: () => problem(429, 'rate_limited', {}, {'Retry-After': '30'})
    });

    await user.click(await editor());
    await user.keyboard(`Launch day!${sendShortcut}`);

    expect(
      await screen.findByText(
        'Your post wasn’t published. You’re posting quickly. Try again in 30 seconds.'
      )
    ).toBeDefined();
  });

  it('asks for some text before posting', async () => {
    const {api, user, editor} = renderComposer();

    await user.click(await editor());
    await user.keyboard(`   ${sendShortcut}`);

    expect(await screen.findByText('Write something first.')).toBeDefined();
    expect(api.calls(CREATE)).toHaveLength(0);
  });

  it('asks which group to post in when there is a choice', async () => {
    const {api, user, editor} = renderComposer({}, [groupRefOf(design), groupRefOf(leadership)]);
    const box = await editor();
    expect(descriptionOf(box)).toContain('Choose a group to see who can read your post.');

    await user.click(box);
    await user.keyboard(`Board pack is ready${sendShortcut}`);
    expect(await screen.findByText('Choose a group to post in.')).toBeDefined();
    expect(api.calls(CREATE)).toHaveLength(0);

    await user.click(screen.getByRole('button', {name: /Post in/}));
    await user.click(await screen.findByRole('option', {name: 'Leadership'}));

    expect(descriptionOf(box)).toContain('Only members of Leadership can see this post.');
    expect(screen.queryByText('Choose a group to post in.')).toBeNull();
    await user.click(postButton());
    await waitFor(() => expect(api.calls(CREATE)[0]?.params.id).toBe(leadership.id));
  });

  it('suggests people after @ and posts the mention', async () => {
    const people = colleagues(3);
    const {api, user, editor} = renderComposer({
      'GET /api/v1/users': () => json({items: people, nextCursor: null})
    });
    const box = await editor();

    await user.click(box);
    await user.keyboard('Thanks @Col');

    const list = await screen.findByRole('listbox', {name: 'Suggested people'});
    expect(within(list).getAllByRole('option')).toHaveLength(3);
    expect(api.calls('GET /api/v1/users').at(-1)?.url.search).toBe('?q=Col&limit=8');
    expect(await screen.findByText('3 people found. Use the arrow keys to choose.')).toBeDefined();
    expect(box.getAttribute('aria-activedescendant')).toBe('typeahead-item-0');

    await user.keyboard('{ArrowDown}');
    expect(box.getAttribute('aria-activedescendant')).toBe('typeahead-item-1');
    expect(document.getElementById('typeahead-item-1')?.getAttribute('aria-selected')).toBe('true');
    await user.keyboard('{Enter}');

    expect(screen.queryByRole('listbox', {name: 'Suggested people'})).toBeNull();
    expect(box.textContent).toBe('Thanks @Colleague 101 ');
    await user.keyboard(`for the review${sendShortcut}`);
    await waitFor(() =>
      expect(api.calls(CREATE)[0]?.body).toEqual({
        body: `Thanks @[Colleague 101](user:${people[1]!.id}) for the review`
      })
    );
  });

  it('suggests hashtags after #', async () => {
    const {api, user, editor} = renderComposer({
      'GET /api/v1/hashtags': () =>
        json({
          items: [
            {tag: 'launch', postCount: 12},
            {tag: 'launchpad', postCount: 1}
          ]
        })
    });

    await user.click(await editor());
    await user.keyboard('Big day #lau');

    const list = await screen.findByRole('listbox', {name: 'Suggested hashtags'});
    const options = within(list).getAllByRole('option');
    expect(options.map(option => option.textContent)).toEqual([
      '#launch12 posts',
      '#launchpad1 post'
    ]);
    expect(api.calls('GET /api/v1/hashtags').at(-1)?.url.search).toBe('?q=lau&limit=8');

    await user.keyboard(`{Enter}${sendShortcut}`);
    await waitFor(() => expect(api.calls(CREATE)[0]?.body).toEqual({body: 'Big day #launch'}));
  });

  it('formats the selected text from the toolbar', async () => {
    const {api, user, editor} = renderComposer();
    const box = await editor();

    await user.click(box);
    await user.keyboard('Big news{Control>}a{/Control}');
    const bold = screen.getByRole('button', {name: 'Bold'});
    await user.click(bold);

    expect(bold.getAttribute('aria-pressed')).toBe('true');
    await waitFor(() => expect(document.activeElement).toBe(box));
    await user.keyboard(sendShortcut);
    await waitFor(() => expect(api.calls(CREATE)[0]?.body).toEqual({body: '**Big news**'}));
  });

  it('turns the paragraph into a list from the toolbar', async () => {
    const {api, user, editor} = renderComposer();
    const box = await editor();

    await user.click(box);
    await user.keyboard('Agenda');
    await user.click(screen.getByRole('button', {name: 'Bulleted list'}));

    expect(screen.getByRole('button', {name: 'Bulleted list'}).getAttribute('aria-pressed')).toBe(
      'true'
    );
    await waitFor(() => expect(document.activeElement).toBe(box));
    await user.keyboard(sendShortcut);
    await waitFor(() => expect(api.calls(CREATE)[0]?.body).toEqual({body: '- Agenda'}));
  });

  it('links the selected text, refusing addresses it can’t link', async () => {
    const {api, user, editor} = renderComposer();
    const box = await editor();

    await user.click(box);
    await user.keyboard('the handbook{Control>}a{/Control}');
    await user.click(screen.getByRole('button', {name: 'Add link'}));
    const dialog = await screen.findByRole('dialog', {name: 'Add link'});
    const address = within(dialog).getByRole('textbox', {name: 'Link address'});

    await user.type(address, 'handbook.example');
    await user.click(within(dialog).getByRole('button', {name: 'Add'}));
    expect(
      await within(dialog).findByText(
        'Enter a full address that begins with “https:” or “http:”, or an email address that ' +
          'begins with “mailto:”.'
      )
    ).toBeDefined();

    await user.clear(address);
    await user.type(address, 'https://handbook.example/start');
    await user.click(within(dialog).getByRole('button', {name: 'Add'}));

    await waitFor(() => expect(screen.queryByRole('dialog', {name: 'Add link'})).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(box));
    await user.keyboard(sendShortcut);
    await waitFor(() =>
      expect(api.calls(CREATE)[0]?.body).toEqual({
        body: '[the handbook](https://handbook.example/start)'
      })
    );
  });
  it('closes the link form with Escape, back on its button', async () => {
    const {user, editor} = renderComposer();

    await user.click(await editor());
    await user.keyboard('the handbook');
    const button = screen.getByRole('button', {name: 'Add link'});
    await user.click(button);
    const dialog = await screen.findByRole('dialog', {name: 'Add link'});
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(dialog).getByRole('textbox', {name: 'Link address'})
      )
    );

    await user.keyboard('{Escape}');

    await waitFor(() => expect(screen.queryByRole('dialog', {name: 'Add link'})).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(button));
  });
});

describe('PostEditor', () => {
  const post = postFixture(1, {body: 'Launch day!', viewer: {canEdit: true}});

  function renderEditor(routes: MockRoutes = {}) {
    const onDone = vi.fn();
    const rendered = renderComponent(<PostEditor post={post} onDone={onDone} />, {
      routes: {
        [EDIT]: ({body}) =>
          json({...post, body: (body as {body: string}).body, editedAt: '2026-12-31T10:00:00Z'}),
        ...routes
      }
    });
    return {...rendered, onDone, editor: () => screen.findByRole('textbox', {name: 'Edit post'})};
  }

  it('starts from the post’s text, caret at the end, and saves with Control+Enter', async () => {
    const {api, user, onDone, editor} = renderEditor();
    const box = await editor();

    expect(box.textContent).toBe('Launch day!');
    await waitFor(() => expect(document.activeElement).toBe(box));
    await user.keyboard(` Doors open at 9.${sendShortcut}`);

    await waitFor(() => expect(onDone).toHaveBeenCalledOnce());
    expect(api.calls(EDIT)[0]?.body).toEqual({body: 'Launch day! Doors open at 9.'});
    expect(await screen.findByText('Post updated.')).toBeDefined();
  });

  it('closes without saving when nothing changed, or on Cancel', async () => {
    const {api, user, onDone, editor} = renderEditor();
    const box = await editor();
    await waitFor(() => expect(document.activeElement).toBe(box));

    await user.keyboard(sendShortcut);
    expect(onDone).toHaveBeenCalledOnce();
    await user.click(screen.getByRole('button', {name: 'Cancel'}));
    expect(onDone).toHaveBeenCalledTimes(2);
    expect(api.calls(EDIT)).toHaveLength(0);
  });

  it('keeps the changes and says why when saving fails', async () => {
    const {user, onDone, editor} = renderEditor({[EDIT]: () => problem(403, 'forbidden')});
    const box = await editor();
    await waitFor(() => expect(document.activeElement).toBe(box));

    await user.keyboard(` Doors open at 9.${sendShortcut}`);

    expect(
      await screen.findByText('Your changes weren’t saved. You can’t edit this post.')
    ).toBeDefined();
    expect(box.textContent).toBe('Launch day! Doors open at 9.');
    expect(onDone).not.toHaveBeenCalled();
  });
});

describe('bodyProblem', () => {
  const none = {mentions: 0, hashtags: 0};

  it('asks for some text', () => {
    expect(bodyProblem('', none)).toBe('Write something first.');
  });

  it('applies the server’s limits, counting characters as people see them', () => {
    expect(bodyProblem('a'.repeat(20_000), none)).toBeNull();
    expect(bodyProblem('😀'.repeat(20_000), none)).toBeNull();
    expect(bodyProblem('a'.repeat(20_001), none)).toBe(
      'Posts can be up to 20,000 characters; this one has 20,001.'
    );
    expect(bodyProblem('Hi', {mentions: 51, hashtags: 0})).toBe(
      'You can mention up to 50 people in a post.'
    );
    expect(bodyProblem('Hi', {mentions: 0, hashtags: 31})).toBe(
      'You can use up to 30 different hashtags in a post.'
    );
  });
});
