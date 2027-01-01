import type {Poll, Post} from '@beacon/core';
import {useQuery} from '@tanstack/react-query';
import {screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {postKeys, postQuery} from '../../../lib/posts';
import {pollFixture, pollOptionId, pollOptionsFixture} from '../../../test/engagementFixtures';
import {admin, postFixture, summaryOf} from '../../../test/fixtures';
import {lastAnnouncement} from '../../../test/announcements';
import {json, type MockRoutes, problem} from '../../../test/mockApi';
import {renderComponent} from '../../../test/renderComponent';
import {PollView} from './PollView';

const VOTE = 'PUT /api/v1/posts/:id/poll/votes';
const WITHDRAW = 'DELETE /api/v1/posts/:id/poll/votes';

const inDays = (days: number) => new Date(Date.now() + days * 86_400_000 + 60_000).toISOString();

/** The post's poll as the page shows it: from the post's query, as the cache changes. */
function CachedPoll({postId}: {postId: string}) {
  const post = useQuery(postQuery(postId)).data;
  if (!post?.poll) return null;
  return (
    <>
      <p id="question">{post.body}</p>
      <PollView post={post} poll={post.poll} questionId="question" />
    </>
  );
}

function renderPoll(poll: Poll, routes: MockRoutes = {}) {
  const post: Post = postFixture(1, {body: 'Where should the summer party be?', poll});
  return renderComponent(<CachedPoll postId={post.id} />, {
    routes: {'GET /api/v1/posts/:id': () => json(post), ...routes}
  });
}

const options = pollOptionsFixture([2, 1, 0], ['Park', 'Rooftop', 'Office']);

/** What the server answers once the reader's votes are `optionIds`. */
function votedFor(poll: Poll, optionIds: string[]): Poll {
  const counts = poll.options.map(option => ({
    ...option,
    voteCount:
      option.voteCount -
      (poll.viewerVotes.includes(option.id) ? 1 : 0) +
      (optionIds.includes(option.id) ? 1 : 0)
  }));
  const voterCount = poll.voterCount + (poll.viewerVotes.length ? 0 : 1) - (optionIds.length ? 0 : 1);
  return {...poll, options: counts, voterCount, viewerVotes: optionIds};
}

const resultRows = () =>
  within(screen.getByRole('list', {name: 'Results'}))
    .getAllByRole('listitem')
    .map(row => row.textContent);

describe('PollView', () => {
  it('offers the answers as radio buttons named by the question, and votes', async () => {
    const poll = pollFixture({options, closesAt: inDays(2)});
    const {api, user} = renderPoll(poll, {
      [VOTE]: ({body}) => json(votedFor(poll, (body as {optionIds: string[]}).optionIds))
    });

    const group = await screen.findByRole('radiogroup', {
      name: 'Where should the summer party be?'
    });
    expect(within(group).getAllByRole('radio').map(radio => radio.closest('label')?.textContent)).toEqual([
      'Park',
      'Rooftop',
      'Office'
    ]);
    expect(screen.getByText('3 votes · closes in 2 days')).toBeDefined();
    const vote = screen.getByRole('button', {name: 'Vote'});
    expect(vote.getAttribute('disabled')).not.toBeNull();

    await user.click(within(group).getByRole('radio', {name: 'Rooftop'}));
    await user.click(vote);

    await waitFor(() => expect(screen.queryByRole('radiogroup')).toBeNull());
    expect(api.calls(VOTE)[0]?.body).toEqual({optionIds: [pollOptionId(2)]});
    expect(resultRows()).toEqual([
      'Park50%2 votes',
      'Rooftop, your vote50%2 votes',
      'Office0%0 votes'
    ]);
    expect(screen.getByText('4 votes · closes in 2 days')).toBeDefined();
    await waitFor(() => expect(lastAnnouncement()).toBe('Vote saved.'));
    // Vote has gone with the form, so focus goes to Change vote.
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', {name: 'Change vote'}))
    );
  });

  it('keeps the server’s answer to a vote when a refresh that began before it lands', async () => {
    const poll = pollFixture({options, closesAt: inDays(2)});
    const post: Post = postFixture(1, {body: 'Where should the summer party be?', poll});
    let gets = 0;
    let release: () => void = () => {};
    const {user, queryClient} = renderPoll(poll, {
      'GET /api/v1/posts/:id': () => {
        gets += 1;
        if (gets === 1) return json(post);
        return new Promise<Response>(resolve => {
          release = () => resolve(json(post));
        });
      },
      [VOTE]: ({body}) => json(votedFor(poll, (body as {optionIds: string[]}).optionIds))
    });
    await user.click(await screen.findByRole('radio', {name: 'Rooftop'}));
    void queryClient.refetchQueries({queryKey: postKeys.detail(post.id)});
    await waitFor(() => expect(gets).toBe(2));

    await user.click(screen.getByRole('button', {name: 'Vote'}));
    await waitFor(() => expect(screen.queryByRole('radiogroup')).toBeNull());
    release();
    await new Promise(resolve => setTimeout(resolve, 20));

    expect(screen.queryByRole('radiogroup')).toBeNull();
    expect(resultRows()[1]).toBe('Rooftop, your vote50%2 votes');
  });

  it('offers checkboxes when several answers may be chosen', async () => {
    const poll = pollFixture({options, multipleChoice: true});
    const {api, user} = renderPoll(poll, {
      [VOTE]: ({body}) => json(votedFor(poll, (body as {optionIds: string[]}).optionIds))
    });

    const group = await screen.findByRole('group', {name: 'Where should the summer party be?'});
    expect(within(group).getByText('Choose one or more.')).toBeDefined();
    await user.click(within(group).getByRole('checkbox', {name: 'Park'}));
    await user.click(within(group).getByRole('checkbox', {name: 'Office'}));
    await user.click(screen.getByRole('button', {name: 'Vote'}));

    await waitFor(() =>
      expect(api.calls(VOTE)[0]?.body).toEqual({optionIds: [pollOptionId(1), pollOptionId(3)]})
    );
    expect(await screen.findByText('4 people voted')).toBeDefined();
  });

  it('changes a vote, starting from the reader’s choice', async () => {
    const poll = votedFor(pollFixture({options}), [pollOptionId(1)]);
    const {api, user} = renderPoll(poll, {
      [VOTE]: ({body}) => json(votedFor(poll, (body as {optionIds: string[]}).optionIds))
    });

    await user.click(await screen.findByRole('button', {name: 'Change vote'}));
    const group = screen.getByRole('radiogroup');
    const park = within(group).getByRole('radio', {name: 'Park'}) as HTMLInputElement;
    expect(park.checked).toBe(true);
    await waitFor(() => expect(document.activeElement).toBe(park));
    await user.click(within(group).getByRole('radio', {name: 'Office'}));
    await user.click(screen.getByRole('button', {name: 'Vote'}));

    await waitFor(() => expect(screen.queryByRole('radiogroup')).toBeNull());
    expect(api.calls(VOTE)[0]?.body).toEqual({optionIds: [pollOptionId(3)]});
    expect(resultRows()[2]).toBe('Office, your vote25%1 vote');
  });

  it('goes back to the results when changing a vote is cancelled', async () => {
    const {api, user} = renderPoll(votedFor(pollFixture({options}), [pollOptionId(1)]));

    await user.click(await screen.findByRole('button', {name: 'Change vote'}));
    await user.click(screen.getByRole('button', {name: 'Cancel'}));

    expect(screen.getByRole('list', {name: 'Results'})).toBeDefined();
    expect(api.calls(VOTE)).toHaveLength(0);
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', {name: 'Change vote'}))
    );
  });

  it('withdraws a vote, and offers the answers again', async () => {
    const poll = votedFor(pollFixture({options}), [pollOptionId(1)]);
    const {api, user} = renderPoll(poll, {[WITHDRAW]: () => json(votedFor(poll, []))});

    await user.click(await screen.findByRole('button', {name: 'Withdraw vote'}));

    const group = await screen.findByRole('radiogroup');
    expect(api.calls(WITHDRAW)).toHaveLength(1);
    expect(screen.getByText('3 votes')).toBeDefined();
    await waitFor(() => expect(lastAnnouncement()).toBe('Vote withdrawn.'));
    await waitFor(() =>
      expect(document.activeElement).toBe(within(group).getByRole('radio', {name: 'Park'}))
    );
  });

  it('shows only the results once the poll is closed', async () => {
    renderPoll(
      votedFor(pollFixture({options, closedAt: '2026-12-31T09:00:00Z'}), [pollOptionId(2)])
    );

    expect(await screen.findByText('4 votes · Closed')).toBeDefined();
    expect(screen.queryByRole('radiogroup')).toBeNull();
    expect(screen.queryByRole('button', {name: 'Change vote'})).toBeNull();
    expect(screen.queryByRole('button', {name: 'Withdraw vote'})).toBeNull();
  });

  it('counts a poll whose closing time has passed as closed', async () => {
    renderPoll(pollFixture({options, closesAt: new Date(Date.now() - 1000).toISOString()}));

    expect(await screen.findByText('3 votes · Closed')).toBeDefined();
    expect(screen.queryByRole('radiogroup')).toBeNull();
  });

  it('closes the poll in place when the server says it has closed', async () => {
    const {user} = renderPoll(pollFixture({options}), {
      [VOTE]: () => problem(409, 'poll_closed')
    });

    await user.click(await screen.findByRole('radio', {name: 'Park'}));
    await user.click(screen.getByRole('button', {name: 'Vote'}));

    expect(await screen.findByText('This poll has closed, so votes can’t change.')).toBeDefined();
    expect(screen.getByText('3 votes · Closed')).toBeDefined();
    expect(screen.queryByRole('radiogroup')).toBeNull();
    // Nothing is left to press, so focus goes to the poll.
    await waitFor(() => expect(document.activeElement?.getAttribute('tabindex')).toBe('-1'));
    expect(document.activeElement?.contains(screen.getByRole('list', {name: 'Results'}))).toBe(
      true
    );
  });

  it('says why a vote wasn’t saved', async () => {
    const {user} = renderPoll(pollFixture({options}), {
      [VOTE]: () => problem(403, 'forbidden')
    });

    await user.click(await screen.findByRole('radio', {name: 'Park'}));
    await user.click(screen.getByRole('button', {name: 'Vote'}));

    expect(
      await screen.findByText('Your vote wasn’t saved. Only members of the group can vote.')
    ).toBeDefined();
    expect(screen.getByRole('radiogroup')).toBeDefined();
  });

  it('shows the results straight away to people who can’t vote', async () => {
    renderPoll(pollFixture({options, viewer: {canVote: false}}));

    expect(await screen.findByRole('list', {name: 'Results'})).toBeDefined();
    expect(screen.queryByRole('radiogroup')).toBeNull();
    expect(screen.queryByRole('button', {name: 'Withdraw vote'})).toBeNull();
  });

  it('lists who voted for an answer from its count', async () => {
    const {api, user} = renderPoll(pollFixture({options, viewer: {canVote: false}}), {
      'GET /api/v1/posts/:id/poll/options/:optionId/voters': () =>
        json({
          items: [{user: summaryOf(admin), votedAt: new Date().toISOString()}],
          nextCursor: null
        })
    });

    await user.click(await screen.findByRole('button', {name: '2 votes for Park'}));

    const dialog = await screen.findByRole('dialog', {name: 'Who voted for “Park”'});
    expect(await within(dialog).findByRole('link', {name: 'Priya Raman'})).toBeDefined();
    expect(api.calls('GET /api/v1/posts/:id/poll/options/:optionId/voters')[0]?.params).toEqual({
      id: postFixture(1).id,
      optionId: pollOptionId(1)
    });
    // No votes, nothing to list.
    expect(screen.queryByRole('button', {name: /for Office$/})).toBeNull();
  });
});
