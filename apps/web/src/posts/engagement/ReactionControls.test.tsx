import type {ReactionSummary} from '@beacon/core';
import {screen, waitFor, within} from '@testing-library/react';
import {useState} from 'react';
import {describe, expect, it} from 'vitest';
import type {ReactionTarget} from '../../lib/engagementApi';
import {lastAnnouncement} from '../../test/announcements';
import {json, type MockHandler, problem} from '../../test/mockApi';
import {renderComponent} from '../../test/renderComponent';
import {ReactionControls} from './ReactionControls';
import {noReactions, withViewerReaction} from './reactions';

const POST = '0190a5d3-0000-7000-c000-000000000001';
const target: ReactionTarget = {kind: 'post', id: POST};

const twoLoves: ReactionSummary = {
  ...noReactions(),
  counts: {...noReactions().counts, love: 2},
  total: 2
};

/** Holds the summary as the query cache does, and shows it. Refresh stores `fresher`. */
function Harness({initial, fresher}: {initial: ReactionSummary; fresher?: ReactionSummary}) {
  const [summary, setSummary] = useState(initial);
  return (
    <>
      {fresher && (
        <button type="button" onClick={() => setSummary(fresher)}>
          Refresh
        </button>
      )}
      <ReactionControls
        target={target}
        summary={summary}
        write={setSummary}
        subject="the post by Theo Mensah"
      />
      <output aria-label="Summary">{`${summary.viewerReaction ?? 'none'} ${summary.total}`}</output>
    </>
  );
}

const shown = () => screen.getByRole('status', {name: 'Summary'}).textContent;

/** A server that answers each reaction request once `release` is called. */
function deferredServer() {
  const pending: Array<() => void> = [];
  const answer =
    (respond: (body: unknown) => Response): MockHandler =>
    ({body}) =>
      new Promise<Response>(resolve => pending.push(() => resolve(respond(body))));
  return {pending, answer};
}

describe('ReactionControls', () => {
  it('likes with one press, at once, and keeps what the server answers', async () => {
    const {api, user} = renderComponent(<Harness initial={twoLoves} />, {
      routes: {
        'PUT /api/v1/posts/:id/reaction': () =>
          json(withViewerReaction(twoLoves, 'like'))
      }
    });
    const like = screen.getByRole('button', {name: 'Like'});
    expect(like.getAttribute('aria-pressed')).toBe('false');

    await user.click(like);

    expect(shown()).toBe('like 3');
    expect(screen.getByRole('button', {name: 'Like'}).getAttribute('aria-pressed')).toBe('true');
    await waitFor(() => expect(api.calls('PUT /api/v1/posts/:id/reaction')).toHaveLength(1));
    expect(api.calls('PUT /api/v1/posts/:id/reaction')[0]?.body).toEqual({type: 'like'});
    // Once the server has it, screen readers hear so, politely.
    await waitFor(() => expect(lastAnnouncement()).toBe('Reacted with Like.'));
  });

  it('shows the reader’s reaction, and pressing it takes the reaction away', async () => {
    const loved = withViewerReaction(twoLoves, 'love');
    const {api, user} = renderComponent(<Harness initial={loved} />, {
      routes: {'DELETE /api/v1/posts/:id/reaction': () => json(twoLoves)}
    });
    const button = screen.getByRole('button', {name: 'Love'});
    expect(button.getAttribute('aria-pressed')).toBe('true');

    await user.click(button);

    expect(shown()).toBe('none 2');
    expect(screen.getByRole('button', {name: 'Like'}).getAttribute('aria-pressed')).toBe('false');
    await waitFor(() => expect(api.calls('DELETE /api/v1/posts/:id/reaction')).toHaveLength(1));
    await waitFor(() => expect(lastAnnouncement()).toBe('Reaction removed.'));
  });

  it('shows the reaction as the button’s icon, in its place beside the label', async () => {
    // S2 lays a toggle button out by its slots: an emoji outside the icon slot got a row of its
    // own, above the label, and spilled out of the 32px button.
    const iconOf = (name: string) =>
      screen.getByRole('button', {name}).querySelector<HTMLElement>(':scope > [slot="icon"]');
    const {user} = renderComponent(<Harness initial={twoLoves} />, {
      routes: {
        'PUT /api/v1/posts/:id/reaction': () => json(withViewerReaction(twoLoves, 'like'))
      }
    });
    expect(iconOf('Like')?.querySelector('svg')).not.toBeNull();

    await user.click(screen.getByRole('button', {name: 'Like'}));

    const icon = iconOf('Like');
    expect(icon?.textContent).toBe('👍');
    // Decorative: the label names the button.
    expect(icon?.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('chooses another reaction from the picker', async () => {
    const {api, user} = renderComponent(<Harness initial={twoLoves} />, {
      routes: {
        'PUT /api/v1/posts/:id/reaction': ({body}) =>
          json(withViewerReaction(twoLoves, (body as {type: 'insightful'}).type))
      }
    });

    await user.click(screen.getByRole('button', {name: 'Choose reaction'}));
    const dialog = await screen.findByRole('dialog', {name: 'Choose a reaction'});
    await user.click(within(dialog).getByRole('button', {name: 'Insightful'}));

    expect(shown()).toBe('insightful 3');
    expect(screen.getByRole('button', {name: 'Insightful'}).getAttribute('aria-pressed')).toBe(
      'true'
    );
    await waitFor(() =>
      expect(api.calls('PUT /api/v1/posts/:id/reaction')[0]?.body).toEqual({type: 'insightful'})
    );
    await waitFor(() => expect(lastAnnouncement()).toBe('Reacted with Insightful.'));
  });

  it('puts the reaction back as it was when the server refuses, and says why', async () => {
    const server = deferredServer();
    const {user} = renderComponent(<Harness initial={twoLoves} />, {
      routes: {
        'PUT /api/v1/posts/:id/reaction': server.answer(() => problem(409, 'group_archived'))
      }
    });

    await user.click(screen.getByRole('button', {name: 'Like'}));
    expect(shown()).toBe('like 3');
    await waitFor(() => expect(server.pending).toHaveLength(1));
    server.pending.shift()?.();

    await waitFor(() => expect(shown()).toBe('none 2'));
    expect(
      await screen.findByText(
        'Your reaction wasn’t saved. The group has been archived, so nobody can react in it.'
      )
    ).toBeDefined();
  });

  it('keeps counts that changed meanwhile when it puts the reaction back', async () => {
    const server = deferredServer();
    // Two more people reacted while the reader's like was on its way.
    const fresher: ReactionSummary = {
      ...twoLoves,
      counts: {...twoLoves.counts, love: 3, like: 1},
      total: 4
    };
    const {user} = renderComponent(<Harness initial={twoLoves} fresher={fresher} />, {
      routes: {
        'PUT /api/v1/posts/:id/reaction': server.answer(() => problem(409, 'group_archived'))
      }
    });

    await user.click(screen.getByRole('button', {name: 'Like'}));
    await waitFor(() => expect(server.pending).toHaveLength(1));
    await user.click(screen.getByRole('button', {name: 'Refresh'}));
    server.pending.shift()?.();

    expect(await screen.findByText(/^Your reaction wasn’t saved\./)).toBeDefined();
    expect(shown()).toBe('none 4');
  });

  it('sends quick changes one after another, and shows what the last one left', async () => {
    const server = deferredServer();
    const {api, user} = renderComponent(<Harness initial={twoLoves} />, {
      routes: {
        'PUT /api/v1/posts/:id/reaction': server.answer(() =>
          json(withViewerReaction(twoLoves, 'like'))
        ),
        'DELETE /api/v1/posts/:id/reaction': server.answer(() => json(twoLoves))
      }
    });

    await user.click(screen.getByRole('button', {name: 'Like'}));
    await user.click(screen.getByRole('button', {name: 'Like'}));
    expect(shown()).toBe('none 2');
    // The second waits for the first, so the server sees them in order.
    await waitFor(() => expect(server.pending).toHaveLength(1));
    expect(api.calls('DELETE /api/v1/posts/:id/reaction')).toHaveLength(0);

    server.pending.shift()?.();
    await waitFor(() => expect(server.pending).toHaveLength(1));
    // The first answer doesn't undo the second change while it's on its way.
    expect(shown()).toBe('none 2');
    server.pending.shift()?.();

    await waitFor(() => expect(api.calls('DELETE /api/v1/posts/:id/reaction')).toHaveLength(1));
    expect(shown()).toBe('none 2');
  });

  it('rolls back to what the server last confirmed when the last of several changes fails', async () => {
    const server = deferredServer();
    const {user} = renderComponent(<Harness initial={twoLoves} />, {
      routes: {
        'PUT /api/v1/posts/:id/reaction': server.answer(body =>
          json(withViewerReaction(twoLoves, (body as {type: 'like'}).type))
        ),
        'DELETE /api/v1/posts/:id/reaction': server.answer(() => new Response(null, {status: 500}))
      }
    });

    await user.click(screen.getByRole('button', {name: 'Like'}));
    await user.click(screen.getByRole('button', {name: 'Like'}));
    await waitFor(() => expect(server.pending).toHaveLength(1));
    server.pending.shift()?.();
    await waitFor(() => expect(server.pending).toHaveLength(1));
    server.pending.shift()?.();

    // The like went through; taking it away didn't.
    await waitFor(() => expect(shown()).toBe('like 3'));
    expect(await screen.findByText(/^Your reaction wasn’t saved\./)).toBeDefined();
  });

  it('groups its buttons under what they react to', () => {
    renderComponent(<Harness initial={twoLoves} />);

    expect(screen.getByRole('button', {name: 'Choose reaction'})).toBeDefined();
    expect(screen.getByRole('group', {name: 'React to the post by Theo Mensah'})).toBeDefined();
  });
});
