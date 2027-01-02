import type {AddSampleDataRequest, SampleDataStatus, User} from '@beacon/core';
import {act, screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';
import {admin, member, owner} from '../test/fixtures';
import {json, problem, type MockRoutes} from '../test/mockApi';
import {renderApp} from '../test/renderApp';
import {
  addingSampleData,
  failedSampleData,
  noSampleData,
  readySampleData,
  removingSampleData,
  SAMPLE_DATA_FAILURE
} from '../test/sampleDataFixtures';

/** Text inside a toast (S2's toasts are alert dialogs). */
const TOAST = '[role="alertdialog"] *';

const STATUS = 'GET /api/v1/admin/sample-data';
const ADD = 'POST /api/v1/admin/sample-data';
const REMOVE = 'DELETE /api/v1/admin/sample-data';

/**
 * Status answers, one request at a time, staying on the last. `next` replaces what's left, as
 * when adding or removing starts.
 */
function statusAnswers(...answers: SampleDataStatus[]) {
  let queue = [...answers];
  return {
    handler: () => json(queue.length > 1 ? queue.shift() : queue[0]),
    next(...later: SampleDataStatus[]) {
      queue = [...later];
    }
  };
}

function renderSampleData(routes: MockRoutes, user: User = owner) {
  return renderApp('/admin/sample-data', {user, routes});
}

type UserEvents = ReturnType<typeof renderApp>['user'];

/** Presses a page button, then the same action in the dialog that confirms it. */
async function confirm(user: UserEvents, action: string) {
  await user.click(await screen.findByRole('button', {name: action}));
  const dialog = await screen.findByRole('alertdialog');
  await user.click(within(dialog).getByRole('button', {name: action}));
}

/** The text screen readers are told about politely, when it's `text`. */
function announced(text: string) {
  return screen.queryByText(text, {selector: '[role="status"]'});
}

describe('admin: sample data', () => {
  it('says when sample data is turned off on this server, and how to turn it on', async () => {
    const {api} = renderSampleData({[STATUS]: () => problem(404, 'not_found')});

    expect(await screen.findByRole('heading', {level: 1, name: 'Sample data'})).toBeDefined();
    expect(
      await screen.findByRole('heading', {
        level: 2,
        name: 'Sample data is turned off on this server'
      })
    ).toBeDefined();
    expect(screen.getByText('BEACON_SAMPLE_DATA=on').tagName).toBe('CODE');
    expect(screen.queryByRole('button', {name: 'Add sample data'})).toBeNull();
    expect(api.calls(STATUS)).toHaveLength(1);
  });

  it('tells anyone but owners that only owners can use it, without asking the server', async () => {
    const routes = {[STATUS]: statusAnswers(noSampleData).handler};

    const {api, unmount} = renderSampleData(routes, admin);
    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: 'Only owners can add or remove sample data'
      })
    ).toBeDefined();
    expect(screen.getByRole('link', {name: 'Manage people'}).getAttribute('href')).toBe(
      '/admin/people'
    );
    expect(api.calls(STATUS)).toHaveLength(0);
    unmount();

    const asMember = renderSampleData(routes, member);
    expect(
      await screen.findByRole('heading', {level: 1, name: 'You don’t have access to Admin'})
    ).toBeDefined();
    expect(asMember.api.calls(STATUS)).toHaveLength(0);
  });

  it('offers three sizes, and adds 300 people once confirmed', async () => {
    const status = statusAnswers(noSampleData);
    const {user, api} = renderSampleData({
      [STATUS]: status.handler,
      [ADD]: ({body}) => {
        const {people} = body as AddSampleDataRequest;
        status.next(addingSampleData(0, 'people', people));
        return json(addingSampleData(0, 'people', people), {status: 202});
      }
    });

    expect(await screen.findByRole('heading', {level: 2, name: 'Add sample data'})).toBeDefined();
    expect(screen.getByRole('list').textContent).toContain(
      'People with job titles, departments, cities and reporting lines, most with a placeholder ' +
        'photo.'
    );
    expect(screen.getByText('@sample.invalid').tagName).toBe('CODE');
    const sizes = screen.getByRole('radiogroup', {name: 'Size'});
    expect(within(sizes).getAllByRole('radio').map(radio => radio.getAttribute('value'))).toEqual(
      ['50', '300', '3000']
    );
    expect(
      screen.getByRole('radio', {
        name: '3,000 people',
        description: 'A large organisation. Adding it takes a few seconds.'
      })
    ).toBeDefined();
    expect(screen.getByRole<HTMLInputElement>('radio', {name: '300 people'}).checked).toBe(true);

    await user.click(screen.getByRole('button', {name: 'Add sample data'}));
    let dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByRole('heading', {name: 'Add sample data?'})).toBeDefined();
    expect(dialog.textContent).toContain('This adds 300 made-up people to Northwind');
    await user.click(within(dialog).getByRole('button', {name: 'Cancel'}));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(api.calls(ADD)).toHaveLength(0);

    await user.click(screen.getByRole('button', {name: 'Add sample data'}));
    dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', {name: 'Add sample data'}));

    // The button pressed is gone, so focus moves to the heading, which says what's happening.
    const heading = await screen.findByRole('heading', {level: 2, name: 'Adding sample data'});
    await waitFor(() => expect(document.activeElement).toBe(heading));
    const [add] = api.calls(ADD);
    expect(add?.body).toEqual({people: 300});
    expect(add?.headers.get('X-Beacon-Client')).toBe('web');
    const progress = screen.getByRole('progressbar', {name: 'Creating people and reporting lines'});
    expect(progress.getAttribute('aria-valuenow')).toBe('0');
    expect(screen.getByText('It keeps going if you leave this page.')).toBeDefined();
    expect(screen.queryByRole('radiogroup')).toBeNull();
  });

  it('adds the size chosen, showing it has started before any progress is known', async () => {
    const {user, api} = renderSampleData({
      [STATUS]: statusAnswers(noSampleData).handler,
      [ADD]: () =>
        json({...addingSampleData(0, 'people', 3000), progress: null, step: null}, {status: 202})
    });

    await user.click(await screen.findByRole('radio', {name: '3,000 people'}));
    await user.click(screen.getByRole('button', {name: 'Add sample data'}));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain('This adds 3,000 made-up people to Northwind');
    await user.click(within(dialog).getByRole('button', {name: 'Add sample data'}));

    await screen.findByRole('heading', {level: 2, name: 'Adding sample data'});
    expect(api.calls(ADD).map(request => request.body)).toEqual([{people: 3000}]);
    const progress = screen.getByRole('progressbar', {name: 'Getting started'});
    expect(progress.hasAttribute('aria-valuenow')).toBe(false);
  });

  it('follows the progress every second, announcing each step, until sample data is added', async () => {
    vi.useFakeTimers({shouldAdvanceTime: true});
    try {
      const {api} = renderSampleData({
        [STATUS]: statusAnswers(
          addingSampleData(10, 'people'),
          addingSampleData(55, 'engagement'),
          readySampleData
        ).handler
      });

      const first = await screen.findByRole('progressbar', {
        name: 'Creating people and reporting lines'
      });
      expect(first.getAttribute('aria-valuenow')).toBe('10');
      expect(screen.getByRole('heading', {level: 2, name: 'Adding sample data'})).toBeDefined();
      // The heading introduces the first step.
      expect(announced('Creating people and reporting lines')).toBeNull();

      await act(() => vi.advanceTimersByTimeAsync(1000));
      const next = await screen.findByRole('progressbar', {
        name: 'Adding comments, reactions and polls'
      });
      expect(next.getAttribute('aria-valuenow')).toBe('55');
      expect(announced('Adding comments, reactions and polls')).not.toBeNull();

      await act(() => vi.advanceTimersByTimeAsync(1000));
      // The toast, a short phrase without a full stop (playbook A3), beside the heading.
      expect(await screen.findByText('Sample data added', {selector: TOAST})).toBeDefined();
      expect(screen.getByRole('heading', {level: 2, name: 'Sample data added'})).toBeDefined();
      expect(screen.queryByRole('progressbar')).toBeNull();
      expect(api.calls(STATUS)).toHaveLength(3);

      // Nothing changes once it's ready, so nothing more is asked.
      await act(() => vi.advanceTimersByTimeAsync(5000));
      expect(api.calls(STATUS)).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows what was added and when, without announcing it on arrival', async () => {
    renderSampleData({[STATUS]: statusAnswers(readySampleData).handler});

    expect(await screen.findByRole('heading', {level: 2, name: 'Sample data added'})).toBeDefined();
    await waitFor(() => expect(document.title).toBe('Sample data · Northwind'));
    expect(screen.getByText(/^Added 1 Jan 2027, /)).toBeDefined();
    expect(screen.getAllByRole('term').map(term => term.textContent)).toEqual([
      'People',
      'Groups',
      'Posts',
      'Polls',
      'Comments',
      'Reactions',
      'Votes',
      'Views',
      'Chats',
      'Chat messages'
    ]);
    expect(screen.getAllByRole('definition').map(count => count.textContent)).toEqual([
      '3,000',
      '24',
      '1,512',
      '61',
      '9,874',
      '23,456',
      '4,321',
      '123,456',
      '2,345',
      '17,890'
    ]);
    expect(screen.getByRole('button', {name: 'Remove sample data'})).toBeDefined();
    expect(screen.queryByRole('button', {name: 'Add sample data'})).toBeNull();
    expect(screen.queryByText('Sample data added', {selector: TOAST})).toBeNull();
  });

  it('removes sample data after a warning, follows it, and says when it’s gone', async () => {
    vi.useFakeTimers({shouldAdvanceTime: true});
    try {
      const status = statusAnswers(readySampleData);
      const {user, api} = renderSampleData({
        [STATUS]: status.handler,
        [REMOVE]: () => {
          status.next(removingSampleData(60), noSampleData);
          return json(removingSampleData(0), {status: 202});
        }
      });

      await user.click(await screen.findByRole('button', {name: 'Remove sample data'}));
      const dialog = await screen.findByRole('alertdialog');
      expect(within(dialog).getByRole('heading', {name: 'Remove sample data?'})).toBeDefined();
      expect(dialog.textContent).toContain(
        'This deletes every sample person and sample group, and everything sample people posted.'
      );
      expect(dialog.textContent).toContain(
        'Nothing real is deleted, except what real people did in sample groups or on sample ' +
          'posts: posts, comments, replies, reactions, votes and views, and memberships of and ' +
          'requests to join sample groups, and one-to-one chats with sample people, with both ' +
          'sides’ messages.'
      );
      expect(dialog.textContent).toContain(
        'Sample people leave other group chats, with their messages.'
      );
      expect(dialog.textContent).toContain(
        'Real posts and comments that mention a sample person stay as they are.'
      );
      expect(dialog.textContent).not.toContain('Nothing else changes');
      await user.click(within(dialog).getByRole('button', {name: 'Remove sample data'}));

      const heading = await screen.findByRole('heading', {level: 2, name: 'Removing sample data'});
      await waitFor(() => expect(document.activeElement).toBe(heading));
      const [remove] = api.calls(REMOVE);
      expect(remove?.headers.get('X-Beacon-Client')).toBe('web');
      const progress = screen.getByRole('progressbar', {
        name: 'Deleting sample people, groups and posts'
      });
      expect(progress.getAttribute('aria-valuenow')).toBe('0');

      await act(() => vi.advanceTimersByTimeAsync(1000));
      await waitFor(() =>
        expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('60')
      );

      await act(() => vi.advanceTimersByTimeAsync(1000));
      expect(await screen.findByText('Sample data removed', {selector: TOAST})).toBeDefined();
      expect(screen.getByRole('heading', {level: 2, name: 'Add sample data'})).toBeDefined();
      expect(screen.getByRole('button', {name: 'Add sample data'})).toBeDefined();
      expect(screen.queryByRole('button', {name: 'Remove sample data'})).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows what went wrong in a failed run, with the actions the server allows', async () => {
    const {unmount} = renderSampleData({[STATUS]: statusAnswers(failedSampleData).handler});

    expect(
      await screen.findByRole('heading', {level: 2, name: 'Something went wrong'})
    ).toBeDefined();
    expect(screen.getByText(SAMPLE_DATA_FAILURE)).toBeDefined();
    expect(screen.getByRole('button', {name: 'Remove sample data'})).toBeDefined();
    expect(screen.queryByRole('button', {name: 'Add sample data'})).toBeNull();
    expect(screen.queryByRole('radiogroup')).toBeNull();
    unmount();

    renderSampleData({[STATUS]: statusAnswers({...failedSampleData, canAdd: true}).handler});
    expect(await screen.findByText(SAMPLE_DATA_FAILURE)).toBeDefined();
    expect(screen.getByRole('button', {name: 'Remove sample data'})).toBeDefined();
    expect(screen.getByRole('button', {name: 'Add sample data'})).toBeDefined();
    expect(screen.getByRole('radiogroup', {name: 'Size'})).toBeDefined();
  });

  it('explains when sample data is already being added or removed, and shows it', async () => {
    const {user, api} = renderSampleData({
      [STATUS]: statusAnswers(noSampleData, addingSampleData(20, 'groups')).handler,
      [ADD]: () => problem(409, 'sample_data_busy')
    });

    await confirm(user, 'Add sample data');

    const message = await screen.findByText(
      'Sample data is being added or removed. Wait for it to finish.'
    );
    await waitFor(() => expect(document.activeElement).toBe(message.closest('[role="alert"]')));
    expect(await screen.findByRole('progressbar', {name: 'Creating groups'})).toBeDefined();
    expect(api.calls(STATUS)).toHaveLength(2);
  });

  it('explains when sample data is already there, and shows it', async () => {
    const {user} = renderSampleData({
      [STATUS]: statusAnswers(noSampleData, readySampleData).handler,
      [ADD]: () => problem(409, 'sample_data_exists')
    });

    await confirm(user, 'Add sample data');

    expect(
      await screen.findByText('Sample data is already there. Remove it first.')
    ).toBeDefined();
    expect(await screen.findByRole('heading', {level: 2, name: 'Sample data added'})).toBeDefined();
    expect(screen.getByRole('button', {name: 'Remove sample data'})).toBeDefined();
  });

  it('explains other failures as the rest of the app does', async () => {
    const {user} = renderSampleData({
      [STATUS]: statusAnswers(readySampleData).handler,
      [REMOVE]: () => new Response('Service unavailable', {status: 503})
    });

    await confirm(user, 'Remove sample data');

    expect(
      await screen.findByText('Beacon ran into a problem. Try again in a moment.')
    ).toBeDefined();
    expect(screen.getByRole('heading', {level: 2, name: 'Sample data added'})).toBeDefined();
  });

  it('offers to try again when the status can’t be loaded', async () => {
    let isDown = true;
    const {user} = renderSampleData({
      [STATUS]: () =>
        isDown ? new Response('Service unavailable', {status: 503}) : json(noSampleData)
    });

    expect(
      await screen.findByRole('heading', {level: 2, name: 'Sample data couldn’t be loaded'})
    ).toBeDefined();
    expect(screen.getByText('Beacon ran into a problem. Try again in a moment.')).toBeDefined();
    isDown = false;
    await user.click(screen.getByRole('button', {name: 'Try again'}));

    expect(await screen.findByRole('heading', {level: 2, name: 'Add sample data'})).toBeDefined();
  });
});

/** What the page element says about its width. */
const pageWidth = () =>
  document.querySelector<HTMLElement>('[data-page-width]')?.dataset.pageWidth;

describe('admin: sample data’s width', () => {
  it('keeps to a form’s width', async () => {
    renderSampleData({[STATUS]: statusAnswers(noSampleData).handler});

    await screen.findByRole('button', {name: 'Add sample data'});
    expect(pageWidth()).toBe('form');
  });
});
