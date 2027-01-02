import type {
  CommentResult,
  GroupResult,
  HighlightedText,
  PersonResult,
  PostResult,
  SearchResults
} from '@beacon/core';
// The style macro's `style()`, called as a plain function, names the classes a macro call makes.
import {style} from '@react-spectrum/s2/style';
import {screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {
  design,
  groupRefOf,
  groupSummaryOf,
  leadership,
  member,
  owner,
  postId,
  summaryOf
} from '../test/fixtures';
import {lastAnnouncement} from '../test/announcements';
import {json, type MockRequest, type MockRoutes, problem} from '../test/mockApi';
import {renderApp} from '../test/renderApp';

const plain = (text: string): HighlightedText => ({text, highlights: []});

/** `text` with every occurrence of `word` highlighted, in UTF-16 code units. */
function marked(text: string, word: string): HighlightedText {
  const highlights = [];
  for (let at = text.indexOf(word); at !== -1; at = text.indexOf(word, at + word.length)) {
    highlights.push({start: at, end: at + word.length});
  }
  return {text, highlights};
}

const ada: PersonResult = {
  type: 'person',
  person: summaryOf(owner),
  name: marked('Maya Lindqvist', 'Maya')
};

const theo: PersonResult = {type: 'person', person: summaryOf(member), name: plain('Theo Mensah')};

const designResult: GroupResult = {
  type: 'group',
  group: groupSummaryOf(design),
  name: plain('Design'),
  description: marked('Launch critiques and research', 'Launch')
};

const leadershipResult: GroupResult = {
  type: 'group',
  group: {...groupSummaryOf(leadership), archivedAt: '2026-12-31T09:00:00Z'},
  name: plain('Leadership'),
  description: null
};

function postResult(n: number, snippet: HighlightedText = marked(`The launch plan ${n}`, 'launch')) {
  return {
    type: 'post',
    post: {
      id: postId(n),
      group: groupRefOf(design),
      author: summaryOf(owner),
      createdAt: '2026-12-30T09:00:00Z',
      editedAt: null
    },
    snippet
  } satisfies PostResult;
}

const reply: CommentResult = {
  type: 'comment',
  comment: {
    id: '0190a5d4-0000-7000-d000-000000000001',
    postId: postId(1),
    parentId: '0190a5d4-0000-7000-d000-000000000000',
    group: groupRefOf(design),
    author: summaryOf(member),
    createdAt: '2026-12-30T10:00:00Z',
    editedAt: '2026-12-30T11:00:00Z'
  },
  snippet: marked('Agreed on the launch date', 'launch')
};

function results(fields: Partial<SearchResults> = {}): SearchResults {
  return {
    items: [],
    nextCursor: null,
    topPeople: [],
    topGroups: [],
    morePeople: false,
    moreGroups: false,
    hashtags: [],
    ...fields
  };
}

function renderSearch(path: string, answer: (request: MockRequest) => Response) {
  const routes: MockRoutes = {'GET /api/v1/search': answer};
  return renderApp(path, {routes});
}

/** Waits for the page's one announcer (ui/announce.ts) to say how the search went. */
async function announced(text: string) {
  await waitFor(() => expect(lastAnnouncement()).toBe(text));
}

function link(name: string | RegExp) {
  return screen.getByRole('link', {name});
}

describe('search page', () => {
  it('explains what to do before anything is searched', async () => {
    const {api} = renderSearch('/search', () => json(results()));

    expect(await screen.findByRole('heading', {level: 1, name: 'Search'})).toBeDefined();
    expect(screen.getByRole('heading', {name: 'Search Beacon'})).toBeDefined();
    expect(screen.getByRole('searchbox', {name: 'Search for'})).toBeDefined();
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(api.calls('GET /api/v1/search')).toHaveLength(0);
    await waitFor(() => expect(document.title).toBe('Search · Northwind'));
  });

  it('shows the best people and groups above posts and comments, each linking to its page', async () => {
    const {api} = renderSearch('/search?q=launch', () =>
      json(
        results({
          topPeople: [ada, theo],
          topGroups: [designResult, leadershipResult],
          morePeople: true,
          items: [postResult(1), reply]
        })
      )
    );

    await announced('6 results for “launch”.');
    const request = api.calls('GET /api/v1/search')[0];
    expect(request?.url.searchParams.get('q')).toBe('launch');
    expect(request?.url.searchParams.has('type')).toBe(false);
    expect(request?.url.searchParams.get('limit')).toBe('20');
    await waitFor(() => expect(document.title).toBe('Search: launch · Northwind'));

    const people = screen.getByRole('list', {name: 'People'});
    expect(within(people).getByRole('link', {name: 'Maya Lindqvist'}).getAttribute('href')).toBe(
      `/people/${owner.id}`
    );
    expect(people.textContent).toContain('Chief Operating Officer · Operations');
    expect(screen.getByRole('button', {name: 'See all people'})).toBeDefined();

    const groups = screen.getByRole('list', {name: 'Groups'});
    expect(within(groups).getByRole('link', {name: 'Design'}).getAttribute('href')).toBe(
      `/groups/${design.id}`
    );
    expect(groups.textContent).toContain('Open group');
    expect(groups.textContent).toContain('8 members');
    expect(groups.textContent).toContain('You’re a member');
    expect(groups.textContent).toContain('Launch critiques and research');
    expect(groups.textContent).toContain('Closed group');
    expect(groups.textContent).toContain('Archived');
    expect(screen.queryByRole('button', {name: 'See all groups'})).toBeNull();

    const content = screen.getByRole('list', {name: 'Posts and comments'});
    expect(
      within(content)
        .getByRole('link', {name: 'Post by Maya Lindqvist in Design'})
        .getAttribute('href')
    ).toBe(`/posts/${postId(1)}`);
    // A reply links to the post it's on.
    expect(
      within(content)
        .getByRole('link', {name: 'Reply by Theo Mensah on a post in Design'})
        .getAttribute('href')
    ).toBe(`/posts/${postId(1)}`);
    expect(content.textContent).toContain('Edited');
    expect(within(content).getAllByRole('listitem')).toHaveLength(2);
  });

  it('shows snippets as text, marking exactly the highlighted parts', async () => {
    // Markup and Markdown in what people wrote show as written; the ranges count UTF-16 code
    // units, so the family emoji (8 units) comes before the second match.
    const text = 'Use <b>bold</b> and **stars** 👩‍👩‍👧 launch';
    renderSearch('/search?q=launch&type=posts', () =>
      json(
        results({
          items: [
            postResult(1, {
              text,
              highlights: [
                {start: 4, end: 15},
                {start: 39, end: 45}
              ]
            })
          ]
        })
      )
    );

    const list = await screen.findByRole('list', {name: 'Posts matching “launch”'});
    const item = within(list).getByRole('listitem');
    expect(item.textContent).toContain(text);
    expect(item.querySelector('b')).toBeNull();
    expect(item.querySelector('strong')).toBeNull();
    const marks = [...item.querySelectorAll('mark')].map(mark => mark.textContent);
    expect(marks).toEqual(['<b>bold</b>', 'launch']);
  });

  it('searches one kind when its tab is chosen, keeping it in the address', async () => {
    const {user, api, router} = renderSearch('/search?q=launch', ({url}) =>
      url.searchParams.get('type') === 'people'
        ? json(results({items: [ada, theo]}))
        : json(results({topPeople: [ada], items: [postResult(1)]}))
    );
    await announced('2 results for “launch”.');

    await user.click(screen.getByRole('tab', {name: 'People'}));

    await announced('2 results for “launch”.');
    expect(await screen.findByRole('list', {name: 'People matching “launch”'})).toBeDefined();
    expect(router.state.location.search).toEqual({q: 'launch', type: 'people'});
    const requests = api.calls('GET /api/v1/search');
    expect(requests.at(-1)?.url.searchParams.get('type')).toBe('people');

    await user.click(screen.getByRole('tab', {name: 'All'}));
    expect(router.state.location.search).toEqual({q: 'launch'});
  });

  it('says how each search went through the page’s one announcer, tab after tab', async () => {
    const {user} = renderSearch('/search?q=launch', ({url}) =>
      url.searchParams.get('type') === 'people'
        ? json(results({items: [ada, theo]}))
        : json(results({items: [postResult(1)]}))
    );
    await announced('1 result for “launch”.');

    await user.click(screen.getByRole('tab', {name: 'People'}));

    await announced('2 results for “launch”.');
    // No live region of the panel's own: each tab's panel is new, and Safari misses what a
    // region new to the page says first.
    const panel = screen.getByRole('tabpanel');
    expect(within(panel).queryAllByRole('status')).toEqual([]);
    expect(panel.querySelector('[aria-live]')).toBeNull();
  });

  it('opens the People tab from "See all people", with focus on the tab', async () => {
    const {user, router} = renderSearch('/search?q=ma', ({url}) =>
      url.searchParams.get('type') === 'people'
        ? json(results({items: [ada, theo]}))
        : json(results({topPeople: [ada], morePeople: true}))
    );

    await user.click(await screen.findByRole('button', {name: 'See all people'}));

    await waitFor(() => expect(router.state.location.search).toEqual({q: 'ma', type: 'people'}));
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('tab', {name: 'People'}))
    );
  });

  it('shows more results a page at a time, and says how many there are', async () => {
    const {user, api} = renderSearch('/search?q=launch&type=posts', ({url}) =>
      url.searchParams.get('cursor') === 'page-2'
        ? json(results({items: [postResult(3)]}))
        : json(results({items: [postResult(1), postResult(2)], nextCursor: 'page-2'}))
    );
    await announced('2 results for “launch”. Show more for more results.');

    await user.click(screen.getByRole('button', {name: 'Show more'}));

    await announced('3 results for “launch”.');
    const list = screen.getByRole('list', {name: 'Posts matching “launch”'});
    expect(within(list).getAllByRole('listitem')).toHaveLength(3);
    expect(screen.queryByRole('button', {name: 'Show more'})).toBeNull();
    const requests = api.calls('GET /api/v1/search');
    expect(requests).toHaveLength(2);
    expect(requests[1]?.url.searchParams.get('cursor')).toBe('page-2');
    expect(requests[1]?.url.searchParams.get('type')).toBe('posts');
  });

  it('says when nothing matches, and offers to search everything', async () => {
    const {user, router} = renderSearch('/search?q=zzz&type=groups', () => json(results()));

    expect(await screen.findByRole('heading', {name: 'No results for “zzz”'})).toBeDefined();
    await announced('No results for “zzz”.');
    await user.click(screen.getByRole('button', {name: 'Search everything'}));
    await waitFor(() => expect(router.state.location.search).toEqual({q: 'zzz'}));
  });

  it('explains a failed search and tries again', async () => {
    let calls = 0;
    const {user} = renderSearch('/search?q=launch', () =>
      ++calls === 1
        ? problem(503, 'busy', {}, {'Retry-After': '5'})
        : json(results({items: [postResult(1)]}))
    );

    expect(await screen.findByRole('heading', {name: 'The search couldn’t be done'})).toBeDefined();
    expect(screen.getByText('The search took too long. Try more specific words.')).toBeDefined();
    await user.click(screen.getByRole('button', {name: 'Try again'}));

    await announced('1 result for “launch”.');
    expect(link('Post by Maya Lindqvist in Design')).toBeDefined();
  });

  it('shows what the server says is wrong with the query', async () => {
    renderSearch('/search?q=%23a%20%23b%20%23c%20%23d%20%23e%20%23f', () =>
      problem(422, 'validation_failed', {
        errors: [{field: 'q', message: 'Search for at most 5 hashtags at once.'}]
      })
    );

    expect(await screen.findByText('Search for at most 5 hashtags at once.')).toBeDefined();
    expect(screen.queryByRole('button', {name: 'Try again'})).toBeNull();
  });

  it('says which hashtags it searched for, linking to their feeds', async () => {
    renderSearch('/search?q=%23Launch%20%23beta', () =>
      json(
        results({
          hashtags: ['launch', 'beta'],
          items: [postResult(1, marked('Ready for #Launch and the #beta', '#'))]
        })
      )
    );

    expect((await screen.findByRole('link', {name: '#launch'})).getAttribute('href')).toBe(
      '/hashtags/launch'
    );
    expect(link('#beta').getAttribute('href')).toBe('/hashtags/beta');
    expect(screen.getByText(/that you can see, newest first/)).toBeDefined();
  });

  it('searches what is typed when it is submitted', async () => {
    const {user, api, router} = renderSearch('/search', () =>
      json(results({items: [postResult(1)]}))
    );
    const field = await screen.findByRole('searchbox', {name: 'Search for'});

    await user.type(field, '  launch plan {Enter}');

    await waitFor(() => expect(router.state.location.search).toEqual({q: 'launch plan'}));
    await announced('1 result for “launch plan”.');
    expect(api.calls('GET /api/v1/search')[0]?.url.searchParams.get('q')).toBe('launch plan');

    // Too long: said at once, and nothing is sent.
    await user.clear(field);
    await user.click(field);
    await user.paste('a'.repeat(201));
    await user.keyboard('{Enter}');
    expect(await screen.findByText('Use at most 200 characters.')).toBeDefined();
    expect(api.calls('GET /api/v1/search')).toHaveLength(1);
  });

  it('keeps the search in step with the address', async () => {
    const {router} = renderSearch('/search?q=launch', () => json(results()));
    const field = await screen.findByRole('searchbox', {name: 'Search for'});
    expect((field as HTMLInputElement).value).toBe('launch');

    await router.navigate({to: '/search', search: {q: 'plans'}});

    await waitFor(() => expect((field as HTMLInputElement).value).toBe('plans'));
    await router.navigate({to: '/search', search: {q: 'x', type: 'chats' as never}});
    await waitFor(() => expect(router.state.location.search).toEqual({q: 'x'}));
  });
});

describe('search page layout', () => {
  const TWO_COLUMNS_FROM_XL = style({
    gridTemplateColumns: {xl: ['minmax(0, 1fr)', 'minmax(0, 1fr)']}
  });
  const ACROSS = style({gridColumnStart: 1, gridColumnEnd: -1});
  const MEASURE = style({maxWidth: '[72ch]'});

  /** Whether `element` has every class `styles` sets, leaving out each call's own marker. */
  function hasStyle(element: Element | null | undefined, styles: string): boolean {
    const own = new Set(element?.className.split(' '));
    return styles
      .split(' ')
      .filter(name => name !== '' && !name.startsWith('-macro-static-'))
      .every(name => own.has(name));
  }

  const section = (name: string) => screen.getByRole('region', {name});

  it('spans the page', async () => {
    renderSearch('/search?q=launch', () => json(results({items: [postResult(1)]})));

    await announced('1 result for “launch”.');
    expect(document.querySelector<HTMLElement>('[data-page-width]')?.dataset.pageWidth).toBe(
      'full'
    );
  });

  it('puts people beside groups from 1280px, then posts and comments across both', async () => {
    renderSearch('/search?q=launch', () =>
      json(results({topPeople: [ada], topGroups: [designResult], items: [postResult(1)]}))
    );
    await announced('3 results for “launch”.');

    const [people, groups, content] = ['People', 'Groups', 'Posts and comments'].map(section);
    // One grid, in the order they're read at every width.
    const grid = people!.parentElement;
    expect(groups!.parentElement).toBe(grid);
    expect(content!.parentElement).toBe(grid);
    expect(people!.nextElementSibling).toBe(groups);
    expect(groups!.nextElementSibling).toBe(content);
    expect(hasStyle(grid, TWO_COLUMNS_FROM_XL)).toBe(true);
    expect(hasStyle(people, ACROSS)).toBe(false);
    expect(hasStyle(groups, ACROSS)).toBe(false);
    expect(hasStyle(content, ACROSS)).toBe(true);
  });

  it('gives people or groups the whole width when they come alone', async () => {
    renderSearch('/search?q=launch', () =>
      json(results({topGroups: [designResult], items: [postResult(1)]}))
    );
    await announced('2 results for “launch”.');

    expect(hasStyle(section('Groups'), ACROSS)).toBe(true);
    expect(hasStyle(section('Posts and comments'), ACROSS)).toBe(true);
  });

  it('keeps excerpts, descriptions and notes to a readable measure', async () => {
    renderSearch('/search?q=%23launch', () =>
      json(results({hashtags: ['launch'], topGroups: [designResult], items: [postResult(1)]}))
    );
    await announced('2 results for “#launch”.');

    const groups = section('Groups');
    expect(hasStyle(within(groups).getByText('critiques and research', {exact: false}), MEASURE)).toBe(
      true
    );
    const snippet = within(section('Posts and comments')).getByText('plan 1', {exact: false});
    expect(hasStyle(snippet, MEASURE)).toBe(true);
    expect(hasStyle(screen.getByText(/that you can see, newest first/), MEASURE)).toBe(true);
  });
});
