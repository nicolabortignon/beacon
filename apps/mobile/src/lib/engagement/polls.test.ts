import type { Poll } from '@beacon/core';
import { describe, expect, it } from 'vitest';
import type { ApiError } from '../api';
import { DAY_MS, HOUR_MS, MINUTE_MS } from '../time';
import {
  canChangeVote,
  closingText,
  followPollVotes,
  initialPollChoice,
  initialPollMode,
  isPollClosed,
  optionResultLabel,
  pollFailure,
  pollMeta,
  pollPercentages,
  selectionChanged,
  toggleOption,
  votesLabel,
} from './polls';

const NOW = Date.parse('2027-01-01T12:00:00Z');
const iso = (time: number) => new Date(time).toISOString();

const poll = (overrides: Partial<Poll> = {}): Poll => ({
  options: [
    { id: 'a', text: 'Tea', voteCount: 2 },
    { id: 'b', text: 'Coffee', voteCount: 1 },
    { id: 'c', text: 'Water', voteCount: 0 },
  ],
  multipleChoice: false,
  closesAt: null,
  closedAt: null,
  voterCount: 3,
  viewerVotes: [],
  viewer: { canVote: true, canClose: false },
  ...overrides,
});

const http = (status: number, code: string | null): ApiError => ({ kind: 'http', status, code, title: null, detail: null, fieldErrors: [], retryAfterSeconds: null }) as ApiError;

describe('open and closed', () => {
  it('is open until closed by hand or its closing time passes', () => {
    expect(isPollClosed(poll(), NOW)).toBe(false);
    expect(isPollClosed(poll({ closesAt: iso(NOW + MINUTE_MS) }), NOW)).toBe(false);
    expect(isPollClosed(poll({ closesAt: iso(NOW) }), NOW)).toBe(true);
    expect(isPollClosed(poll({ closedAt: iso(NOW - HOUR_MS) }), NOW)).toBe(true);
  });

  it('lets people vote only while it is open and the server allows it', () => {
    expect(canChangeVote(poll(), NOW)).toBe(true);
    expect(canChangeVote(poll({ viewer: { canVote: false, canClose: false } }), NOW)).toBe(false);
    expect(canChangeVote(poll({ closedAt: iso(NOW) }), NOW)).toBe(false);
  });

  it('asks for a vote first, and shows results once voted, closed or not allowed to vote', () => {
    expect(initialPollMode(poll(), NOW)).toBe('vote');
    expect(initialPollMode(poll({ viewerVotes: ['a'] }), NOW)).toBe('results');
    expect(initialPollMode(poll({ closedAt: iso(NOW) }), NOW)).toBe('results');
    expect(initialPollMode(poll({ viewer: { canVote: false, canClose: true } }), NOW)).toBe('results');
  });
});

describe('results', () => {
  it('gives single-choice percentages that add up to 100', () => {
    expect(pollPercentages(poll())).toEqual([67, 33, 0]);
    const even = poll({
      options: [
        { id: 'a', text: 'A', voteCount: 1 },
        { id: 'b', text: 'B', voteCount: 1 },
        { id: 'c', text: 'C', voteCount: 1 },
      ],
    });
    expect(pollPercentages(even)).toEqual([34, 33, 33]);
  });

  it('gives multiple-choice percentages of the people who voted', () => {
    const multiple = poll({
      multipleChoice: true,
      voterCount: 4,
      options: [
        { id: 'a', text: 'A', voteCount: 3 },
        { id: 'b', text: 'B', voteCount: 2 },
      ],
    });
    expect(pollPercentages(multiple)).toEqual([75, 50]);
  });

  it('shows 0% everywhere before anyone votes', () => {
    expect(pollPercentages(poll({ voterCount: 0, options: [{ id: 'a', text: 'A', voteCount: 0 }] }))).toEqual([0]);
    expect(pollPercentages(poll({ multipleChoice: true, voterCount: 0, options: [{ id: 'a', text: 'A', voteCount: 0 }] }))).toEqual([0]);
  });

  it('counts votes, or the people who voted when they can choose several', () => {
    expect(votesLabel(poll({ voterCount: 0 }))).toBe('No votes yet');
    expect(votesLabel(poll({ voterCount: 1 }))).toBe('1 vote');
    expect(votesLabel(poll({ voterCount: 1200 }))).toBe('1,200 votes');
    expect(votesLabel(poll({ multipleChoice: true, voterCount: 1 }))).toBe('1 person voted');
    expect(votesLabel(poll({ multipleChoice: true, voterCount: 5 }))).toBe('5 people voted');
  });

  it('says how many votes an option has, its share and whether it’s the person’s', () => {
    const voted = poll({ viewerVotes: ['a'] });
    expect(optionResultLabel(voted, voted.options[0]!, 67)).toBe('Tea: 67%, 2 votes. Your vote.');
    expect(optionResultLabel(voted, voted.options[2]!, 0)).toBe('Water: 0%, no votes.');
    expect(optionResultLabel(voted, voted.options[1]!, 33)).toBe('Coffee: 33%, 1 vote.');
  });
});

describe('when it closes', () => {
  it('says how long is left', () => {
    expect(closingText(poll({ closesAt: iso(NOW + 30 * 1000) }), NOW)).toBe('closes in under a minute');
    expect(closingText(poll({ closesAt: iso(NOW + 90 * 1000) }), NOW)).toBe('closes in 2 minutes');
    expect(closingText(poll({ closesAt: iso(NOW + 60 * MINUTE_MS) }), NOW)).toBe('closes in 1 hour');
    expect(closingText(poll({ closesAt: iso(NOW + 5 * HOUR_MS + 50 * MINUTE_MS) }), NOW)).toBe('closes in 5 hours');
    expect(closingText(poll({ closesAt: iso(NOW + DAY_MS + 2 * HOUR_MS) }), NOW)).toBe('closes in 1 day');
    expect(closingText(poll({ closesAt: iso(NOW + 2 * DAY_MS - HOUR_MS) }), NOW)).toBe('closes in 2 days');
  });

  it('says when it closed', () => {
    expect(closingText(poll({ closedAt: iso(NOW - 3 * HOUR_MS) }), NOW)).toBe('closed 3 hours ago');
    // Past its closing time, though the server hasn't said so yet.
    expect(closingText(poll({ closesAt: iso(NOW - 10 * MINUTE_MS) }), NOW)).toBe('closed 10 minutes ago');
  });

  it('says nothing about closing for a poll that stays open until someone closes it', () => {
    expect(closingText(poll(), NOW)).toBeNull();
  });

  it('puts the votes and the closing together', () => {
    expect(pollMeta(poll({ voterCount: 12, closesAt: iso(NOW + 2 * DAY_MS) }), NOW)).toBe('12 votes · closes in 2 days');
    expect(pollMeta(poll({ voterCount: 12 }), NOW)).toBe('12 votes');
  });
});

describe('choosing', () => {
  it('chooses one option at a time in a single-choice poll', () => {
    expect(toggleOption(poll(), ['a'], 'b')).toEqual(['b']);
    expect(toggleOption(poll(), ['a'], 'a')).toEqual(['a']);
  });

  it('toggles options in a multiple-choice poll, keeping the poll’s order', () => {
    const multiple = poll({ multipleChoice: true });
    expect(toggleOption(multiple, ['c'], 'a')).toEqual(['a', 'c']);
    expect(toggleOption(multiple, ['a', 'c'], 'a')).toEqual(['c']);
  });

  it('can send a choice only when there is one and it differs from the person’s votes', () => {
    expect(selectionChanged(poll(), [])).toBe(false);
    expect(selectionChanged(poll(), ['a'])).toBe(true);
    expect(selectionChanged(poll({ viewerVotes: ['a'] }), ['a'])).toBe(false);
    expect(selectionChanged(poll({ multipleChoice: true, viewerVotes: ['a', 'b'] }), ['b', 'a'])).toBe(false);
    expect(selectionChanged(poll({ multipleChoice: true, viewerVotes: ['a'] }), ['a', 'b'])).toBe(true);
  });
});

describe('following votes made elsewhere', () => {
  it('starts from the poll: the choices before voting, the results after', () => {
    expect(initialPollChoice(poll(), NOW)).toMatchObject({ mode: 'vote', selection: [] });
    expect(initialPollChoice(poll({ viewerVotes: ['b'] }), NOW)).toMatchObject({ mode: 'results', selection: ['b'] });
  });

  it('starts again from the person’s votes when they change on another screen or device', () => {
    const voting = { ...initialPollChoice(poll(), NOW), selection: ['a'] };
    expect(followPollVotes(voting, poll({ viewerVotes: ['b'] }), NOW)).toMatchObject({ mode: 'results', selection: ['b'] });
    const changing = { ...initialPollChoice(poll({ viewerVotes: ['b'] }), NOW), mode: 'vote' as const, selection: ['c'] };
    expect(followPollVotes(changing, poll({ viewerVotes: [] }), NOW)).toMatchObject({ mode: 'vote', selection: [] });
  });

  it('leaves choices being made alone while the votes stay the same, whatever else changed', () => {
    const changing = { ...initialPollChoice(poll({ viewerVotes: ['a', 'b'], multipleChoice: true }), NOW), mode: 'vote' as const, selection: ['c'] };
    const reloaded = poll({ viewerVotes: ['b', 'a'], multipleChoice: true, voterCount: 9 });
    expect(followPollVotes(changing, reloaded, NOW)).toBe(changing);
  });
});

describe('pollFailure', () => {
  it('explains a vote on a closed poll', () => {
    expect(pollFailure(http(409, 'poll_closed'))).toEqual({ title: 'This poll has closed', detail: 'Votes can’t be changed any more.' });
  });

  it('explains an archived group and anything else as other actions do', () => {
    expect(pollFailure(http(409, 'group_archived')).title).toBe('This group is archived');
    expect(pollFailure({ kind: 'network' }).title).toBe("Can't reach the server");
  });
});
