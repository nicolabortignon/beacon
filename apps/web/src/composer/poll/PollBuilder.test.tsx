import {type CreatePostRequest, IDEMPOTENCY_KEY_HEADER} from '@beacon/core';
import {screen, waitFor, within} from '@testing-library/react';
import {useState} from 'react';
import {describe, expect, it} from 'vitest';
import {EDITOR_LOADS} from '../../test/editorLoads';
import {
  design,
  groupRefOf,
  groupSummaryOf,
  owner,
  postFixture,
  summaryOf
} from '../../test/fixtures';
import {json, type MockRequest, type MockRoutes, problem} from '../../test/mockApi';
import {renderApp} from '../../test/renderApp';
import {renderComponent} from '../../test/renderComponent';
import {PostComposer, preloadComposer} from '../index';
import {usePollComposer} from './PollBuilder';

// The date picker loads in a chunk of its own, with the date library, when "On a date and time" is
// chosen. It loads here, before any test: on a busy machine its first load could outlast the
// one-second wait for it.
await Promise.all([preloadComposer(), import('./ClosingDatePicker')]);

const CREATE = 'POST /api/v1/groups/:id/posts';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function created({body}: MockRequest): Response {
  return json(
    postFixture(50, {body: (body as CreatePostRequest).body, author: summaryOf(owner)}),
    {status: 201}
  );
}

function renderComposer(routes: MockRoutes = {}) {
  const rendered = renderComponent(<PostComposer groups={[groupRefOf(design)]} />, {
    routes: {[CREATE]: created, ...routes}
  });
  return {...rendered, editor: () => screen.findByRole('textbox', {name: 'Write a post'})};
}

const poll = () => screen.getByRole('group', {name: 'Poll'});
const optionFields = () => within(poll()).getAllByRole('textbox', {name: /^Option \d+$/});

describe('the poll builder', () => {
  it('adds a poll with two options, starting on the first', async () => {
    const {user, editor} = renderComposer();
    await editor();

    await user.click(screen.getByRole('button', {name: 'Add poll'}));

    expect(optionFields()).toHaveLength(2);
    expect(within(poll()).getByRole('textbox', {name: 'Option 1'})).toBeDefined();
    await waitFor(() =>
      expect(document.activeElement).toBe(within(poll()).getByRole('textbox', {name: 'Option 1'}))
    );
    expect(within(poll()).queryByRole('button', {name: /^Remove option/})).toBeNull();
    expect(within(poll()).getByRole('switch', {name: 'Allow multiple answers'})).toBeDefined();
  });

  it('adds options up to ten, each past the second removable', async () => {
    const {user, editor} = renderComposer();
    await editor();
    await user.click(screen.getByRole('button', {name: 'Add poll'}));

    for (let count = 3; count <= 10; count++) {
      await user.click(within(poll()).getByRole('button', {name: 'Add option'}));
      await waitFor(() =>
        expect(document.activeElement).toBe(
          within(poll()).getByRole('textbox', {name: `Option ${count}`})
        )
      );
    }

    expect(optionFields()).toHaveLength(10);
    expect(within(poll()).queryByRole('button', {name: 'Add option'})).toBeNull();
    await user.click(within(poll()).getByRole('button', {name: 'Remove option 10'}));
    expect(optionFields()).toHaveLength(9);
    expect(within(poll()).getByRole('button', {name: 'Add option'})).toBeDefined();
  });

  it('sends the poll with the post, whose text is its question', async () => {
    const {api, user, editor} = renderComposer();
    await user.click(await editor());
    await user.keyboard('Where should the summer party be?');

    await user.click(screen.getByRole('button', {name: 'Add poll'}));
    await user.type(within(poll()).getByRole('textbox', {name: 'Option 1'}), 'Park');
    await user.type(within(poll()).getByRole('textbox', {name: 'Option 2'}), 'Rooftop');
    await user.click(within(poll()).getByRole('switch', {name: 'Allow multiple answers'}));
    await user.click(screen.getByRole('button', {name: 'Post'}));

    await waitFor(() => expect(api.calls(CREATE)).toHaveLength(1));
    expect(api.calls(CREATE)[0]?.body).toEqual({
      body: 'Where should the summer party be?',
      poll: {options: ['Park', 'Rooftop'], multipleChoice: true, closesAt: null}
    });
    // The composer is ready for the next post, without a poll.
    expect(screen.queryByRole('group', {name: 'Poll'})).toBeNull();
    expect(screen.getByRole('button', {name: 'Add poll'})).toBeDefined();
  });

  it('says what’s wrong with the options, and sends nothing until it’s fixed', async () => {
    const {api, user, editor} = renderComposer();
    await user.click(await editor());
    await user.keyboard('Lunch?');
    await user.click(screen.getByRole('button', {name: 'Add poll'}));
    await user.click(within(poll()).getByRole('button', {name: 'Add option'}));
    await user.type(within(poll()).getByRole('textbox', {name: 'Option 1'}), 'Pizza');
    await user.type(within(poll()).getByRole('textbox', {name: 'Option 2'}), ' pizza');

    await user.click(screen.getByRole('button', {name: 'Post'}));

    const second = within(poll()).getByRole('textbox', {name: 'Option 2'});
    expect(second.getAttribute('aria-invalid')).toBe('true');
    expect(within(poll()).getByText('This is the same as option 1.')).toBeDefined();
    expect(within(poll()).getByText('Write an option, or remove it.')).toBeDefined();
    expect(api.calls(CREATE)).toHaveLength(0);
    // Focus goes to the first option that's wrong, whose message describes it.
    await waitFor(() => expect(document.activeElement).toBe(second));

    // Fixing an option clears its message at once.
    await user.clear(second);
    await user.type(second, 'Salad');
    expect(within(poll()).queryByText('This is the same as option 1.')).toBeNull();
    await user.click(within(poll()).getByRole('button', {name: 'Remove option 3'}));
    await user.click(screen.getByRole('button', {name: 'Post'}));

    await waitFor(() =>
      expect((api.calls(CREATE)[0]?.body as CreatePostRequest).poll?.options).toEqual([
        'Pizza',
        'Salad'
      ])
    );
  });

  it('clears what was wrong with the text once the poll is what’s wrong', async () => {
    const {user, editor} = renderComposer();
    await editor();
    await user.click(screen.getByRole('button', {name: 'Add poll'}));
    await user.click(await editor());
    await user.keyboard('   {Control>}{Enter}{/Control}');
    expect(await screen.findByText('Write something first.')).toBeDefined();

    await user.keyboard('Lunch?');
    await user.click(screen.getByRole('button', {name: 'Post'}));

    await waitFor(() => expect(screen.queryByText('Write something first.')).toBeNull());
    const first = within(poll()).getByRole('textbox', {name: 'Option 1'});
    await waitFor(() => expect(document.activeElement).toBe(first));
  });

  it('closes after a day, three days or a week, counted from posting', async () => {
    const {api, user, editor} = renderComposer();
    await user.click(await editor());
    await user.keyboard('Lunch?');
    await user.click(screen.getByRole('button', {name: 'Add poll'}));
    await user.type(within(poll()).getByRole('textbox', {name: 'Option 1'}), 'Pizza');
    await user.type(within(poll()).getByRole('textbox', {name: 'Option 2'}), 'Salad');

    await user.click(within(poll()).getByRole('button', {name: /Poll closes/}));
    const choices = await screen.findByRole('listbox');
    expect(within(choices).getAllByRole('option').map(option => option.textContent)).toEqual([
      'Never',
      'In 1 day',
      'In 3 days',
      'In 1 week',
      'On a date and time'
    ]);
    await user.click(within(choices).getByRole('option', {name: 'In 3 days'}));
    const before = Date.now();
    await user.click(screen.getByRole('button', {name: 'Post'}));

    await waitFor(() => expect(api.calls(CREATE)).toHaveLength(1));
    const closesAt = Date.parse(
      (api.calls(CREATE)[0]?.body as CreatePostRequest).poll?.closesAt ?? ''
    );
    expect(closesAt).toBeGreaterThanOrEqual(before + 3 * DAY);
    expect(closesAt).toBeLessThan(Date.now() + 3 * DAY + 1000);
  });

  it('closes at a chosen date and time, tomorrow on the hour to begin with', async () => {
    const {api, user, editor} = renderComposer();
    await user.click(await editor());
    await user.keyboard('Lunch?');
    await user.click(screen.getByRole('button', {name: 'Add poll'}));
    await user.type(within(poll()).getByRole('textbox', {name: 'Option 1'}), 'Pizza');
    await user.type(within(poll()).getByRole('textbox', {name: 'Option 2'}), 'Salad');

    await user.click(within(poll()).getByRole('button', {name: /Poll closes/}));
    const custom = await screen.findByRole('option', {name: 'On a date and time'});
    // The time is counted from the choice, not from the checks below: an hour could begin between
    // the two.
    const before = Date.now();
    await user.click(custom);
    const after = Date.now();
    expect(
      await within(poll()).findByRole('spinbutton', {name: /^hour, Closes on$/})
    ).toBeDefined();
    await user.click(screen.getByRole('button', {name: 'Post'}));

    await waitFor(() => expect(api.calls(CREATE)).toHaveLength(1));
    const closesAt = new Date(
      (api.calls(CREATE)[0]?.body as CreatePostRequest).poll?.closesAt ?? ''
    );
    expect(closesAt.getMinutes()).toBe(0);
    expect(closesAt.getTime()).toBeGreaterThan(before + DAY);
    // Up to an hour after this time tomorrow, or two across a change of the clocks.
    expect(closesAt.getTime()).toBeLessThanOrEqual(after + DAY + 2 * HOUR);
  });

  it('removes the poll, and returns to Add poll', async () => {
    const {api, user, editor} = renderComposer();
    await user.click(await editor());
    await user.keyboard('Lunch?');
    await user.click(screen.getByRole('button', {name: 'Add poll'}));

    await user.click(within(poll()).getByRole('button', {name: 'Remove poll'}));

    expect(screen.queryByRole('group', {name: 'Poll'})).toBeNull();
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', {name: 'Add poll'}))
    );
    await user.click(screen.getByRole('button', {name: 'Post'}));
    await waitFor(() => expect(api.calls(CREATE)[0]?.body).toEqual({body: 'Lunch?'}));
  });

  it('keeps the poll with a post that wasn’t published, to send again', async () => {
    let fail = true;
    const {api, user} = renderApp('/', {
      routes: {
        'GET /api/v1/groups': () => json({items: [groupSummaryOf(design)], nextCursor: null}),
        'GET /api/v1/feed': () => json({items: [], nextCursor: null, seenPostId: null}),
        [CREATE]: request => (fail ? problem(429, 'rate_limited') : created(request))
      }
    });
    await user.click(await screen.findByRole('textbox', {name: 'Write a post'}, EDITOR_LOADS));
    await user.keyboard('Lunch?');
    await user.click(screen.getByRole('button', {name: 'Add poll'}));
    await user.type(within(poll()).getByRole('textbox', {name: 'Option 1'}), 'Pizza');
    await user.type(within(poll()).getByRole('textbox', {name: 'Option 2'}), 'Salad');
    await user.click(screen.getByRole('button', {name: 'Post'}));

    const options = await screen.findByRole('list', {name: 'Poll options'});
    expect(within(options).getAllByRole('listitem').map(item => item.textContent)).toEqual([
      'Pizza',
      'Salad'
    ]);
    fail = false;
    await user.click(await screen.findByRole('button', {name: 'Retry'}));

    await waitFor(() => expect(api.calls(CREATE)).toHaveLength(2));
    expect(api.calls(CREATE)[1]?.body).toEqual(api.calls(CREATE)[0]?.body);
  });

  describe('with a post that wasn’t published', () => {
    const FEED_ROUTES: MockRoutes = {
      'GET /api/v1/groups': () => json({items: [groupSummaryOf(design)], nextCursor: null}),
      'GET /api/v1/feed': () => json({items: [], nextCursor: null, seenPostId: null})
    };
    const sent = (api: {calls: (route: string) => MockRequest[]}) =>
      api.calls(CREATE).map(request => ({
        key: request.headers.get(IDEMPOTENCY_KEY_HEADER),
        poll: (request.body as CreatePostRequest).poll
      }));

    /** Writes "Lunch?" with a poll closing in 3 days, and posts it. */
    async function postPoll(user: ReturnType<typeof renderApp>['user']) {
      await user.click(await screen.findByRole('textbox', {name: 'Write a post'}, EDITOR_LOADS));
      await user.keyboard('Lunch?');
      await user.click(screen.getByRole('button', {name: 'Add poll'}));
      await user.type(within(poll()).getByRole('textbox', {name: 'Option 1'}), 'Pizza');
      await user.type(within(poll()).getByRole('textbox', {name: 'Option 2'}), 'Salad');
      await user.click(within(poll()).getByRole('button', {name: /Poll closes/}));
      await user.click(await screen.findByRole('option', {name: 'In 3 days'}));
      await user.click(screen.getByRole('button', {name: 'Post'}));
    }

    it('counts a preset closing time from each send, keeping its key', async () => {
      let fail = true;
      const {api, user} = renderApp('/', {
        routes: {
          ...FEED_ROUTES,
          [CREATE]: request => (fail ? problem(429, 'rate_limited') : created(request))
        }
      });
      await postPoll(user);
      await screen.findByRole('button', {name: 'Retry'});
      fail = false;
      await new Promise(resolve => setTimeout(resolve, 5));

      await user.click(screen.getByRole('button', {name: 'Retry'}));

      await waitFor(() => expect(api.calls(CREATE)).toHaveLength(2));
      const [first, second] = sent(api);
      // Only refused so far, so nothing was posted with this key: the poll may change with it.
      expect(second?.key).toBe(first?.key);
      expect(Date.parse(second!.poll!.closesAt!)).toBeGreaterThan(Date.parse(first!.poll!.closesAt!));
      expect(Date.parse(second!.poll!.closesAt!)).toBeLessThanOrEqual(Date.now() + 3 * DAY);
    });

    it('repeats the poll exactly when the last try may have been posted', async () => {
      let fail = true;
      const {api, user} = renderApp('/', {
        routes: {
          ...FEED_ROUTES,
          [CREATE]: request => (fail ? new Response(null, {status: 503}) : created(request))
        }
      });
      await postPoll(user);
      await screen.findByRole('button', {name: 'Retry'});
      fail = false;
      await new Promise(resolve => setTimeout(resolve, 5));

      await user.click(screen.getByRole('button', {name: 'Retry'}));

      await waitFor(() => expect(api.calls(CREATE)).toHaveLength(2));
      const [first, second] = sent(api);
      expect(second).toEqual(first);
    });

    it('repeats the poll exactly while an earlier try may have been posted', async () => {
      let attempt = 0;
      const {api, user} = renderApp('/', {
        routes: {
          ...FEED_ROUTES,
          [CREATE]: request => {
            attempt += 1;
            if (attempt === 1) return new Response(null, {status: 503});
            if (attempt === 2) return problem(429, 'rate_limited');
            return created(request);
          }
        }
      });
      await postPoll(user);
      await user.click(await screen.findByRole('button', {name: 'Retry'}));
      await waitFor(() => expect(api.calls(CREATE)).toHaveLength(2));
      await new Promise(resolve => setTimeout(resolve, 5));

      await user.click(await screen.findByRole('button', {name: 'Retry'}));

      await waitFor(() => expect(api.calls(CREATE)).toHaveLength(3));
      const [first, second, third] = sent(api);
      expect(second).toEqual(first);
      expect(third).toEqual(first);
    });

    it('keeps the poll it sent with a fresh key, for a retry with that key', async () => {
      let attempt = 0;
      const reused = () =>
        problem(422, 'validation_failed', {
          errors: [{field: IDEMPOTENCY_KEY_HEADER, message: 'This key was already used.'}]
        });
      const {api, user} = renderApp('/', {
        routes: {
          ...FEED_ROUTES,
          [CREATE]: request => {
            attempt += 1;
            // Slow enough that a closing time counted again would differ.
            if (attempt === 1) {
              return new Promise<Response>(resolve => setTimeout(() => resolve(reused()), 10));
            }
            if (attempt === 2) return new Response(null, {status: 503});
            return created(request);
          }
        }
      });
      await postPoll(user);
      await screen.findByRole('button', {name: 'Retry'});
      await new Promise(resolve => setTimeout(resolve, 5));

      await user.click(screen.getByRole('button', {name: 'Retry'}));

      await waitFor(() => expect(api.calls(CREATE)).toHaveLength(3));
      const [first, second, third] = sent(api);
      expect(second?.key).not.toBe(first?.key);
      expect(second?.poll?.closesAt).not.toBe(first?.poll?.closesAt);
      expect(third).toEqual(second);
    });

    /** Posts "Lunch?" with its poll, which the server refuses; then opens Edit on it. */
    async function editRefusedPoll(user: ReturnType<typeof renderApp>['user']) {
      await postPoll(user);
      const card = (await screen.findByText('Not posted')).closest('article') as HTMLElement;
      await user.click(within(card).getByRole('button', {name: 'Edit'}));
      await within(card).findByRole('textbox', {name: 'Edit post'}, EDITOR_LOADS);
      return card;
    }

    const refusePoll = () =>
      problem(422, 'validation_failed', {
        errors: [{field: 'poll.options[1]', message: 'Make each option different.'}]
      });

    it('checks the poll put back before sending it again', async () => {
      const {api, user} = renderApp('/', {routes: {...FEED_ROUTES, [CREATE]: refusePoll}});
      const card = await editRefusedPoll(user);
      const second = within(card).getByRole('textbox', {name: 'Option 2'});

      await user.clear(second);
      await user.click(within(card).getByRole('button', {name: 'Post'}));

      expect(second.getAttribute('aria-invalid')).toBe('true');
      await waitFor(() => expect(document.activeElement).toBe(second));
      expect(api.calls(CREATE)).toHaveLength(1);
    });

    it('removes the poll put back, and sends the post without it', async () => {
      let fail = true;
      const {api, user} = renderApp('/', {
        routes: {...FEED_ROUTES, [CREATE]: request => (fail ? refusePoll() : created(request))}
      });
      const card = await editRefusedPoll(user);
      fail = false;

      await user.click(within(card).getByRole('button', {name: 'Remove poll'}));

      expect(within(card).queryByRole('group', {name: 'Poll'})).toBeNull();
      // A post that wasn't published never gains a poll it didn't have.
      expect(within(card).queryByRole('button', {name: 'Add poll'})).toBeNull();
      await waitFor(() =>
        expect(document.activeElement).toBe(within(card).getByRole('textbox', {name: 'Edit post'}))
      );
      await user.click(within(card).getByRole('button', {name: 'Post'}));
      await waitFor(() => expect(api.calls(CREATE)).toHaveLength(2));
      expect((api.calls(CREATE)[1]?.body as CreatePostRequest).poll).toBeUndefined();
    });

    it('offers no poll to a post that didn’t have one', async () => {
      const {user} = renderApp('/', {
        routes: {...FEED_ROUTES, [CREATE]: () => problem(429, 'rate_limited')}
      });
      await user.click(await screen.findByRole('textbox', {name: 'Write a post'}, EDITOR_LOADS));
      await user.keyboard('Lunch?');
      await user.click(screen.getByRole('button', {name: 'Post'}));
      const card = (await screen.findByText('Not posted')).closest('article') as HTMLElement;

      await user.click(within(card).getByRole('button', {name: 'Edit'}));

      await within(card).findByRole('textbox', {name: 'Edit post'}, EDITOR_LOADS);
      expect(within(card).queryByRole('button', {name: 'Add poll'})).toBeNull();
    });

    it('puts the poll back in the editor to change, and sends it changed', async () => {
      let fail = true;
      const {api, user} = renderApp('/', {
        routes: {
          ...FEED_ROUTES,
          [CREATE]: request =>
            fail
              ? problem(422, 'validation_failed', {
                  errors: [{field: 'poll.options[1]', message: 'Make each option different.'}]
                })
              : created(request)
        }
      });
      await postPoll(user);
      const card = (await screen.findByText('Not posted')).closest('article')!;
      fail = false;

      await user.click(within(card as HTMLElement).getByRole('button', {name: 'Edit'}));

      const restored = await within(card as HTMLElement).findByRole('group', {name: 'Poll'});
      const second = within(restored).getByRole('textbox', {name: 'Option 2'}) as HTMLInputElement;
      expect(
        (within(restored).getByRole('textbox', {name: 'Option 1'}) as HTMLInputElement).value
      ).toBe('Pizza');
      expect(second.value).toBe('Salad');
      expect(within(restored).getByRole('button', {name: /Poll closes/}).textContent).toContain(
        'In 3 days'
      );
      await user.clear(second);
      await user.type(second, 'Soup');
      await user.click(within(card as HTMLElement).getByRole('button', {name: 'Post'}));

      await waitFor(() => expect(api.calls(CREATE)).toHaveLength(2));
      const [first, again] = sent(api);
      expect(again?.poll?.options).toEqual(['Pizza', 'Soup']);
      expect(again?.key).not.toBe(first?.key);
      expect(Date.parse(again!.poll!.closesAt!)).toBeGreaterThan(Date.now() + 3 * DAY - 60_000);
    });
  });

  it('says what the server refused about a poll', async () => {
    const {user, editor} = renderComposer({
      [CREATE]: () =>
        problem(422, 'validation_failed', {
          errors: [{field: 'poll.closesAt', message: 'Polls close 5 minutes to 90 days ahead.'}]
        })
    });
    await user.click(await editor());
    await user.keyboard('Lunch?');
    await user.click(screen.getByRole('button', {name: 'Add poll'}));
    await user.type(within(poll()).getByRole('textbox', {name: 'Option 1'}), 'Pizza');
    await user.type(within(poll()).getByRole('textbox', {name: 'Option 2'}), 'Salad');
    await user.click(screen.getByRole('button', {name: 'Post'}));

    expect(
      await screen.findByText(
        'Your post in Design wasn’t published. Polls close 5 minutes to 90 days ahead.'
      )
    ).toBeDefined();
  });
});

/**
 * The poll's parts as the composer will place them once it has attachments (track B4b): the
 * builder in the frame, Add poll in the footer, turned off while the post has attachments.
 */
function PollParts({hasAttachments}: {hasAttachments: boolean}) {
  const poll = usePollComposer();
  return (
    <>
      <div data-testid="frame">{poll.builder}</div>
      <div data-testid="footer">{poll.renderAddButton({isDisabled: hasAttachments})}</div>
    </>
  );
}

/** The parts, with attachments that come and go. */
function WithAttachments() {
  const [hasAttachments, setHasAttachments] = useState(true);
  return (
    <>
      <button type="button" onClick={() => setHasAttachments(has => !has)}>
        Toggle attachments
      </button>
      <PollParts hasAttachments={hasAttachments} />
    </>
  );
}

describe('usePollComposer', () => {
  it('turns Add poll off while the post has attachments, as told when rendering', async () => {
    const {user} = renderComponent(<WithAttachments />);
    const add = () => within(screen.getByTestId('footer')).getByRole('button', {name: 'Add poll'});
    expect(add().hasAttribute('disabled')).toBe(true);

    await user.click(screen.getByRole('button', {name: 'Toggle attachments'}));

    expect(add().hasAttribute('disabled')).toBe(false);
  });

  it('puts the builder apart from Add poll, which goes while there’s a poll', async () => {
    const {user} = renderComponent(<PollParts hasAttachments={false} />);

    await user.click(screen.getByRole('button', {name: 'Add poll'}));

    expect(within(screen.getByTestId('frame')).getByRole('group', {name: 'Poll'})).toBeDefined();
    expect(within(screen.getByTestId('footer')).queryByRole('button')).toBeNull();
  });
});
