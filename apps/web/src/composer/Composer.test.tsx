import {IDEMPOTENCY_KEY_HEADER} from '@beacon/core';
import {$getRoot, type LexicalEditor} from 'lexical';
import {Profiler} from 'react';
import {fireEvent, screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';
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
import {bodyProblem, PostEditor} from './Composer';
import {PostComposer, preloadComposer} from './index';

// The new post's editor shows at once, as it does once its chunk has loaded.
await preloadComposer();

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

/** The server's answer to a post whose lists and quotes nest too deep, word for word. */
const TOO_DEEP = 'Lists and quotes can nest at most 19 levels deep.';

/** The server's answer to a post whose second line has an ambiguous indent, word for word. */
const AMBIGUOUS_LINE_2 =
  "Line 2 has extra spaces before a list or quote marker, so it can't be shown reliably. Remove them.";

/** A bulleted list nested `depth` deep: each list and each item is a level. */
function nestedList(depth: number): string {
  return Array.from({length: depth}, (_, level) => `${'  '.repeat(level)}- level ${level + 1}`)
    .join('\n');
}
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
    expect(await screen.findByText('Posted in Design')).toBeDefined();
  });

  it('explains when the server asks to slow down', async () => {
    const {user, editor} = renderComposer({
      [CREATE]: () => problem(429, 'rate_limited', {}, {'Retry-After': '30'})
    });

    await user.click(await editor());
    await user.keyboard(`Launch day!${sendShortcut}`);

    expect(
      await screen.findByText(
        'Your post in Design wasn’t published. You’re posting quickly. Try again in 30 seconds.'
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
    // On the picker itself, as its error, and focus goes there (playbook §4.1).
    const picker = screen.getByRole('button', {name: /Post in/});
    await waitFor(() => expect(document.activeElement).toBe(picker));
    expect(descriptionOf(picker)).toContain('Choose a group to post in.');
    expect(screen.queryByRole('alert')).toBeNull();

    await user.click(picker);
    await user.click(await screen.findByRole('option', {name: 'Leadership'}));

    expect(descriptionOf(box)).toContain(
      'Only members of Leadership and your organisation’s owners and admins can see this post.'
    );
    expect(screen.queryByText('Choose a group to post in.')).toBeNull();
    await user.click(postButton());
    await waitFor(() => expect(api.calls(CREATE)[0]?.params.id).toBe(leadership.id));
  });

  it('takes focus from Post to the group picker when no group is chosen', async () => {
    const {api, user, editor} = renderComposer({}, [groupRefOf(design), groupRefOf(leadership)]);
    await user.click(await editor());
    await user.keyboard('Board pack is ready');

    await user.click(postButton());

    const picker = screen.getByRole('button', {name: /Post in/});
    await waitFor(() => expect(document.activeElement).toBe(picker));
    expect(descriptionOf(picker)).toContain('Choose a group to post in.');
    expect(api.calls(CREATE)).toHaveLength(0);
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
    expect(box.getAttribute('aria-autocomplete')).toBe('list');
    expect(box.getAttribute('aria-haspopup')).toBe('listbox');
    expect(box.getAttribute('aria-activedescendant')).toBe('typeahead-item-0');

    await user.keyboard('{ArrowDown}');
    expect(box.getAttribute('aria-activedescendant')).toBe('typeahead-item-1');
    expect(document.getElementById('typeahead-item-1')?.getAttribute('aria-selected')).toBe('true');
    // Screen readers hear the suggestion the arrow keys moved to.
    expect(await screen.findByText('Colleague 101, Analyst · Finance, 2 of 3')).toBeDefined();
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

  it('makes the paragraph a heading from the toolbar', async () => {
    const {api, user, editor} = renderComposer();
    const box = await editor();

    await user.click(box);
    await user.keyboard('Launch plan');
    await user.click(screen.getByRole('button', {name: /Text style/}));
    await user.click(await screen.findByRole('option', {name: 'Heading 2'}));

    await waitFor(() => expect(document.activeElement).toBe(box));
    expect(screen.getByRole('button', {name: /Text style/}).textContent).toContain('Heading 2');
    await user.keyboard(`{Enter}Details${sendShortcut}`);
    await waitFor(() =>
      expect(api.calls(CREATE)[0]?.body).toEqual({body: '## Launch plan\n\nDetails'})
    );
  });

  it('shows a typed heading as its style, and turns it back into a paragraph', async () => {
    const {api, user, editor} = renderComposer();
    const box = await editor();

    await user.click(box);
    await user.keyboard('# Agenda');
    await waitFor(() =>
      expect(screen.getByRole('button', {name: /Text style/}).textContent).toContain('Heading 1')
    );
    await user.click(screen.getByRole('button', {name: /Text style/}));
    await user.click(await screen.findByRole('option', {name: 'Paragraph'}));

    await waitFor(() => expect(document.activeElement).toBe(box));
    await user.keyboard(sendShortcut);
    await waitFor(() => expect(api.calls(CREATE)[0]?.body).toEqual({body: 'Agenda'}));
  });

  it('offers headings 1 to 3 only', async () => {
    const {user, editor} = renderComposer();
    await user.click(await editor());

    await user.click(screen.getByRole('button', {name: /Text style/}));
    const options = await screen.findAllByRole('option');
    expect(options.map(option => option.textContent)).toEqual([
      'Paragraph',
      'Heading 1',
      'Heading 2',
      'Heading 3'
    ]);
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
  it('keeps only http, https and mailto links, whether typed or pasted', async () => {
    // Lexical tells pastes and drops apart by their classes, which jsdom lacks.
    vi.stubGlobal('ClipboardEvent', class ClipboardEvent extends Event {});
    vi.stubGlobal('DragEvent', class DragEvent extends Event {});
    const {api, user, editor} = renderComposer();
    const box = await editor();

    await user.click(box);
    await user.keyboard('[[typed](javascript:alert) and ');
    fireEvent.paste(box, {
      clipboardData: {
        types: ['text/html', 'text/plain'],
        files: [],
        getData: (type: string) =>
          type === 'text/html'
            ? '<a href="data:text/html,x">data</a>, <a href="/admin">relative</a>, ' +
              '<a href="https://handbook.example/">handbook</a>'
            : type === 'text/plain'
              ? 'data, relative, handbook'
              : ''
      }
    });

    await waitFor(() => expect(box.textContent).toContain('handbook'));
    expect([...box.querySelectorAll('a')].map(link => link.getAttribute('href'))).toEqual([
      'https://handbook.example/'
    ]);
    await user.keyboard(sendShortcut);
    await waitFor(() =>
      expect(api.calls(CREATE)[0]?.body).toEqual({
        body: 'typed and data, relative, [handbook](https://handbook.example/)'
      })
    );
  });

  it('applies only the formatting a post can hold', async () => {
    vi.stubGlobal('ClipboardEvent', class ClipboardEvent extends Event {});
    vi.stubGlobal('DragEvent', class DragEvent extends Event {});
    const {api, user, editor} = renderComposer();
    const box = await editor();

    await user.click(box);
    await user.keyboard('Big news{Control>}a{/Control}{Control>}u{/Control}');
    const lexical = (box as unknown as {__lexicalEditor: LexicalEditor}).__lexicalEditor;
    const underlined = () =>
      lexical
        .getEditorState()
        .read(() => $getRoot().getAllTextNodes().some(node => node.hasFormat('underline')));
    expect(underlined()).toBe(false);

    await user.keyboard('{Control>}a{/Control}{Backspace}');
    fireEvent.paste(box, {
      clipboardData: {
        types: ['text/html', 'text/plain'],
        files: [],
        getData: (type: string) =>
          type === 'text/html'
            ? '<h5>Results</h5><p>H<sub>2</sub>O, E=mc<sup>2</sup>, <mark>marked</mark> and ' +
              '<u>underlined</u></p>'
            : ''
      }
    });

    await waitFor(() => expect(box.textContent).toContain('underlined'));
    expect(box.querySelector('h4, h5, h6, sub, sup, mark')).toBeNull();
    expect(box.querySelector('h3')?.textContent).toBe('Results');
    expect(underlined()).toBe(false);
    await user.keyboard(sendShortcut);
    await waitFor(() =>
      expect(api.calls(CREATE)[0]?.body).toEqual({
        body: '### Results\n\nH2O, E=mc2, marked and underlined'
      })
    );
  });

  it('doesn’t re-render while the reader types plain text', async () => {
    let commits = 0;
    const {user} = renderComponent(
      <Profiler id="composer" onRender={() => (commits += 1)}>
        <PostComposer groups={[groupRefOf(design)]} />
      </Profiler>
    );
    const box = await screen.findByRole('textbox', {name: 'Write a post'});
    await user.click(box);
    // The first character enables Post.
    await user.keyboard('H');
    await waitFor(() => expect(postButton().hasAttribute('disabled')).toBe(false));

    commits = 0;
    await user.keyboard('ello there, everyone');

    expect(commits).toBeLessThanOrEqual(1);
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

  it('drops links it can’t keep from the post it starts from', async () => {
    renderComponent(
      <PostEditor
        post={postFixture(2, {
          body: '[evil](javascript:alert) and [docs](https://docs.example/)',
          viewer: {canEdit: true}
        })}
        onDone={() => {}}
      />
    );
    const box = await screen.findByRole('textbox', {name: 'Edit post'});

    expect(box.textContent).toBe('evil and docs');
    expect([...box.querySelectorAll('a')].map(link => link.getAttribute('href'))).toEqual([
      'https://docs.example/'
    ]);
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

  it('saves nothing when the reader changed nothing, however the post was written', async () => {
    const onDone = vi.fn();
    const written = postFixture(3, {body: '__Launch__ day\n\n* one', viewer: {canEdit: true}});
    const {api, user} = renderComponent(<PostEditor post={written} onDone={onDone} />, {
      routes: {[EDIT]: () => json(written)}
    });
    const box = await screen.findByRole('textbox', {name: 'Edit post'});
    await waitFor(() => expect(document.activeElement).toBe(box));

    await user.keyboard(sendShortcut);

    expect(onDone).toHaveBeenCalledOnce();
    expect(api.calls(EDIT)).toHaveLength(0);
  });

  it('won’t save lists nested past the limit, and says so', async () => {
    const deep = postFixture(4, {body: nestedList(20), viewer: {canEdit: true}});
    const onDone = vi.fn();
    const {api, user} = renderComponent(<PostEditor post={deep} onDone={onDone} />, {
      routes: {[EDIT]: () => json(deep)}
    });
    const box = await screen.findByRole('textbox', {name: 'Edit post'});
    await waitFor(() => expect(document.activeElement).toBe(box));

    await user.keyboard(` and more${sendShortcut}`);

    expect(await screen.findByText(TOO_DEEP)).toBeDefined();
    expect(api.calls(EDIT)).toHaveLength(0);
    expect(onDone).not.toHaveBeenCalled();
  });

  it('shows the server’s reason when it finds the post too deep all the same', async () => {
    const {user, editor} = renderEditor({
      [EDIT]: () =>
        problem(422, 'validation_failed', {errors: [{field: 'body', message: TOO_DEEP}]})
    });
    const box = await editor();
    await waitFor(() => expect(document.activeElement).toBe(box));

    await user.keyboard(` Doors open at 9.${sendShortcut}`);

    expect(await screen.findByText(`Your changes weren’t saved. ${TOO_DEEP}`)).toBeDefined();
  });

  it('shows the server’s reason for an indent it flags and the composer doesn’t', async () => {
    // The server flags a few more lines than the composer, as a body error.
    const because = AMBIGUOUS_LINE_2.replace('Line 2', 'Line 3');
    const {user, editor} = renderEditor({
      [EDIT]: () =>
        problem(422, 'validation_failed', {errors: [{field: 'body', message: because}]})
    });
    const box = await editor();
    await waitFor(() => expect(document.activeElement).toBe(box));

    await user.keyboard(` Doors open at 9.${sendShortcut}`);

    expect(await screen.findByText(`Your changes weren’t saved. ${because}`)).toBeDefined();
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

  it('asks for text that shows, as the server does, even beside attachments', () => {
    expect(bodyProblem('\u200b\u200b', none)).toBe('Write something first.');
    expect(bodyProblem('\u2800 \u0301', none)).toBe('Write something first.');
    // A post with attachments may have no text, but text it has must show.
    expect(bodyProblem('', none, {allowsEmpty: true})).toBeNull();
    expect(bodyProblem('\u200b', none, {allowsEmpty: true})).toBe('Write something first.');
    expect(bodyProblem('e\u0301', none)).toBeNull();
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

  it('refuses lists and quotes nested 20 levels deep, as the server does', () => {
    expect(bodyProblem(nestedList(20), none)).toBe(TOO_DEEP);
    // Each list and each item counts: 10 lists are 20 levels, 9 are 18.
    expect(bodyProblem(nestedList(10), none)).toBe(TOO_DEEP);
    expect(bodyProblem(nestedList(9), none)).toBeNull();
    expect(bodyProblem(`${'> '.repeat(20)}deep`, none)).toBe(TOO_DEEP);
    expect(bodyProblem(`${'> '.repeat(19)}deep`, none)).toBeNull();
  });

  it('refuses a line readers’ apps could show as code, naming it as the server does', () => {
    expect(bodyProblem('>> Hello\n    - there\n[r]: https://a.test "x"', none)).toBe(
      AMBIGUOUS_LINE_2
    );
    expect(bodyProblem('Intro\n\n>> Hello\n    - there', none)).toBe(
      AMBIGUOUS_LINE_2.replace('Line 2', 'Line 4')
    );
    // A list nested four columns in starts a list item, which every reader shows alike.
    expect(bodyProblem('- a\n    - b', none)).toBeNull();
    // Nesting too deep is reported first, as the server does.
    expect(bodyProblem(`${'> '.repeat(20)}deep\n\n>> Hello\n    - there`, none)).toBe(TOO_DEEP);
  });

  it('refuses an image in the text described in more than 300 characters, as the server does', () => {
    const image = (alt: string) => `Intro\n\n![${alt}](attachment:0190a5d4-0000-7000-d000-000000000001)`;
    expect(bodyProblem(image('é'.repeat(300)), none)).toBeNull();
    expect(bodyProblem(image('é'.repeat(301)), none)).toBe(
      'Describe each image in the text in at most 300 characters.'
    );
  });
});
